import type { SecretCipher } from '@zebby/model-gateway'

/** 打码后的占位符 */
export const REDACTED = '***'

/** 键名命中即视为敏感（参数与 headers 共用同一规则） */
const SENSITIVE_KEY_RE =
  /(token|secret|password|passwd|api[_-]?key|authorization|auth|cookie|credential)/i

export class McpSecretError extends Error {
  constructor(readonly errorKey = 'mcp.secretUnsealFailed') {
    super('MCP 凭据无法解密')
    this.name = 'McpSecretError'
  }
}

/** 空的 env / headers 落库为 null，避免存一段无意义的空 JSON 密文 */
export function sealSecrets(
  cipher: SecretCipher,
  value: Record<string, string> | null | undefined,
): string | null {
  if (!value) return null
  const entries = Object.entries(value).filter(([key]) => key.trim().length > 0)
  if (entries.length === 0) return null
  return cipher.encrypt(JSON.stringify(Object.fromEntries(entries)))
}

/** 解密为键值表；密文损坏或内容不是对象时抛出 McpSecretError */
export function unsealSecrets(
  cipher: SecretCipher,
  sealed: string | null | undefined,
): Record<string, string> {
  if (!sealed) return {}
  try {
    const parsed = JSON.parse(cipher.decrypt(sealed)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') out[key] = value
    }
    return out
  } catch {
    throw new McpSecretError()
  }
}

/** 只回键名，供列表与详情响应使用；解密失败时视为没有配置 */
export function secretKeys(cipher: SecretCipher, sealed: string | null | undefined): string[] {
  try {
    return Object.keys(unsealSecrets(cipher, sealed)).sort()
  } catch {
    return []
  }
}

/** 参数落库前按敏感键名打码，保留结构便于用户核对 */
export function redactArguments(value: unknown, knownSecrets: readonly string[] = []): unknown {
  if (typeof value === 'string') return redactKnownSecrets(value, knownSecrets)
  if (Array.isArray(value)) return value.map((item) => redactArguments(item, knownSecrets))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? REDACTED : redactArguments(item, knownSecrets)
    }
    return out
  }
  return value
}

/** 已配置的凭据值若原样出现在文本里，一律替换为占位符 */
export function redactKnownSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret.length < 4) continue
    out = out.split(secret).join(REDACTED)
  }
  return out
}

/** 解析 stdio 参数；损坏的 JSON 回退为空数组，避免整台服务器不可用 */
export function parseArgs(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}
