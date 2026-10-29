/** 透传给子进程的环境变量白名单：只保留运行命令必需的系统变量 */
const BASE_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'TEMP',
  'TMP',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'SystemRoot',
  'SystemDrive',
  'ComSpec',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'SHELL',
  'TERM',
  'LANG',
  'LC_ALL',
]

/** 敏感键：即使出现在白名单也不透传（除非显式声明确实需要） */
const SENSITIVE = [/^ZEBBY_/i, /_KEY$/i, /_TOKEN$/i, /_SECRET$/i, /_PASSWORD$/i, /_CREDENTIAL/i]

function isSensitive(key: string): boolean {
  return SENSITIVE.some((pattern) => pattern.test(key))
}

/** ZEBBY_SHELL_ALLOW_ENV=KEY1,KEY2 显式追加透传键 */
function declaredKeys(): Set<string> {
  const raw = process.env.ZEBBY_SHELL_ALLOW_ENV ?? ''
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  )
}

/**
 * 构造子进程环境：白名单 + 显式声明；房间传来的 env 只取白名单内的键。
 * 强制丢弃 ZEBBY_*、*_KEY、*_TOKEN、*_SECRET、*_PASSWORD，防止模型密钥泄漏。
 */
export function buildChildEnv(extra?: Record<string, unknown>): Record<string, string> {
  const base = new Set(BASE_KEYS)
  const declared = declaredKeys()
  const allowed = new Set([...base, ...declared])
  const env: Record<string, string> = {}

  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue
    if (!allowed.has(key)) continue
    if (isSensitive(key) && !declared.has(key)) continue
    env[key] = value
  }

  if (extra && typeof extra === 'object') {
    for (const [key, value] of Object.entries(extra)) {
      if (!allowed.has(key) || isSensitive(key)) continue
      if (typeof value === 'string') env[key] = value
      else if (typeof value === 'number' || typeof value === 'boolean') env[key] = String(value)
    }
  }

  // 统一 UTF-8 输出，避免中文在管道里变成乱码
  if (!env.LANG) env.LANG = 'C.UTF-8'
  if (!env.LC_ALL) env.LC_ALL = 'C.UTF-8'
  return env
}
