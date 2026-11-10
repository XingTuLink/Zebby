import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isSecretFileName } from '../artifact-scan.js'
import {
  EXPLORER_MAX_DEPTH,
  EXPLORER_MAX_ENTRIES,
  EXPLORER_TEXT_MAX_BYTES,
  type ExplorerEntry,
  type ExplorerTreeResponse,
} from '@zebby/shared'
import { resolveWorkspacePath, toDisplayPath, type RoomWorkspace } from '../workspace.js'
import { assertSafeRemovalPath } from '../../domain/safe-remove.js'
import { readTextFile, writeAtomic, FS_WRITE_MAX_BYTES } from './backend.js'

/** 命中即整目录跳过的名称，与产物扫描一致 */
const SKIP_DIR_NAMES = new Set(['node_modules', '.git', 'dist', 'target', 'venv', '.venv', '__pycache__'])
/** 复制目录时的规模上限，避免一次粘贴拖死进程 */
const COPY_MAX_ENTRIES = 2000
/** 下载上限：超过的文件请走 shell 自行处理 */
export const EXPLORER_DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const NAME_MAX = 120

export type ExplorerErrorCode =
  | 'invalid_path'
  | 'not_found'
  | 'exists'
  | 'too_large'
  | 'read_only'
  | 'failed'

export type ExplorerFailure = { ok: false; error: string; code: ExplorerErrorCode }
export type ExplorerResult<T = undefined> = { ok: true; value: T } | ExplorerFailure

const fail = (error: string, code: ExplorerErrorCode): ExplorerFailure => ({ ok: false, error, code })

/** 私有目录（.work / .zebby）与索引、临时文件不在浏览器里操作 */
function isPrivatePath(workspace: RoomWorkspace, rel: string): boolean {
  const normalized = rel.replace(/\\/g, '/')
  // linked 模式的产物目录位于 .zebby/产物：气泡产物卡需要预览/下载，不按私有目录处理
  const artifactRoot = workspace.artifactDirLabel.replace(/\\/g, '/')
  if (artifactRoot && (normalized === artifactRoot || normalized.startsWith(`${artifactRoot}/`))) {
    return false
  }
  const privateRoots = [workspace.workDirLabel.replace(/\\/g, '/'), '.index.json']
  return privateRoots.some((item) => normalized === item || normalized.startsWith(`${item}/`))
}

function isPrivateName(workspace: RoomWorkspace, name: string): boolean {
  return (
    name === workspace.workDirLabel ||
    name === '.index.json' ||
    name.startsWith('.zebby-tmp-')
  )
}

/** 条目名校验：跨平台文件系统统一口径 */
function validateEntryName(name: string): string | null {
  if (name.length === 0) return '名称不能为空'
  if (name.length > NAME_MAX) return `名称不能超过 ${NAME_MAX} 个字符`
  if (CONTROL_CHARS.test(name)) return '名称包含非法控制字符'
  if (/[/\\]/.test(name)) return '名称不能包含路径分隔符'
  if (name === '.' || name === '..') return '名称不能是 . 或 ..'
  if (/[. ]$/.test(name)) return '名称不能以点或空格结尾'
  return null
}

function sortDirents<T extends { name: string; isDirectory(): boolean }>(dirents: T[]): T[] {
  return [...dirents].sort((a, b) => {
    const aDir = a.isDirectory() ? 0 : 1
    const bDir = b.isDirectory() ? 0 : 1
    if (aDir !== bDir) return aDir - bDir
    return a.name.localeCompare(b.name)
  })
}

/* ------------------------------ 列目录 ------------------------------ */

interface WalkState {
  entries: ExplorerEntry[]
  truncated: boolean
}

function walk(workspace: RoomWorkspace, absDir: string, depth: number, state: WalkState): void {
  if (depth > EXPLORER_MAX_DEPTH) {
    state.truncated = true
    return
  }
  let dirents
  try {
    dirents = readdirSync(absDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const dirent of sortDirents(dirents)) {
    if (state.entries.length >= EXPLORER_MAX_ENTRIES) {
      state.truncated = true
      return
    }
    const name = dirent.name
    if (isPrivateName(workspace, name)) continue
    // 符号链接一律不展示：既避免越界，也避免前端对链接目标做误操作
    if (dirent.isSymbolicLink()) continue
    const abs = join(absDir, name)
    if (dirent.isDirectory()) {
      if (SKIP_DIR_NAMES.has(name)) continue
      state.entries.push({ path: toDisplayPath(workspace.root, abs), name, type: 'dir' })
      walk(workspace, abs, depth + 1, state)
      continue
    }
    if (!dirent.isFile()) continue
    if (workspace.maskSecrets && isSecretFileName(name)) continue
    let stat
    try {
      stat = statSync(abs)
    } catch {
      continue
    }
    state.entries.push({
      path: toDisplayPath(workspace.root, abs),
      name,
      type: 'file',
      size: stat.size,
      mtime: Math.trunc(stat.mtimeMs),
    })
  }
}

/** 工作区完整目录树（扁平列表，前端按 path 组装层级） */
export function listWorkspaceTree(workspace: RoomWorkspace): ExplorerTreeResponse {
  const state: WalkState = { entries: [], truncated: false }
  walk(workspace, workspace.root, 0, state)
  return {
    mode: workspace.mode,
    rootLabel: workspace.mode === 'linked' ? workspace.root : '',
    entries: state.entries,
    truncated: state.truncated,
  }
}

/* ------------------------------ 写操作 ------------------------------ */

function assertWritable(workspace: RoomWorkspace): ExplorerFailure | null {
  if (process.env.ZEBBY_SHELL === '0') return fail('服务端已禁用文件操作（ZEBBY_SHELL=0）', 'read_only')
  if (workspace.policy === 'read-only') return fail('当前工作区为只读模式，不允许修改文件', 'read_only')
  return null
}

/** 把相对路径解析为绝对路径，并校验非私有目录 */
function resolveEditable(
  workspace: RoomWorkspace,
  input: string,
  options: Parameters<typeof resolveWorkspacePath>[2] = {},
): { ok: true; abs: string; rel: string } | ExplorerFailure {
  const resolved = resolveWorkspacePath(workspace, input, options)
  if (!resolved.ok) return fail(resolved.error, 'invalid_path')
  const rel = toDisplayPath(workspace.root, resolved.abs)
  if (rel === '.') return fail('不能对工作区根目录执行该操作', 'invalid_path')
  if (isPrivatePath(workspace, rel)) return fail('工作区私有目录不可操作', 'invalid_path')
  return { ok: true, abs: resolved.abs, rel }
}

function ensureNoSymlink(abs: string): ExplorerFailure | null {
  try {
    const stat = lstatSync(abs)
    if (stat.isSymbolicLink()) return fail('不支持对符号链接执行该操作', 'invalid_path')
  } catch {
    // 不存在时由调用方判断
  }
  return null
}

/** 新建文件 / 文件夹；父目录不存在时自动创建 */
export function createWorkspaceEntry(
  workspace: RoomWorkspace,
  input: string,
  type: 'file' | 'dir',
): ExplorerResult<{ path: string }> {
  const blocked = assertWritable(workspace)
  if (blocked) return blocked
  const target = resolveEditable(workspace, input)
  if (!target.ok) return target

  const nameError = validateEntryName(basename(target.rel))
  if (nameError) return fail(nameError, 'invalid_path')
  if (existsSync(target.abs)) return fail('同名文件或文件夹已存在', 'exists')

  try {
    if (type === 'dir') {
      mkdirSync(target.abs)
    } else {
      const written = writeAtomic(target.abs, '')
      if (!written.ok) {
        return fail(written.error === 'too_large' ? '文件超过 1 MB 上限' : '创建文件失败', written.error === 'too_large' ? 'too_large' : 'failed')
      }
    }
  } catch {
    return fail(type === 'dir' ? '创建文件夹失败' : '创建文件失败', 'failed')
  }
  return { ok: true, value: { path: target.rel } }
}

/** 重命名 / 移动：目标已存在则拒绝，避免误覆盖 */
export function moveWorkspaceEntry(
  workspace: RoomWorkspace,
  from: string,
  to: string,
): ExplorerResult<{ path: string }> {
  const blocked = assertWritable(workspace)
  if (blocked) return blocked
  const source = resolveEditable(workspace, from, { mustExist: true })
  if (!source.ok) return source
  const linkError = ensureNoSymlink(source.abs)
  if (linkError) return linkError

  const target = resolveEditable(workspace, to)
  if (!target.ok) return target
  const nameError = validateEntryName(basename(target.rel))
  if (nameError) return fail(nameError, 'invalid_path')
  if (source.rel === target.rel) return { ok: true, value: { path: target.rel } }
  // 目录不能移动进自己的子树
  if (target.rel.startsWith(`${source.rel}/`)) {
    return fail('不能把文件夹移动到它自己的子目录', 'invalid_path')
  }
  if (existsSync(target.abs)) return fail('目标位置已有同名文件或文件夹', 'exists')

  try {
    mkdirSync(dirname(target.abs), { recursive: true })
    renameSync(source.abs, target.abs)
  } catch {
    return fail('移动失败，请确认目标位置可写', 'failed')
  }
  return { ok: true, value: { path: target.rel } }
}

interface CopyState {
  count: number
}

function copyRecursive(workspace: RoomWorkspace, fromAbs: string, toAbs: string, state: CopyState): string | null {
  if (state.count >= COPY_MAX_ENTRIES) return '要复制的文件过多'
  const stat = statSync(fromAbs)
  if (stat.isDirectory()) {
    mkdirSync(toAbs, { recursive: true })
    for (const dirent of readdirSync(fromAbs, { withFileTypes: true })) {
      if (dirent.isSymbolicLink()) continue
      if (isPrivateName(workspace, dirent.name)) continue
      state.count += 1
      const error = copyRecursive(workspace, join(fromAbs, dirent.name), join(toAbs, dirent.name), state)
      if (error) return error
    }
    return null
  }
  if (!stat.isFile()) return null
  mkdirSync(dirname(toAbs), { recursive: true })
  copyFileSync(fromAbs, toAbs)
  return null
}

/** 复制文件或文件夹到目标路径（目标已存在则拒绝） */
export function copyWorkspaceEntry(
  workspace: RoomWorkspace,
  from: string,
  to: string,
): ExplorerResult<{ path: string }> {
  const blocked = assertWritable(workspace)
  if (blocked) return blocked
  const source = resolveEditable(workspace, from, { mustExist: true })
  if (!source.ok) return source
  const linkError = ensureNoSymlink(source.abs)
  if (linkError) return linkError

  const target = resolveEditable(workspace, to)
  if (!target.ok) return target
  const nameError = validateEntryName(basename(target.rel))
  if (nameError) return fail(nameError, 'invalid_path')
  if (source.rel === target.rel) return fail('源路径与目标路径相同', 'invalid_path')
  if (target.rel.startsWith(`${source.rel}/`)) return fail('不能把文件夹复制到它自己的子目录', 'invalid_path')
  if (existsSync(target.abs)) return fail('目标位置已有同名文件或文件夹', 'exists')

  try {
    const error = copyRecursive(workspace, source.abs, target.abs, { count: 0 })
    if (error) return fail(error, 'failed')
  } catch {
    return fail('复制失败，请确认目标位置可写', 'failed')
  }
  return { ok: true, value: { path: target.rel } }
}

/** 删除文件或文件夹（文件夹连同内容一起删除） */
export function deleteWorkspaceEntry(workspace: RoomWorkspace, input: string): ExplorerResult {
  const blocked = assertWritable(workspace)
  if (blocked) return blocked
  const target = resolveEditable(workspace, input, { mustExist: true })
  if (!target.ok) return target
  const linkError = ensureNoSymlink(target.abs)
  if (linkError) return linkError

  try {
    if (statSync(target.abs).isDirectory()) {
      rmSync(assertSafeRemovalPath(target.abs, { sandboxRoots: [workspace.root] }), {
        recursive: true,
        force: false,
      })
    } else {
      unlinkSync(target.abs)
    }
  } catch {
    return fail('删除失败，请确认文件未被占用', 'failed')
  }
  return { ok: true, value: undefined }
}

/* ------------------------------ 文本读写 / 下载 ------------------------------ */

/** 读取文本文件用于在线编辑：超过 1 MB 拒绝 */
export function readWorkspaceText(
  workspace: RoomWorkspace,
  input: string,
): ExplorerResult<{ path: string; text: string; size: number }> {
  const target = resolveEditable(workspace, input, { mustExist: true, mustBeFile: true })
  if (!target.ok) return target
  if (workspace.maskSecrets && isSecretFileName(basename(target.abs))) {
    return fail('已按脱敏设置跳过敏感文件', 'invalid_path')
  }
  let size = 0
  try {
    size = statSync(target.abs).size
  } catch {
    return fail('读取文件失败', 'failed')
  }
  if (size > EXPLORER_TEXT_MAX_BYTES) {
    return fail('文件超过 1 MB，请下载后用本地编辑器打开', 'too_large')
  }
  const file = readTextFile(target.abs)
  if (!file.ok) return fail(file.error === 'too_large' ? '文件超过 2 MB 上限' : '读取文件失败', file.error === 'too_large' ? 'too_large' : 'failed')
  return { ok: true, value: { path: target.rel, text: file.text, size: file.bytes } }
}

/** 保存文本：1 MB 上限，与 fs.write 口径一致 */
export function writeWorkspaceText(
  workspace: RoomWorkspace,
  input: string,
  content: string,
): ExplorerResult<{ path: string }> {
  const blocked = assertWritable(workspace)
  if (blocked) return blocked
  const target = resolveEditable(workspace, input)
  if (!target.ok) return target
  if (Buffer.byteLength(content, 'utf8') > FS_WRITE_MAX_BYTES) {
    return fail('文件超过 1 MB 上限', 'too_large')
  }
  if (existsSync(target.abs)) {
    try {
      if (statSync(target.abs).isDirectory()) return fail('目标路径是文件夹，无法保存', 'invalid_path')
    } catch {
      return fail('读取目标路径失败', 'failed')
    }
  }
  const written = writeAtomic(target.abs, content)
  if (!written.ok) return fail(written.error === 'too_large' ? '文件超过 1 MB 上限' : '保存文件失败', written.error === 'too_large' ? 'too_large' : 'failed')
  return { ok: true, value: { path: target.rel } }
}

/** 下载：返回绝对路径与展示文件名，大小上限 50 MB */
export function resolveDownloadTarget(
  workspace: RoomWorkspace,
  input: string,
): ExplorerResult<{ abs: string; name: string; size: number }> {
  const target = resolveEditable(workspace, input, { mustExist: true, mustBeFile: true })
  if (!target.ok) return target
  const linkError = ensureNoSymlink(target.abs)
  if (linkError) return linkError
  let size = 0
  try {
    size = statSync(target.abs).size
  } catch {
    return fail('读取文件失败', 'failed')
  }
  if (size > EXPLORER_DOWNLOAD_MAX_BYTES) return fail('文件超过 50 MB，暂不支持下载', 'too_large')
  return { ok: true, value: { abs: target.abs, name: basename(target.abs), size } }
}

/** 按扩展名推断 Content-Type；未知按二进制流处理 */
const MIME_BY_EXT: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  pdf: 'application/pdf',
  zip: 'application/zip',
  // 预览器支持的类型都要有正确 MIME，否则音视频元素会因 octet-stream 拒绝播放
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  oga: 'audio/ogg',
  ogg: 'application/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  ogv: 'video/ogg',
}

export function mimeOfFileName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}
