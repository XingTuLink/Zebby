import type { ModelConfigRow } from '@zebby/db'
import type { SecretCipher, SpeechConnection } from '@zebby/model-gateway'

/**
 * 把一条模型配置翻译成语音适配器要的连接对象。
 *
 * 这里集中处理三件容易出错的细节：
 *   1. 密钥只在内存里解密，绝不进日志或 DTO
 *   2. capability 是 JSON 文本，损坏时当作空参数而不是抛错
 *   3. 协议字符串原样透传，由注册表决定用哪个适配器
 */
export function toSpeechConnection(row: ModelConfigRow, cipher: SecretCipher): SpeechConnection {
  let options: Record<string, unknown> | null = null
  if (row.capability) {
    try {
      const parsed = JSON.parse(row.capability) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        options = parsed as Record<string, unknown>
      }
    } catch {
      options = null
    }
  }
  return {
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    modelName: row.modelName,
    apiKey: row.apiKeyEncrypted ? cipher.decrypt(row.apiKeyEncrypted) : null,
    options,
  }
}

/** 音色优先级：分身自己的音色 > 配置的默认音色 > 清单第一个 */
export function pickVoice(
  options: Record<string, unknown> | null | undefined,
  personaVoiceId?: string | null,
): string {
  if (personaVoiceId) return personaVoiceId
  const defaultVoiceId = options?.defaultVoiceId
  if (typeof defaultVoiceId === 'string' && defaultVoiceId) return defaultVoiceId
  const voices = options?.voices
  if (Array.isArray(voices)) {
    const first = voices[0] as { id?: unknown } | undefined
    if (typeof first?.id === 'string') return first.id
  }
  return ''
}

/** 单次合成允许的字符上限，超出按此截断 */
export function maxSpeechChars(options: Record<string, unknown> | null | undefined): number {
  const raw = options?.maxChars
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.floor(raw), 20000)
  }
  return 2000
}
