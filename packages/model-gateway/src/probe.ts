import type { StreamEvent } from '@zebby/core'
import { GatewayError } from './errors.js'
import { createProvider } from './factory.js'
import type { ProviderConnection, ProviderRuntimeOptions } from './types.js'

export interface ProbeResult {
  ok: boolean
  latencyMs: number
  tokensIn?: number
  tokensOut?: number
  cachedIn?: number
  estimated?: boolean
  errorKey?: string
  /** 仅供界面展示的简短失败信息，不含密钥与头部 */
  message?: string
}

/**
 * 连通性 + 计费探测：以 1 个输出 token 的最小请求完整跑通一次流式调用。
 * 成功时回传首帧延迟与 usage（部分端点首帧即带计数）。
 */
export async function probeConnection(
  conn: ProviderConnection,
  runtime: ProviderRuntimeOptions = {},
): Promise<ProbeResult> {
  const started = Date.now()
  try {
    // 放在 try 内：协议/配置不合法时 createProvider 会同步抛，不能让探测把调用方带走
    const provider = createProvider(conn, {
      connectTimeoutMs: runtime.connectTimeoutMs ?? 8_000,
      idleTimeoutMs: runtime.idleTimeoutMs ?? 20_000,
      maxRetries: 0,
      fetchImpl: runtime.fetchImpl,
    })
    const result: ProbeResult = { ok: true, latencyMs: 0 }
    for await (const evt of provider.streamChat(
      {
        model: conn.modelName,
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 1,
      },
      new AbortController().signal,
    )) {
      collectProbeEvent(evt, result)
    }
    result.latencyMs = Date.now() - started
    return result
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      ...(err instanceof GatewayError
        ? { errorKey: err.errorKey, message: err.message }
        : { errorKey: 'model.network_error' as const, message: '探测失败' }),
    }
  }
}

function collectProbeEvent(evt: StreamEvent, result: ProbeResult): void {
  if (evt.type === 'usage') {
    result.tokensIn = evt.tokensIn
    result.tokensOut = evt.tokensOut
    result.estimated = evt.estimated
    if (evt.cachedIn !== undefined) result.cachedIn = evt.cachedIn
  }
  if (evt.type === 'error' && result.ok) {
    result.ok = false
    result.errorKey = evt.errorKey
    result.message = '上游在流式响应中返回错误'
  }
}
