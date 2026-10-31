import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { RoomRow } from '@zebby/db'
import { parseRoomSettingsJson } from '../serializers.js'
import { ARTIFACT_DIR } from './common.js'

/** 写入边界：与 settings.shell.policy 对齐 */
export type ShellPolicy = 'read-only' | 'workspace-write' | 'danger-full-access'

/** 房间工作区：managed=Zebby 托管目录，linked=用户已有的项目目录 */
export interface RoomWorkspace {
  mode: 'managed' | 'linked'
  /** 项目目录（managed=data/files/<roomId>；linked=用户目录 realpath） */
  root: string
  /** CLI 私有目录：managed=.work；linked=.zebby */
  workDir: string
  /** 用户可见产物目录 */
  artifactDir: string
  /** 产物扫描索引文件 */
  indexFile: string
  /** 命令缺省 cwd：managed=.work；linked=项目根 */
  defaultCwd: string
  /** 展示用相对路径（统一 / 分隔） */
  workDirLabel: string
  artifactDirLabel: string
  tmpDirLabel: string
  policy: ShellPolicy
  timeoutMs: number
  maskSecrets: boolean
}

export type WorkspaceResult = { ok: true; workspace: RoomWorkspace } | { ok: false; error: string }

/** 服务端禁止绑定的系统目录（v1 没有二次确认流程，直接拒绝更安全） */
const DENIED_PROJECT_ROOTS: string[] =
  process.platform === 'win32'
    ? ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)']
    : ['/etc', '/usr', '/bin', '/sbin', '/boot', '/proc', '/sys', '/dev']

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 120_000

/** Windows / macOS 大小写不敏感，边界比较统一小写化 */
function normalizeForCompare(path: string): string {
  return process.platform === 'linux' ? path : path.toLowerCase()
}

function isInside(root: string, target: string): boolean {
  const r = normalizeForCompare(root)
  const t = normalizeForCompare(target)
  if (t === r) return true
  return t.startsWith(r.endsWith(sep) ? r : `${r}${sep}`)
}

/** 把路径归一成展示用的相对路径（统一使用 /） */
export function toDisplayPath(root: string, abs: string): string {
  const rel = relative(root, abs) || '.'
  return rel.split(sep).join('/')
}

/**
 * 校验并规范化项目目录：
 * 必须是已存在的绝对路径目录；realpath 后作为唯一标识；受 ZEBBY_WORKSPACE_ROOTS 白名单约束。
 */
export function validateProjectDir(input: unknown): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof input !== 'string') return { ok: false, error: '目录路径必须是字符串' }
  const raw = input.trim()
  if (raw.length === 0) return { ok: false, error: '目录路径不能为空' }
  if (!isAbsolute(raw)) return { ok: false, error: '必须是绝对路径' }
  if (!existsSync(raw)) return { ok: false, error: '目录不存在' }
  let isDir = false
  try {
    isDir = statSync(raw).isDirectory()
  } catch {
    return { ok: false, error: '无法读取目录属性' }
  }
  if (!isDir) return { ok: false, error: '路径指向的不是目录' }

  let canonical: string
  try {
    canonical = realpathSync(raw)
  } catch {
    return { ok: false, error: '无法解析目录真实路径' }
  }

  for (const denied of DENIED_PROJECT_ROOTS) {
    if (isInside(denied, canonical)) return { ok: false, error: `不允许绑定系统目录：${denied}` }
  }

  const roots = process.env.ZEBBY_WORKSPACE_ROOTS
  if (roots && roots.trim().length > 0) {
    const allowed = roots
      .split(/[;,]/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && isAbsolute(item))
      .map((item) => {
        try {
          return realpathSync(item)
        } catch {
          return resolve(item)
        }
      })
    if (!allowed.some((root) => isInside(root, canonical))) {
      return { ok: false, error: '目录不在 ZEBBY_WORKSPACE_ROOTS 白名单内' }
    }
  }

  return { ok: true, path: canonical }
}

/** 解析房间当前工作区；linked 目录失效时返回错误而不是重建 */
export function resolveRoomWorkspace(filesDir: string, room: RoomRow): WorkspaceResult {
  const shell = parseRoomSettingsJson(room.settingsJson).shell
  const policy: ShellPolicy = shell?.policy ?? 'workspace-write'
  const timeoutMs =
    typeof shell?.timeoutMs === 'number'
      ? Math.min(MAX_TIMEOUT_MS, Math.max(1000, Math.trunc(shell.timeoutMs)))
      : DEFAULT_TIMEOUT_MS
  const maskSecrets = shell?.maskSecrets !== false

  const linkedPath = typeof shell?.workspacePath === 'string' ? shell.workspacePath.trim() : ''
  if (linkedPath.length > 0) {
    const checked = validateProjectDir(linkedPath)
    if (!checked.ok) return { ok: false, error: `绑定的项目目录不可用：${checked.error}` }
    const workDir = join(checked.path, '.zebby')
    return {
      ok: true,
      workspace: {
        mode: 'linked',
        root: checked.path,
        workDir,
        artifactDir: join(workDir, '产物'),
        indexFile: join(workDir, 'index.json'),
        defaultCwd: checked.path,
        workDirLabel: '.zebby',
        artifactDirLabel: '.zebby/产物',
        tmpDirLabel: '.zebby/tmp',
        policy,
        timeoutMs,
        maskSecrets,
      },
    }
  }

  const root = join(filesDir, room.id)
  const workDir = join(root, '.work')
  try {
    mkdirSync(join(workDir, 'tmp'), { recursive: true })
    mkdirSync(join(workDir, 'skills'), { recursive: true })
    mkdirSync(join(root, ARTIFACT_DIR), { recursive: true })
  } catch {
    return { ok: false, error: '无法创建房间工作区目录' }
  }
  return {
    ok: true,
    workspace: {
      mode: 'managed',
      root,
      workDir,
      artifactDir: join(root, ARTIFACT_DIR),
      indexFile: join(root, '.index.json'),
      defaultCwd: root,
      workDirLabel: '.work',
      artifactDirLabel: ARTIFACT_DIR,
      tmpDirLabel: '.work/tmp',
      policy,
      timeoutMs,
      maskSecrets,
    },
  }
}

/** 按需创建 linked 模式下的私有目录（v1 不提前写入用户项目） */
export function ensureWorkspaceDirs(workspace: RoomWorkspace): void {
  mkdirSync(join(workspace.workDir, 'tmp'), { recursive: true })
  mkdirSync(workspace.artifactDir, { recursive: true })
}

export type InsideResult = { ok: true; abs: string } | { ok: false; error: string }

/** 解析后仍须落在工作区内；不存在的路径按最近的已存在祖先做 realpath 校验 */
function realpathInside(root: string, target: string): boolean {
  let current = target
  for (let guard = 0; guard < 64; guard++) {
    if (existsSync(current)) {
      try {
        return isInside(realpathSync(root), realpathSync(current))
      } catch {
        return false
      }
    }
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
  return false
}

/**
 * 路径 jail：只接受相对工作区的路径，解析后 realpath 不得逃出 root。
 * 这是 v1 的「弱隔离」边界，平台沙箱后端起用后由内核接管。
 */
export function resolveWorkspacePath(
  workspace: RoomWorkspace,
  input: unknown,
  options: { mustExist?: boolean; mustBeDir?: boolean; mustBeFile?: boolean } = {},
): InsideResult {
  if (typeof input !== 'string' || input.trim().length === 0) {
    return { ok: false, error: '路径必须是非空字符串' }
  }
  const raw = input.trim()
  if (isAbsolute(raw)) return { ok: false, error: '只接受相对房间工作区的路径' }

  const abs = resolve(workspace.root, raw)
  if (!isInside(workspace.root, abs)) return { ok: false, error: '路径超出房间工作区' }
  // 根目录本身合法，不需要再找祖先
  if (abs !== resolve(workspace.root) && !realpathInside(workspace.root, abs)) {
    return { ok: false, error: '路径实际指向工作区之外（符号链接或上级目录逃逸）' }
  }

  if (options.mustExist) {
    if (!existsSync(abs)) return { ok: false, error: `路径不存在：${toDisplayPath(workspace.root, abs)}` }
    try {
      const stat = statSync(abs)
      if (options.mustBeDir && !stat.isDirectory()) return { ok: false, error: '路径不是目录' }
      if (options.mustBeFile && !stat.isFile()) return { ok: false, error: '路径不是文件' }
    } catch {
      return { ok: false, error: '无法读取路径属性' }
    }
  }
  return { ok: true, abs }
}

/* ------------------------------ 房间级互斥 ------------------------------ */

/** 排队超过该时长直接判定工作区繁忙，避免一条慢命令拖住整场讨论 */
const QUEUE_TIMEOUT_MS = 30_000

const workspaceQueues = new Map<string, Promise<unknown>>()

/** 互斥键：绑定同一目录的多个房间共用一把锁，读写仍然串行 */
export function workspaceLockKey(workspace: RoomWorkspace): string {
  return normalizeForCompare(workspace.root)
}

/** 互斥排队失败：kind=busy 超时，kind=aborted 入队前已被中止 */
export class WorkspaceQueueError extends Error {
  constructor(readonly kind: 'busy' | 'aborted') {
    super(`workspace queue ${kind}`)
    this.name = 'WorkspaceQueueError'
  }
}

/**
 * 同一工作区的 shell.run / fs.write / 产物扫描串行化，避免多分身互相覆盖。
 * 入队前与真正执行前都检查中止状态，被中止的命令不会 spawn。
 */
export async function runRoomExclusive<T>(
  key: string,
  fn: () => Promise<T>,
  signal?: AbortSignal,
  timeoutMs: number = QUEUE_TIMEOUT_MS,
): Promise<T> {
  if (signal?.aborted) throw new WorkspaceQueueError('aborted')

  const previous = workspaceQueues.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  // 先同步占位，后到者一定排在本次之后，不会同时进入临界区
  const tail = previous.catch(() => undefined).then(() => gate)
  workspaceQueues.set(key, tail)

  try {
    const ready = await Promise.race([
      previous.catch(() => undefined).then(() => true),
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs)
        timer.unref?.()
      }),
    ])
    if (!ready) throw new WorkspaceQueueError('busy')
    if (signal?.aborted) throw new WorkspaceQueueError('aborted')
    return await fn()
  } finally {
    release()
    if (workspaceQueues.get(key) === tail) workspaceQueues.delete(key)
  }
}
