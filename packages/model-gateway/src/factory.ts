import type { ModelProvider } from '@zebby/core'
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
  return new OpenAICompatibleProvider({
    baseUrl: conn.baseUrl,
    modelName: conn.modelName,
    apiKey: conn.apiKey,
    ...runtime,
  })
}
