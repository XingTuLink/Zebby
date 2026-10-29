/** 危险命令黑名单：始终生效，命中即拒绝执行 */
export const DEFAULT_DENY_PATTERNS: readonly string[] = [
  '\\brm\\s+-[a-z]*r[a-z]*f[a-z]*\\s+(?:/|~)(?:\\s|$|\\*)',
  '\\bmkfs(?:\\.[a-z0-9]+)?\\b',
  '\\bdd\\s+[^\\n|;&]*of=/dev/',
  '\\bformat\\s+[a-z]:',
  '(?:^\\s*|[;&|]\\s*)(?:shutdown|reboot)\\b',
  ':\\s*\\(\\s*\\)\\s*\\{\\s*:\\s*\\|\\s*:\\s*&\\s*\\}',
  'curl\\s+[^\\n|]*\\|\\s*(?:bash|sh)\\b',
  'wget\\s+[^\\n|]*\\|\\s*(?:bash|sh)\\b',
]

export interface CommandGuardSettings {
  mode?: 'auto' | 'allowlist'
  denyPatterns?: string[]
  allowPatterns?: string[]
}

export type CommandGuardResult =
  | { ok: true }
  | { ok: false; reason: string }

function compile(patterns: readonly string[] | undefined): Array<{ source: string; re: RegExp }> {
  const compiled: Array<{ source: string; re: RegExp }> = []
  for (const source of patterns ?? []) {
    try {
      compiled.push({ source, re: new RegExp(source, 'i') })
    } catch {
      // 用户写的非法正则直接忽略，不阻断其它规则
    }
  }
  return compiled
}

/** 命令守卫：默认黑名单 + 房间追加黑名单；allowlist 模式还要求命中白名单 */
export function checkCommand(command: string, settings: CommandGuardSettings = {}): CommandGuardResult {
  const deny = [
    ...compile(DEFAULT_DENY_PATTERNS),
    ...compile(settings.denyPatterns),
  ]
  for (const rule of deny) {
    if (rule.re.test(command)) {
      return { ok: false, reason: `命中危险命令规则：/${rule.source}/` }
    }
  }

  if (settings.mode === 'allowlist') {
    const allow = compile(settings.allowPatterns)
    if (allow.length === 0) return { ok: false, reason: '房间处于白名单模式，但没有配置任何白名单规则' }
    if (!allow.some((rule) => rule.re.test(command))) {
      return { ok: false, reason: '命令未命中房间白名单，已拒绝执行' }
    }
  }
  return { ok: true }
}
