import type {
  ChatMessage,
  ModelProvider,
  NormalizedChatRequest,
  StreamEvent,
} from '@zebby/core'
import {
  GatewayError,
  isRetriableErrorKey,
  normalizeFetchError,
} from '../errors.js'
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  createAbortHub,
  joinUrl,
} from '../http.js'
import { parseNdjson } from '../streaming.js'
import { estimateInputTokens, estimateTokens } from '../tokens.js'
import type { FetchLike } from '../types.js'

export interface OllamaOptions {
  baseUrl: string
  modelName: string
  /** 上下文窗口 token 数；缺省沿用 Ollama 默认（窗口过小会静默截断 prompt） */
  numCtx?: number
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  maxRetries?: number
  fetchImpl?: FetchLike
}

interface OllamaToolCall {
  /** 原生接口不回 id，由网关按本轮序号生成 */
  function?: { name?: string; arguments?: unknown }
}

interface OllamaFrame {
  model?: string
  message?: {
    role?: string
    content?: string
    thinking?: string
    tool_calls?: OllamaToolCall[]
  }
  done?: boolean
  /** 末帧：输入 token（prompt 评估数） */
  prompt_eval_count?: number
  /** 末帧：输出 token（生成评估数） */
  eval_count?: number
  error?: string
}

/**
 * Ollama 适配器（/api/chat，NDJSON 流式）。
 * usage 取末帧 prompt_eval_count / eval_count；缺失时本地估算。
 */
export class OllamaProvider implements ModelProvider {
  readonly id = 'ollama'
  private readonly fetchImpl: FetchLike
  private readonly connectTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly maxRetries: number

  constructor(private readonly opts: OllamaOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    this.maxRetries = opts.maxRetries ?? 1
  }

  async *streamChat(
    req: NormalizedChatRequest,
    signal: AbortSignal,
  ): AsyncGenerator<StreamEvent> {
    if (signal.aborted) {
      throw new GatewayError('model.aborted', '请求已中止')
    }
    const url = joinUrl(this.opts.baseUrl, '/api/chat')
    const options: Record<string, number> = {}
    if (req.temperature !== undefined) options.temperature = req.temperature
    if (req.maxTokens !== undefined) options.num_predict = req.maxTokens
    if (this.opts.numCtx !== undefined) options.num_ctx = this.opts.numCtx
    const body = JSON.stringify({
      model: this.opts.modelName,
      messages: req.messages.map(toOllamaMessage),
      stream: true,
      ...(Object.keys(options).length > 0 ? { options } : {}),
      // 工具声明为空时不写这个字段，保持与未接入原生 FC 前的请求体一致
      ...(req.tools && req.tools.length > 0
        ? {
            tools: req.tools.map((tool) => ({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
          }
        : {}),
    })
    const headers: Record<string, string> = { 'content-type': 'application/json' }

    const res = await this.connect(url, headers, body, signal)
    if (!res.ok || !res.body) {
      let detail = ''
      try {
        detail = (await res.json() as { error?: string } | null)?.error ?? `HTTP ${res.status}`
      } catch {
        detail = `HTTP ${res.status}`
      }
      // Ollama 模型未拉取/不存在时通常返回 404
      throw new GatewayError('model.upstream_error', 'Ollama 返回错误', res.status, detail.slice(0, 400))
    }

    const hub = createAbortHub(signal)
    let outputText = ''
    let sawUsage = false
    let toolCallCount = 0
    try {
      hub.armIdle(this.idleTimeoutMs)
      for await (const frame of parseNdjson<OllamaFrame>(res.body, hub.signal)) {
        hub.armIdle(this.idleTimeoutMs)
        if (frame.error) {
          yield { type: 'error', errorKey: 'model.upstream_error' }
          return
        }
        // 推理模型（如 gpt-oss）的思考过程走独立增量字段，与正文分流
        const thought = frame.message?.thinking
        if (thought) {
          yield { type: 'reasoning', text: thought }
        }
        const piece = frame.message?.content
        if (piece) {
          outputText += piece
          yield { type: 'chunk', text: piece }
        }
        // Ollama 的 tool_calls 是完整对象而非分片；arguments 可能是对象，统一序列化
        for (const call of frame.message?.tool_calls ?? []) {
          const name = call.function?.name
          if (typeof name !== 'string' || !name) continue
          toolCallCount += 1
          const rawArgs = call.function?.arguments
          yield {
            type: 'tool-call',
            call: {
              id: `ollama-call-${toolCallCount}`,
              name,
              arguments: typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs ?? {}),
            },
          }
        }
        if (frame.done) {
          if (
            typeof frame.prompt_eval_count === 'number' &&
            typeof frame.eval_count === 'number'
          ) {
            sawUsage = true
            yield {
              type: 'usage',
              tokensIn: frame.prompt_eval_count,
              tokensOut: frame.eval_count,
              estimated: false,
            }
          }
          break
        }
      }
    } catch (err) {
      if (hub.abortedByCaller()) return
      if (hub.isTimedOut()) {
        throw new GatewayError('model.timeout', '模型流式响应超时')
      }
      if (err instanceof GatewayError) throw err
      throw new GatewayError(
        'model.bad_response',
        '流式响应解析失败',
        undefined,
        err instanceof Error ? err.message.slice(0, 200) : undefined,
      )
    } finally {
      hub.clear()
    }

    if (!sawUsage) {
      yield {
        type: 'usage',
        tokensIn: estimateInputTokens(req.messages),
        tokensOut: estimateTokens(outputText),
        estimated: true,
      }
    }
    yield toolCallCount > 0 ? { type: 'done', finishReason: 'tool-calls' } : { type: 'done' }
  }

  private async connect(
    url: string,
    headers: Record<string, string>,
    body: string,
    external: AbortSignal,
  ): Promise<Response> {
    let lastError: GatewayError | null = null
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const hub = createAbortHub(external)
      hub.armConnect(this.connectTimeoutMs)
      try {
        return await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          signal: hub.signal,
        })
      } catch (err) {
        const gw = normalizeFetchError(err, hub.isTimedOut())
        if (external.aborted || !isRetriableErrorKey(gw.errorKey) || attempt === this.maxRetries) {
          throw gw
        }
        lastError = gw
      } finally {
        hub.clear()
      }
    }
    throw lastError ?? new GatewayError('model.network_error', '网络连接失败')
  }
}

/** 工具参数在 Ollama 里必须是对象：解析失败时退回空对象，仍把调用交给宿主 */
function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * 内部 ChatMessage → Ollama messages。
 * assistant 的 tool_calls 用对象参数回填；tool 角色消息用 tool_name 对齐调用。
 */
function toOllamaMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return {
      role: 'assistant',
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        function: { name: call.name, arguments: parseToolArguments(call.arguments) },
      })),
    }
  }
  if (message.role === 'tool') {
    return {
      role: 'tool',
      content: typeof message.content === 'string' ? message.content : '',
      ...(message.toolName ? { tool_name: message.toolName } : {}),
    }
  }
  return { role: message.role, content: message.content }
}
