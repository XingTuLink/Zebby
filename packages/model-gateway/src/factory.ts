import type { ModelProvider } from '@zebby/core'
import { GatewayError } from './errors.js'
import { OpenAICompatibleProvider } from './providers/openai-compatible.js'
import { OllamaProvider } from './providers/ollama.js'
import type { ProviderConnection, ProviderRuntimeOptions } from './types.js'

/** 按配置协议构造归一化模型提供商 */
export function createProvider(
  conn: ProviderConnection,
  runtime: ProviderRuntimeOptions = {},
): ModelProvider {
  if (conn.protocol === 'ollama') {
    return new OllamaProvider({
      baseUrl: conn.baseUrl,
      modelName: conn.modelName,
      ...(conn.numCtx != null ? { numCtx: conn.numCtx } : {}),
      ...runtime,
    })
  }
  // 语音类协议没有对话能力，用错地方时明确报错而不是悄悄走 OpenAI 兼容
  if (conn.protocol !== 'openai_compatible') {
    throw new GatewayError(
      'model.config_invalid',
      `协议 ${conn.protocol} 不能用于对话模型；分身请绑定 llm 类型的配置`,
    )
  }
  return new OpenAICompatibleProvider({
    baseUrl: conn.baseUrl,
    modelName: conn.modelName,
    apiKey: conn.apiKey,
    ...runtime,
  })
}
