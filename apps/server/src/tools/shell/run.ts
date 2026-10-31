import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { Repositories } from '@zebby/db'
import { parseRoomSettingsJson } from '../../serializers.js'
import { buildArtifactRefs, scanArtifacts } from '../artifact-scan.js'
import { builtinError, type BuiltinToolContext, type BuiltinToolResult } from '../common.js'
import {
  WorkspaceQueueError,
  resolveRoomWorkspace,
  resolveWorkspacePath,
  runRoomExclusive,
  workspaceLockKey,
} from '../workspace.js'
import { checkCommand } from './denylist.js'
import { diffSnapshot, recordShellChange, snapshotWorkspace, type Snapshot } from './changes.js'
import { buildChildEnv } from './env.js'
import { resolveShell, shellArgs } from './platform.js'

/** 单条命令的字符上限： bash -lc 允许长参数，但再大就该改用 fs.write 落脚本 */
const COMMAND_MAX = 12000
/** 单路输出原始缓存上限（超出部分直接丢弃，避免内存爆掉） */
const RAW_OUTPUT_MAX = 512 * 1024
/** 结果文本总上限：ToolRunner 落库上限 8000，这里留出余量 */
const RESULT_TEXT_MAX = 7600
const STDOUT_BUDGET = 4000
const STDERR_BUDGET = 2400
const MAX_TIMEOUT_MS = 120_000
const MIN_TIMEOUT_MS = 1000

class OutputCollector {
  private chunks: Buffer[] = []
  private bytes = 0
  private dropped = false

  push(chunk: Buffer): void {
    if (this.bytes >= RAW_OUTPUT_MAX) {
      this.dropped = true
      return
    }
    const room = RAW_OUTPUT_MAX - this.bytes
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room))
      this.bytes = RAW_OUTPUT_MAX
      this.dropped = true
      return
    }
    this.chunks.push(chunk)
    this.bytes += chunk.length
  }

  text(): string {
    const raw = Buffer.concat(this.chunks).toString('utf8')
    return this.dropped ? `${raw}\n…（输出过大，已丢弃后续内容）` : raw
  }
}

/** 超时/中止：优先整组杀，失败再杀单进程 */
function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // 进程已退出
    }
  }
}

/** 头 60% + 尾 40% 截断：构建日志的错误多在尾部 */
function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.6)
  const tail = max - head
  return `${text.slice(0, head)}\n…（中间省略 ${text.length - max} 字符）…\n${text.slice(-tail)}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

interface RunResult {
  code: number | null
  timedOut: boolean
  aborted: boolean
  spawnError: string | null
  stdout: string
  stderr: string
  durationMs: number
}

/** 派生 shell 执行一条命令；执行层只管派生/超时/截断，边界由 workspace jail 兜底 */
function executeCommand(
  shellPath: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onOutput?: (stream: 'stdout' | 'stderr', text: string) => void,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const started = Date.now()
    const stdout = new OutputCollector()
    const stderr = new OutputCollector()
    let child: ChildProcess
    let settled = false
    let timedOut = false
    let aborted = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let graceTimer: ReturnType<typeof setTimeout> | null = null

    const finish = (code: number | null, spawnError: string | null = null): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (graceTimer) clearTimeout(graceTimer)
      signal?.removeEventListener('abort', onAbort)
      resolve({
        code,
        timedOut,
        aborted,
        spawnError,
        stdout: stdout.text(),
        stderr: stderr.text(),
        durationMs: Date.now() - started,
      })
    }

    const onAbort = (): void => {
      if (settled) return
      aborted = true
      killTree(child)
      // 整组杀失败时也要保证调用方拿到结果
      graceTimer = setTimeout(() => finish(null), 1000)
    }

    try {
      child = spawn(shellPath, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        // POSIX 建独立进程组，超时可整组 SIGKILL；Windows 用 taskkill /T
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    } catch (err) {
      finish(null, err instanceof Error ? err.message : String(err))
      return
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout.push(chunk)
      onOutput?.('stdout', chunk.toString('utf8'))
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr.push(chunk)
      onOutput?.('stderr', chunk.toString('utf8'))
    })
    child.on('error', (err) => finish(null, err instanceof Error ? err.message : String(err)))
    child.on('close', (code) => finish(code))

    timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      killTree(child)
      graceTimer = setTimeout(() => finish(null), 1000)
    }, timeoutMs)

    if (signal) {
      if (signal.aborted) {
        aborted = true
        killTree(child)
        graceTimer = setTimeout(() => finish(null), 1000)
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }
  })
}

/** shell.run：房间工作区内执行一条命令，随后扫描新产物 */
export async function shellRun(
  repos: Repositories,
  filesDir: string,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
  onArtifact: () => void,
): Promise<BuiltinToolResult> {
  if (process.env.ZEBBY_SHELL === '0') return builtinError('服务端已禁用 shell 执行（ZEBBY_SHELL=0）')

  const shellSettings = parseRoomSettingsJson(context.room.settingsJson).shell
  if (shellSettings?.enabled !== true) return builtinError('本房间未开启 shell 执行，请在房间设置中启用')

  const workspaceResult = resolveRoomWorkspace(filesDir, context.room)
  if (!workspaceResult.ok) return builtinError(workspaceResult.error)
  const workspace = workspaceResult.workspace
  if (workspace.policy === 'read-only') {
    return builtinError('当前工作区为只读模式（policy=read-only），不执行命令')
  }

  const command = typeof args.command === 'string' ? args.command : ''
  if (command.trim().length === 0) return builtinError('缺少参数 command（要执行的命令）')
  if (command.length > COMMAND_MAX) return builtinError(`命令超过 ${COMMAND_MAX} 字符上限`)

  const rawTimeout = args.timeoutMs
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout)
      ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(rawTimeout)))
      : workspace.timeoutMs

  const guard = checkCommand(command, shellSettings)
  if (!guard.ok) return builtinError(guard.reason)

  let cwd = workspace.defaultCwd
  if (typeof args.cwd === 'string' && args.cwd.trim().length > 0) {
    const resolved = resolveWorkspacePath(workspace, args.cwd, { mustExist: true, mustBeDir: true })
    if (!resolved.ok) return builtinError(`cwd 不可用：${resolved.error}`)
    cwd = resolved.abs
  }

  const envExtra =
    args.env && typeof args.env === 'object' ? (args.env as Record<string, unknown>) : undefined

  const shell = resolveShell()
  // 执行前后各取一次文件指纹：串行锁只保证顺序，后一位分身需要知道前一位改了什么
  let beforeSnapshot: Snapshot = new Map()
  let afterSnapshot: Snapshot = new Map()
  let outcome: RunResult
  try {
    outcome = await runRoomExclusive(
      workspaceLockKey(workspace),
      async () => {
        beforeSnapshot = snapshotWorkspace(workspace.root)
        const result = await executeCommand(
          shell.path,
          shellArgs(shell, command),
          cwd,
          buildChildEnv(envExtra),
          timeoutMs,
          context.signal,
          context.onOutput,
        )
        afterSnapshot = snapshotWorkspace(workspace.root)
        return result
      },
      context.signal,
    )
  } catch (err) {
    if (err instanceof WorkspaceQueueError) {
      return builtinError(
        err.kind === 'busy'
          ? '工作区繁忙：同一工作区还有命令在执行，排队超过 30 秒，请稍后重试'
          : '命令已被中止，未启动执行',
      )
    }
    throw err
  }
  recordWorkspaceChange(repos, context, command, beforeSnapshot, afterSnapshot, outcome)

  if (outcome.spawnError) {
    return builtinError(`无法启动 ${shell.label}：${outcome.spawnError}`)
  }

  if (outcome.aborted) return builtinError('命令已被中止，进程树已终止')
  if (outcome.timedOut) {
    // 超时仍把已产生的输出交回模型，便于判断卡在哪一步
    const partial = formatOutcome(outcome, command, timeoutMs, workspace, []).replace(
      '【弱隔离模式】',
      '【弱隔离模式｜已超时】',
    )
    return { text: partial, isError: false }
  }

  const scan = scanArtifacts(repos, filesDir, context, workspace)
  if (scan.registered.length > 0) onArtifact()

  const newFiles = scan.registered.map((item) => {
    let size = 0
    try {
      size = statSync(join(workspace.root, item)).size
    } catch {
      size = 0
    }
    return `${item}（${formatBytes(size)}）`
  })

  return {
    text: formatOutcome(outcome, command, timeoutMs, workspace, newFiles),
    isError: false,
    artifacts: buildArtifactRefs(workspace, scan.registered),
  }
}

/** 变更集展示上限：一条 npm install 可能产生成千上万项，上下文只留摘要 */
const CHANGE_LIST_MAX = 20

/** 比对执行前后的工作区指纹，记录变更集供同房下一轮发言参考 */
function recordWorkspaceChange(
  repos: Repositories,
  context: BuiltinToolContext,
  command: string,
  before: Snapshot,
  after: Snapshot,
  outcome: RunResult,
): void {
  // 中止的命令进程树被打断，文件状态不可信，不记变更
  if (outcome.aborted || outcome.spawnError) return
  const diff = diffSnapshot(before, after)
  if (diff.added.length + diff.modified.length + diff.removed.length === 0) return
  const shown = command.replace(/\s+/g, ' ').trim().slice(0, 160)
  const clamp = (list: string[]): string[] =>
    list.length > CHANGE_LIST_MAX
      ? [...list.slice(0, CHANGE_LIST_MAX), `…共 ${list.length} 项`]
      : list
  const summary = {
    added: clamp(diff.added),
    modified: clamp(diff.modified),
    removed: clamp(diff.removed),
  }
  recordShellChange(context.room.id, {
    personaId: context.personaId,
    command: shown,
    at: Date.now(),
    ...summary,
  })
  repos.eventLogs.append({
    roomId: context.room.id,
    kind: 'shell_change',
    at: new Date(),
    payload: { personaId: context.personaId, command: shown, ...summary },
  })
}

function formatOutcome(
  outcome: RunResult,
  command: string,
  timeoutMs: number,
  workspace: { policy: string; defaultCwd: string; mode: string },
  newFiles: string[],
): string {
  const isoLine =
    workspace.policy === 'danger-full-access'
      ? '【完全访问模式】不做写入限制，请确认当前部署可接受该风险'
      : '【弱隔离模式】未启用系统级沙箱，写入边界由进程内路径校验兜底'

  const shownCommand = command.replace(/\s+/g, ' ').trim().slice(0, 160)
  const parts: string[] = [
    isoLine,
    `命令：${shownCommand}`,
    `退出码 ${outcome.code ?? 'null'}（耗时 ${outcome.durationMs}ms，超时上限 ${timeoutMs}ms）`,
  ]

  const stdout = truncateMiddle(outcome.stdout.trimEnd(), STDOUT_BUDGET)
  const stderr = truncateMiddle(outcome.stderr.trimEnd(), STDERR_BUDGET)
  parts.push(stdout.length > 0 ? `【stdout】\n${stdout}` : '【stdout】（无输出）')
  if (stderr.length > 0) parts.push(`【stderr】\n${stderr}`)
  if (newFiles.length > 0) parts.push(`【新文件】\n${newFiles.map((item) => `- ${item}`).join('\n')}`)

  const text = parts.join('\n')
  return text.length > RESULT_TEXT_MAX ? truncateMiddle(text, RESULT_TEXT_MAX) : text
}
