import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Repositories } from '@zebby/db'
import { ARTIFACT_REFS_MAX, inferArtifactKind, type ArtifactRef } from '@zebby/shared'
import { artifactTypeOf, aiWriteStem, isValidArtifactFileName, persistArtifact } from '../domain/ai-write.js'
import type { BuiltinToolContext } from './common.js'
import { ARTIFACT_DIR } from './common.js'
import { ensureWorkspaceDirs, toDisplayPath, type RoomWorkspace } from './workspace.js'

/** 单个产物上限，与 room_docs 上限同口径 */
const ARTIFACT_MAX_BYTES = 50 * 1024 * 1024
/** 单次扫描最多处理的文件数，避免代码工程拖死进程 */
const SCAN_FILE_LIMIT = 2000
/** 命中即整目录跳过的名称 */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'target',
  'venv',
  '.venv',
  '__pycache__',
  'tmp',
  'skills',
])
/** 敏感文件：默认不登记（与 fs.read 的脱敏口径一致） */
const SECRET_FILE_RE = /(?:^\.env|\.pem$|\.key$|id_rsa|id_ed25519|credentials(?:\.[a-z0-9]+)?\.json$)/i

/** 需要抽取正文入库的类型（检索与预览都依赖 room_docs.text） */
const TEXT_KINDS = new Set(['doc/md', 'doc/html', 'doc/csv', 'doc/json', 'doc/txt'])
const TEXT_EXTRACT_MAX = 200_000

interface IndexEntry {
  size: number
  mtime: number
}

type IndexMap = Record<string, IndexEntry>

export interface ScanOutcome {
  /** 新登记/内容变化的产物（展示用相对路径） */
  registered: string[]
  /** 跳过或失败的数量 */
  skipped: number
}

function readIndex(indexFile: string): IndexMap {
  try {
    const parsed: unknown = JSON.parse(readFileSync(indexFile, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return {}
    const map: IndexMap = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const entry = value as { size?: unknown; mtime?: unknown }
      if (typeof entry.size !== 'number' || typeof entry.mtime !== 'number') continue
      map[key] = { size: entry.size, mtime: entry.mtime }
    }
    return map
  } catch {
    return {}
  }
}

function writeIndex(indexFile: string, map: IndexMap): void {
  try {
    mkdirSync(dirname(indexFile), { recursive: true })
    const tmp = `${indexFile}.tmp`
    writeFileSync(tmp, JSON.stringify(map), 'utf8')
    renameSync(tmp, indexFile)
  } catch {
    // 索引写失败不影响本次登记，下次扫描会重新比较
  }
}

interface Candidate {
  abs: string
  /** 展示用相对路径，作为索引键 */
  key: string
}

function walk(root: string, workspace: RoomWorkspace, out: Candidate[]): void {
  if (!existsSync(root)) return
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return
  }
  for (const name of entries) {
    if (out.length >= SCAN_FILE_LIMIT) return
    // 隐藏文件与索引文件不进产物（.index.json、.env、临时文件等）
    if (name.startsWith('.')) continue
    const abs = join(root, name)
    let stat
    try {
      stat = statSync(abs)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue
      walk(abs, workspace, out)
      continue
    }
    if (!stat.isFile()) continue
    if (stat.size === 0 || stat.size > ARTIFACT_MAX_BYTES) continue
    if (workspace.maskSecrets && SECRET_FILE_RE.test(name)) continue
    if (!artifactTypeOf(name)) continue
    out.push({ abs, key: toDisplayPath(workspace.root, abs) })
  }
}

/** 展示路径 → 登记文件名：去掉工作区私有目录前缀，嵌套层级用 - 连接 */
function targetFileName(workspace: RoomWorkspace, displayPath: string): string | null {
  let rel = displayPath
  const prefixes = [`${workspace.artifactDirLabel}/`, `${workspace.workDirLabel}/`]
  for (const prefix of prefixes) {
    if (rel.startsWith(prefix)) {
      rel = rel.slice(prefix.length)
      break
    }
  }
  const flattened = rel
    .split('/')
    .filter((part) => part.length > 0)
    .join('-')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!flattened || !isValidArtifactFileName(flattened)) return null
  return flattened
}

/**
 * 产物回流：扫描工作区新增/变化的文件，按扩展名白名单登记为 room_docs。
 * managed 扫描 .work 与 工具产物；linked 只扫 .zebby/产物（代码改动不进工作区列表）。
 */
export function scanArtifacts(
  repos: Repositories,
  filesDir: string,
  context: BuiltinToolContext,
  workspace: RoomWorkspace,
): ScanOutcome {
  ensureWorkspaceDirs(workspace)

  // managed 与 shell 的 cwd 统一为房间根目录：fs.write 和 shell.run 的
  // 相对路径必须落到同一个真实目录，否则"脚本写好了却执行不到"
  const roots = workspace.mode === 'managed' ? [workspace.root] : [workspace.artifactDir]

  const candidates: Candidate[] = []
  for (const root of roots) walk(root, workspace, candidates)

  const index = readIndex(workspace.indexFile)
  const registered: string[] = []
  let skipped = 0
  let changed = false

  for (const candidate of candidates) {
    let stat
    try {
      stat = statSync(candidate.abs)
    } catch {
      continue
    }
    const known = index[candidate.key]
    if (known && known.size === stat.size && known.mtime === stat.mtimeMs) continue

    const name = targetFileName(workspace, candidate.key)
    if (!name) {
      skipped += 1
      continue
    }

    let bytes: Buffer
    try {
      bytes = readFileSync(candidate.abs)
    } catch {
      skipped += 1
      continue
    }
    if (bytes.length === 0) continue

    const type = artifactTypeOf(name)
    const text =
      type && TEXT_KINDS.has(type.kind) ? bytes.toString('utf8').slice(0, TEXT_EXTRACT_MAX) : undefined

    const result = persistArtifact(repos, filesDir, context.room, {
      dir: ARTIFACT_DIR,
      file: name,
      bytes,
      text,
      title: aiWriteStem(name),
      uploaderId: context.personaId,
    })
    if (!result.ok) {
      skipped += 1
      continue
    }

    registered.push(candidate.key)
    index[candidate.key] = { size: stat.size, mtime: stat.mtimeMs }
    // 落盘副本也在扫描范围内，先记入索引，避免下一轮被当成新文件重复登记
    try {
      const copyStat = statSync(result.path)
      index[toDisplayPath(workspace.root, result.path)] = { size: copyStat.size, mtime: copyStat.mtimeMs }
    } catch {
      // 副本不存在时忽略
    }
    changed = true
  }

  if (changed) writeIndex(workspace.indexFile, index)
  return { registered, skipped }
}

/**
 * 把本轮扫描登记的展示路径映射为气泡产物卡引用：
 * 去重、限上限，按扩展名取 mime/size，不存在的文件跳过（不阻断工具结果）。
 */
export function buildArtifactRefs(
  workspace: RoomWorkspace,
  registered: string[],
): ArtifactRef[] {
  const refs: ArtifactRef[] = []
  const seen = new Set<string>()
  for (const rel of registered) {
    if (refs.length >= ARTIFACT_REFS_MAX) break
    if (seen.has(rel)) continue
    const name = basename(rel)
    const type = artifactTypeOf(name)
    if (!type) continue
    let size = 0
    try {
      size = statSync(join(workspace.root, rel)).size
    } catch {
      continue
    }
    seen.add(rel)
    refs.push({
      name,
      path: rel,
      mime: type.mime,
      size,
      kind: inferArtifactKind(name, type.mime),
      source: 'tool',
    })
  }
  return refs
}

/** 是否疑似敏感文件名（fs.read 脱敏用） */
export function isSecretFileName(file: string): boolean {
  return SECRET_FILE_RE.test(basename(file))
}
