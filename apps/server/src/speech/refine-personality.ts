import { createProvider, type FetchLike, type SecretCipher } from '@zebby/model-gateway'
import {
  PERSONALITY_REFINER_PROMPT,
  buildRefinerUserMessage,
} from '@zebby/prompts'
import type { Repositories } from '@zebby/db'

/** 优化结果最大长度（与协议 PERSONALITY_MAX 对齐），超出截断防止弱模型啰嗦 */
const REFINED_MAX_CHARS = 4000

export class PersonalityRefiner {
  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly fetchImpl?: FetchLike,
  ) {}

  /**
   * 用指定模型配置把名字/性格草稿扩写为完整性格档。
   * 配置不存在或停用抛错由路由归一化；上游错误透传 GatewayError。
   */
  async refine(modelConfigId: string, name: string, personality: string): Promise<string> {
    const config = this.repos.modelConfigs.get(modelConfigId)
    if (!config) throw new RefinerError('model.not_found')
    if (!config.enabled) throw new RefinerError('model.config_disabled')

    let apiKey: string | null = null
    if (config.apiKeyEncrypted) {
      try {
        apiKey = this.cipher.decrypt(config.apiKeyEncrypted)
      } catch {
        throw new RefinerError('model.config_invalid')
      }
    }

    const provider = createProvider(
      {
        protocol: config.protocol,
        baseUrl: config.baseUrl,
        modelName: config.modelName,
        numCtx: config.numCtx,
        ...(apiKey ? { apiKey } : {}),
      },
      this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    )

    let text = ''
    try {
      for await (const ev of provider.streamChat({
        model: config.modelName,
        messages: [
          { role: 'system', content: PERSONALITY_REFINER_PROMPT },
          { role: 'user', content: buildRefinerUserMessage({ name, personality }) },
        ],
      }, new AbortController().signal)) {
        if (ev.type === 'chunk') {
          text += ev.text
          if (text.length > REFINED_MAX_CHARS) break
        } else if (ev.type === 'error') {
          throw new RefinerError(ev.errorKey)
        }
      }
    } catch (err) {
      if (err instanceof RefinerError) throw err
      // 连接失败/坏帧/超时等统一归一化，具体键由网关错误类携带时优先取用
      throw new RefinerError(
        typeof err === 'object' && err && 'errorKey' in err
          ? String((err as { errorKey: unknown }).errorKey)
          : 'model.upstream_error',
      )
    }

    const refined = text.trim()
    if (!refined) throw new RefinerError('model.empty_response')
    return refined
  }
}

/** 可安全映射为错误响应键的业务错误 */
export class RefinerError extends Error {
  constructor(readonly errorKey: string) {
    super(errorKey)
    this.name = 'RefinerError'
  }
}
