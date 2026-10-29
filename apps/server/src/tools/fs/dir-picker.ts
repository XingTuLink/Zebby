import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { DirEntry, DirListing } from '@zebby/shared'
import type { ExplorerResult } from './explorer.js'

/** 单次最多返回的子目录数 */
export const DIR_PICKER_MAX_ENTRIES = 300

function realpathOr(input: string): string {
  try {
    return realpathSync(input)
  } catch {
    return input
  }
}

/** 常用位置：主目录 + 本机盘符（POSIX 只给根目录） */
function suggestions(): DirEntry[] {
  const items: DirEntry[] = []
  const home = realpathOr(homedir())
  if (existsSync(home)) items.push({ name: '~', path: home })
  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${letter}:\\`
      if (existsSync(root)) items.push({ name: `${letter}:`, path: root })
    }
  } else if (existsSync('/')) {
    items.push({ name: '/', path: '/' })
  }
  return items
}

function parentOf(path: string): string | null {
  const parent = dirname(path)
  return parent === path ? null : parent
}

/**
 * 浏览服务器所在机器的目录（只列文件夹，只读）。
 * 用于房间配置里“选择工作目录”，避免让用户手输绝对路径。
 */
export function listHostDirectories(input?: string): ExplorerResult<DirListing> {
  const hints = suggestions()
  const raw = (input ?? '').trim()
  if (raw.length === 0) {
    return {
      ok: true,
      value: { path: '', parent: null, entries: [], suggestions: hints, truncated: false },
    }
  }

  const target = isAbsolute(raw) ? raw : resolve(raw)
  let canonical: string
  try {
    canonical = realpathSync(target)
    if (!statSync(canonical).isDirectory()) {
      return { ok: false, error: '路径指向的不是文件夹', code: 'invalid_path' }
    }
  } catch {
    return { ok: false, error: '目录不存在或无法访问', code: 'not_found' }
  }

  let dirents
  try {
    dirents = readdirSync(canonical, { withFileTypes: true })
  } catch {
    return { ok: false, error: '无法读取该目录', code: 'failed' }
  }

  const dirs = dirents
    .filter((dirent) => dirent.isDirectory() && !dirent.isSymbolicLink() && !dirent.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))
  const entries = dirs.slice(0, DIR_PICKER_MAX_ENTRIES).map((dirent) => ({
    name: dirent.name,
    path: join(canonical, dirent.name),
  }))

  return {
    ok: true,
    value: {
      path: canonical,
      parent: parentOf(canonical),
      entries,
      suggestions: hints,
      truncated: dirs.length > DIR_PICKER_MAX_ENTRIES,
    },
  }
}
