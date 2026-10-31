import { readdirSync, statSync, type Dirent } from 'node:fs'
import { join, relative, sep } from 'node:path'

/** 快照上限：工作区过大时只看前若干项，避免一条命令拖慢整轮发言 */
const MAX_SNAPSHOT_ENTRIES = 3000
/** 目录递归深度上限：超出部分视为项目杂项，不参与变更比对 */
const MAX_SNAPSHOT_DEPTH = 6
/** 不进入比对的目录：依赖与版本库体积大、变更频率高 */
const SKIP_DIRS = new Set(['node_modules', '.git'])
/** 每个房间保留的最近变更集条数 */
const KEEP_CHANGES = 5
/** 变更集过期时长：太久以前的改动不再注入上下文 */
const CHANGE_TTL_MS = 30 * 60 * 1000

/** 一次 shell 执行造成的文件变化 */
export interface ShellChangeSet {
  personaId: string
  /** 触发本次改动的命令（截断后用于展示） */
  command: string
  at: number
  added: string[]
  modified: string[]
  removed: string[]
}

/** 相对路径文件指纹：mtime + size 足够判断「改了没有」 */
export type Snapshot = Map<string, string>

const changes = new Map<string, ShellChangeSet[]>()

function fingerprint(path: string): string | null {
  try {
    const stat = statSync(path)
    return `${stat.mtimeMs}:${stat.size}`
  } catch {
    return null
  }
}

/** 递归取工作区文件指纹；只用于变更比对，不读文件内容 */
export function snapshotWorkspace(root: string): Snapshot {
  const result: Snapshot = new Map()
  const visit = (dir: string, depth: number): void => {
    if (result.size >= MAX_SNAPSHOT_ENTRIES) return
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (result.size >= MAX_SNAPSHOT_ENTRIES) return
      const name = String(entry.name)
      if (SKIP_DIRS.has(name)) continue
      const abs = join(dir, name)
      if (entry.isDirectory()) {
        if (depth >= MAX_SNAPSHOT_DEPTH) continue
        visit(abs, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const fp = fingerprint(abs)
      if (fp) result.set(relative(root, abs).split(sep).join('/'), fp)
    }
  }
  visit(root, 0)
  return result
}

/** 对比前后快照得到新增/修改/删除；内存中只保留相对路径，不落库 */
export function diffSnapshot(before: Snapshot, after: Snapshot): {
  added: string[]
  modified: string[]
  removed: string[]
} {
  const added: string[] = []
  const modified: string[] = []
  const removed: string[] = []
  for (const [path, fp] of after) {
    const prev = before.get(path)
    if (prev === undefined) added.push(path)
    else if (prev !== fp) modified.push(path)
  }
  for (const path of before.keys()) {
    if (!after.has(path)) removed.push(path)
  }
  return { added, modified, removed }
}

/** 记录一次 shell 变更集，供同房下一轮发言看到「最近工作区变更」 */
export function recordShellChange(roomId: string, change: ShellChangeSet): void {
  if (change.added.length + change.modified.length + change.removed.length === 0) return
  const list = changes.get(roomId) ?? []
  list.push(change)
  while (list.length > KEEP_CHANGES) list.shift()
  changes.set(roomId, list)
}

/** 取房间内未过期的变更集（旧在前） */
export function recentShellChanges(roomId: string, now = Date.now()): ShellChangeSet[] {
  const list = changes.get(roomId)
  if (!list) return []
  const fresh = list.filter((item) => now - item.at <= CHANGE_TTL_MS)
  if (fresh.length === 0) changes.delete(roomId)
  else if (fresh.length !== list.length) changes.set(roomId, fresh)
  return fresh
}
