import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { buildChildEnv } from './shell/env.js'
import { resolveShell } from './shell/platform.js'

const execFileAsync = promisify(execFile)

/** 探测候选：命令名 + 展示名 + 归一化的能力键（同一运行时多个别名共用一个键） */
const PROBES: Array<{ cmd: string; label: string; key: string; versionArg: string }> = [
  { cmd: 'python3', label: 'python3', key: 'python', versionArg: '--version' },
  { cmd: 'python', label: 'python', key: 'python', versionArg: '--version' },
  { cmd: 'node', label: 'node', key: 'node', versionArg: '--version' },
  { cmd: 'npm', label: 'npm', key: 'node', versionArg: '--version' },
  { cmd: 'git', label: 'git', key: 'git', versionArg: '--version' },
  { cmd: 'pandoc', label: 'pandoc', key: 'pandoc', versionArg: '--version' },
  { cmd: 'soffice', label: 'soffice', key: 'soffice', versionArg: '--version' },
]

const PROBE_TIMEOUT_MS = 2000
const LINE_MAX = 200

let line: string | null = null
let pending: Promise<void> | null = null
/** 探测成功的归一化能力键，供技能包运行时提示使用 */
const availableKeys = new Set<string>()

function firstLine(text: string): string {
  const value = text.split(/\r?\n/)[0]?.trim() ?? ''
  return value.length > 40 ? `${value.slice(0, 40)}…` : value
}

/**
 * 启动时探测一次可用运行时，结果缓存在内存并注入提示词。
 * 探测失败（命令不存在/超时）视为不可用，不阻塞启动。
 */
export async function probeCapabilities(): Promise<void> {
  if (pending) return pending
  if (process.env.ZEBBY_SHELL === '0') return
  pending = (async () => {
    const available: string[] = []
    const missing: string[] = []
    await Promise.all(
      PROBES.map(async (probe) => {
        try {
          const { stdout, stderr } = await execFileAsync(probe.cmd, [probe.versionArg], {
            timeout: PROBE_TIMEOUT_MS,
            windowsHide: true,
            env: buildChildEnv(),
          })
          const version = firstLine(`${stdout ?? ''}\n${stderr ?? ''}`)
          available.push(version ? `${probe.label} ${version}` : probe.label)
          availableKeys.add(probe.key)
        } catch {
          missing.push(probe.label)
        }
      }),
    )
    const shell = resolveShell()
    const parts = [`【执行环境】${shell.label}`]
    if (available.length > 0) parts.push(`可用：${available.slice(0, 5).join('、')}`)
    if (missing.length > 0) parts.push(`不可用：${missing.join('、')}`)
    line = parts.join('；').slice(0, LINE_MAX)
  })()
  return pending
}

/** 本轮提示词用的执行环境一行；探测未完成或服务端关闭时返回 null */
export function getCapabilityLine(): string | null {
  if (process.env.ZEBBY_SHELL === '0') return null
  return line
}

/** 把 bin 名归一成探测键；未知返回 null */
export function capabilityKeyOf(bin: string): string | null {
  const name = bin.trim().toLowerCase()
  if (name === 'python' || name === 'python3' || name === 'pip') return 'python'
  if (name === 'node' || name === 'npm' || name === 'npx') return 'node'
  if (name === 'git') return 'git'
  if (name === 'pandoc') return 'pandoc'
  if (name === 'soffice' || name === 'libreoffice') return 'soffice'
  return null
}

/** 单个能力是否可用；探测未完成或不可用都返回 false */
export function isCapabilityAvailable(name: string): boolean {
  if (process.env.ZEBBY_SHELL === '0') return false
  return availableKeys.has(name)
}

/** 生成「python3 可用 / node 不可用」形式的短句 */
export function runtimeLine(bins: string[]): string {
  return bins
    .map((bin) => {
      const key = capabilityKeyOf(bin)
      return `${bin} ${key && isCapabilityAvailable(key) ? '可用' : '不可用'}`
    })
    .join(' / ')
}
