import { existsSync } from 'node:fs'
import { basename } from 'node:path'

/** 命令方言：POSIX 系（bash/zsh/sh）与 Windows cmd */
export type ShellKind = 'posix' | 'cmd'

export interface ShellSpec {
  kind: ShellKind
  /** 可执行文件（绝对路径或命令名） */
  path: string
  /** 写进提示词的方言描述，如「Windows + Git Bash」 */
  label: string
}

let cached: ShellSpec | null = null

function platformLabel(): string {
  switch (process.platform) {
    case 'win32':
      return 'Windows'
    case 'darwin':
      return 'macOS'
    default:
      return 'Linux'
  }
}

function kindOf(path: string): ShellKind {
  const name = basename(path).toLowerCase()
  return name === 'cmd' || name === 'cmd.exe' ? 'cmd' : 'posix'
}

function labelOf(spec: Omit<ShellSpec, 'label'>): ShellSpec {
  const name = basename(spec.path) || spec.path
  return { ...spec, label: `${platformLabel()} + ${name}` }
}

function fromEnvShell(): ShellSpec | null {
  const raw = process.env.ZEBBY_SHELL?.trim()
  if (!raw) return null
  const isPath = raw.includes('/') || raw.includes('\\')
  if (isPath && !existsSync(raw)) return null
  return labelOf({ kind: kindOf(raw), path: raw })
}

/** 解析实际 shell（启动时算一次，结果缓存）；ZEBBY_SHELL 优先 */
export function resolveShell(): ShellSpec {
  if (cached) return cached

  const fromEnv = fromEnvShell()
  if (fromEnv) {
    cached = fromEnv
    return cached
  }

  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
      process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Programs\\Git\\bin\\bash.exe` : '',
    ].filter((item) => item.length > 0)
    const gitBash = candidates.find((item) => existsSync(item))
    cached = gitBash
      ? labelOf({ kind: 'posix', path: gitBash })
      : labelOf({ kind: 'cmd', path: process.env.ComSpec || 'cmd.exe' })
    return cached
  }

  const userShell = process.env.SHELL?.trim()
  if (userShell && existsSync(userShell)) {
    cached = labelOf({ kind: kindOf(userShell), path: userShell })
    return cached
  }
  if (existsSync('/bin/bash')) {
    cached = labelOf({ kind: 'posix', path: '/bin/bash' })
    return cached
  }
  cached = labelOf({ kind: 'posix', path: '/bin/sh' })
  return cached
}

/** 平台对应的 spawn 参数：POSIX 用 -lc，cmd 用 /d /s /c */
export function shellArgs(spec: ShellSpec, command: string): string[] {
  if (spec.kind === 'cmd') {
    // 强制 UTF-8 代码页，避免中文输出乱码（>nul 吞掉 chcp 自身的提示）
    return ['/d', '/s', '/c', `chcp 65001 >nul & ${command}`]
  }
  return ['-lc', command]
}
