import { statSync } from 'node:fs'
import type { Repositories } from '@zebby/db'
import { parseRoomSettingsJson } from '../../serializers.js'
import { buildArtifactRefs, scanArtifacts, isSecretFileName } from '../artifact-scan.js'
import { builtinError, type BuiltinToolContext, type BuiltinToolResult } from '../common.js'
import {
  WorkspaceQueueError,
  resolveRoomWorkspace,
  resolveWorkspacePath,
  runRoomExclusive,
  workspaceLockKey,
} from '../workspace.js'
import { appendText, readTextFile, writeAtomic, type WriteError } from './backend.js'

const READ_DEFAULT_LINES = 200
const READ_MAX_LINES = 2000
const READ_TEXT_MAX = 7400
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** fs.read：读取工作区文本文件，带行号；默认 200 行、上限 2000 行 */
export function fsRead(
  filesDir: string,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
): BuiltinToolResult {
  const workspaceResult = resolveRoomWorkspace(filesDir, context.room)
  if (!workspaceResult.ok) return builtinError(workspaceResult.error)
  const workspace = workspaceResult.workspace

  const resolved = resolveWorkspacePath(workspace, args.path, { mustExist: true, mustBeFile: true })
  if (!resolved.ok) return builtinError(resolved.error)

  const name = resolved.abs.split(/[/\\]/).pop() ?? ''
  if (workspace.maskSecrets && isSecretFileName(name)) {
    return builtinError(`已按脱敏设置跳过敏感文件：${name}`)
  }

  const file = readTextFile(resolved.abs)
  if (!file.ok) {
    return builtinError(file.error === 'too_large' ? '文件超过 2 MB，请改用 shell.run 的 head/grep' : '读取文件失败')
  }

  const rawOffset = args.offset
  const offset =
    typeof rawOffset === 'number' && Number.isFinite(rawOffset)
      ? Math.max(1, Math.trunc(rawOffset))
      : 1
  const rawLimit = args.limit
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit)
      ? Math.min(READ_MAX_LINES, Math.max(1, Math.trunc(rawLimit)))
      : READ_DEFAULT_LINES

  const lines = file.text.split('\n').map((line) => line.replace(/\r$/, ''))
  const total = lines.length
  if (offset > total) {
    return builtinError(`起始行 ${offset} 超过文件总行数 ${total}`)
  }
  const end = Math.min(total, offset - 1 + limit)

  const shown: string[] = []
  let used = 0
  let cut = false
  for (let index = offset - 1; index < end; index++) {
    const line = `${index + 1}→${lines[index] ?? ''}`
    if (used + line.length > READ_TEXT_MAX) {
      cut = true
      break
    }
    shown.push(line)
    used += line.length + 1
  }

  const rel = resolved.abs.slice(workspace.root.length).replace(/^[/\\]/, '').split('\\').join('/')
  const header = `路径：${rel}（共 ${total} 行，显示 ${offset}-${Math.min(end, offset - 1 + shown.length)} 行）`
  const footer = cut || end < total
    ? `\n…（还有 ${total - (offset - 1 + shown.length)} 行未显示，可调整 offset/limit）`
    : ''
  return { text: `${header}\n${shown.join('\n')}${footer}`, isError: false }
}

/** fs.write：写入/追加工作区文本文件，原子写 + 产物登记 */
export async function fsWrite(
  repos: Repositories,
  filesDir: string,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
  onArtifact: () => void,
): Promise<BuiltinToolResult> {
  if (process.env.ZEBBY_SHELL === '0') return builtinError('服务端已禁用文件工具（ZEBBY_SHELL=0）')

  const shellSettings = parseRoomSettingsJson(context.room.settingsJson).shell
  if (shellSettings?.enabled !== true) return builtinError('本房间未开启 shell 执行，请在房间设置中启用')

  const workspaceResult = resolveRoomWorkspace(filesDir, context.room)
  if (!workspaceResult.ok) return builtinError(workspaceResult.error)
  const workspace = workspaceResult.workspace
  if (workspace.policy === 'read-only') {
    return builtinError('当前工作区为只读模式（policy=read-only），不允许写文件')
  }

  const content = typeof args.content === 'string' ? args.content : null
  if (content === null) return builtinError('缺少参数 content（要写入的文本）')

  const mode = args.mode === 'append' ? 'append' : 'overwrite'
  const resolved = resolveWorkspacePath(workspace, args.path)
  if (!resolved.ok) return builtinError(resolved.error)
  if (CONTROL_CHARS.test(resolved.abs)) return builtinError('路径包含非法控制字符')

  let existsAsDir = false
  try {
    existsAsDir = statSync(resolved.abs).isDirectory()
  } catch {
    existsAsDir = false
  }
  if (existsAsDir) return builtinError('目标路径是目录，无法写入文件')

  let written: { ok: true } | { ok: false; error: WriteError }
  try {
    written = await runRoomExclusive(
      workspaceLockKey(workspace),
      async () =>
        mode === 'append' ? appendText(resolved.abs, content) : writeAtomic(resolved.abs, content),
      context.signal,
    )
  } catch (err) {
    if (err instanceof WorkspaceQueueError) {
      return builtinError(
        err.kind === 'busy'
          ? '工作区繁忙：同一工作区还有写入在执行，排队超过 30 秒，请稍后重试'
          : '写入已被中止，未执行',
      )
    }
    throw err
  }
  if (!written.ok) {
    return builtinError(written.error === 'too_large' ? '写入内容超过 1 MB 上限' : '写入文件失败')
  }

  const scan = scanArtifacts(repos, filesDir, context, workspace)
  // 写入成功即广播：即使没有登记产物，工作区里的文件也已经变了
  onArtifact()

  const rel = resolved.abs.slice(workspace.root.length).replace(/^[/\\]/, '').split('\\').join('/')
  const bytes = Buffer.byteLength(content, 'utf8')
  const parts = [`已${mode === 'append' ? '追加' : '写入'} ${rel}（${formatBytes(bytes)}）`]
  if (scan.registered.length > 0) {
    parts.push(`【已登记产物】\n${scan.registered.map((item) => `- ${item}`).join('\n')}`)
  }
  return {
    text: parts.join('\n'),
    isError: false,
    artifacts: buildArtifactRefs(workspace, scan.registered),
  }
}
