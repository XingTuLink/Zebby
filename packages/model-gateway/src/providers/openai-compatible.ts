import type {
  ChatMessage,
  ModelProvider,
  NormalizedChatRequest,
  StreamEvent,
} from '@zebby/core'
import {
  GatewayError,
  isRetriableErrorKey,
  mapHttpStatus,
  normalizeFetchError,
  readErrorDetail,
} from '../errors.js'
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  createAbortHub,
  joinUrl,
} from '../http.js'
import { parseSseEvents } from '../streaming.js'
import { estimateInputTokens, estimateTokens } from '../tokens.js'
import type { FetchLike } from '../types.js'

export interface OpenAICompatOptions {
  baseUrl: string
  modelName: string
  apiKey?: string | null
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  /** 连接建立阶段最大重试次数，默认 1 */
  maxRetries?: number
  /** 测试用：替换全局 fetch */
  fetchImpl?: FetchLike
}

interface OpenAIUsage {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
}

/** 流式工具调用分片：index 用于把同一调用的参数增量合并起来 */
interface OpenAIStreamToolCall {
  index?: number
  id?: string
  function?: { name?: string; arguments?: string }
}

/**
 * OpenAI Chat Completions 兼容适配器（/chat/completions，SSE 流式）。
 * 密钥只出现在出站请求头，不进日志、不进错误对象。
 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly id = 'openai-compatible'
  private readonly fetchImpl: FetchLike
  private readonly connectTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly maxRetries: number

  constructor(private readonly opts: OpenAICompatOptions) {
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
    const url = joinUrl(this.opts.baseUrl, '/chat/completions')
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
    }
    if (this.opts.apiKey) {
      headers.authorization = `Bearer ${this.opts.apiKey}`
    }
    const toolsDeclared = (req.tools?.length ?? 0) > 0
    const body = JSON.stringify({
      model: this.opts.modelName,
      messages: req.messages.map((message) => toOpenAIMessage(message, toolsDeclared)),
      temperature: req.temperature,
      max_tokens: req.maxTokens,
      stream: true,
      // 主流兼容端点（OpenAI/DeepSeek/通义等）支持；不支持的端点会忽略未知字段
      stream_options: { include_usage: true },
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

    // 连接建立阶段允许对连接级失败重试；一旦收到响应头即不再重试
    const res = await this.connect(url, headers, body, signal)
    if (!res.ok || !res.body) {
      const detail = res.ok ? '' : await readErrorDetail(res)
      throw new GatewayError(
        mapHttpStatus(res.status),
        `上游返回 HTTP ${res.status}`,
        res.status,
        detail || undefined,
      )
    }

    const hub = createAbortHub(signal)
    let outputText = ''
    let sawUsage = false
    const pendingToolCalls = new Map<number, { id: string; name: string; args: string }>()
    try {
      hub.armIdle(this.idleTimeoutMs)
      for await (const payload of parseSseEvents(res.body, hub.signal)) {
        hub.armIdle(this.idleTimeoutMs)
        if (payload === '[DONE]') break
        const evt = parseJsonFrame(payload)
        // 部分兼容端点头 200 后再以错误帧报错
        if (evt.error) {
          yield { type: 'error', errorKey: mapVendorCode(String(evt.error.code ?? '')) }
          return
        }
        const deltaObj:
          | {
              content?: string
              reasoning?: string
              reasoning_content?: string
              tool_calls?: OpenAIStreamToolCall[]
            }
          | undefined = evt.choices?.[0]?.delta
        // 推理模型思考增量：DeepSeek 系用 reasoning_content，新规范用 reasoning
        const thought = deltaObj?.reasoning_content ?? deltaObj?.reasoning
        if (thought) {
          yield { type: 'reasoning', text: thought }
        }
        const delta = deltaObj?.content
        if (delta) {
          outputText += delta
          yield { type: 'chunk', text: delta }
        }
        // 原生工具调用：同名调用的 id 与参数会拆成多帧，按 index 累加后再收口
        for (const item of deltaObj?.tool_calls ?? []) {
          const index = typeof item.index === 'number' ? item.index : 0
          const entry = pendingToolCalls.get(index) ?? { id: '', name: '', args: '' }
          if (item.id) entry.id = item.id
          if (typeof item.function?.name === 'string') entry.name = item.function.name
          if (typeof item.function?.arguments === 'string') entry.args += item.function.arguments
          pendingToolCalls.set(index, entry)
        }
        const usage = evt.usage as OpenAIUsage | undefined
        if (usage && typeof usage.prompt_tokens === 'number') {
          sawUsage = true
          yield {
            type: 'usage',
            tokensIn: usage.prompt_tokens,
            tokensOut: usage.completion_tokens ?? estimateTokens(outputText),
            cachedIn: usage.prompt_tokens_details?.cached_tokens,
            estimated: false,
          }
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

    // 工具调用在整轮结束后一次性下发；只给了 name 的半成品不认为是有效调用
    let sawToolCalls = false
    for (const [index, call] of pendingToolCalls) {
      if (!call.name) continue
      sawToolCalls = true
      yield {
        type: 'tool-call',
        call: { id: call.id || `call_${index}`, name: call.name, arguments: call.args },
      }
    }

    // 端点未回 usage（include_usage 不被支持）时本地估算兜底
    if (!sawUsage) {
      yield {
        type: 'usage',
        tokensIn: estimateInputTokens(req.messages),
        tokensOut: estimateTokens(outputText),
        estimated: true,
      }
    }
    yield sawToolCalls ? { type: 'done', finishReason: 'tool-calls' } : { type: 'done' }
  }

  /** 连接建立：仅对连接级失败（网络/超时）重试，共 maxRetries+1 次机会 */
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

/**
 * 内部 ChatMessage → OpenAI messages。
 * assistant 的工具调用必须用 tool_calls 字段带回，结果用 role:'tool' + tool_call_id 对齐，
 * 否则端点会判定"tool 消息缺少前置调用"而直接 400。
 *
 * reasoning_content：思考模式端点在声明 tools 时要求把上一轮的思考回传，
 * 缺失会被 400 拒收（DeepSeek thinking："The reasoning_content in the thinking mode
 * must be passed back to the API."）。校验范围是「所有 assistant 消息」而不只是最后一条：
 * 分身连续发多条正文时历史里会出现连续的 assistant，只要前一条缺字段整轮就被拒收。
 * 因此声明 tools 时统一补字段，没有真实思考可回传就补空串（端点接受空串），
 * 其余端点会忽略这个扩展字段。
 */
function toOpenAIMessage(
  message: ChatMessage,
  toolsDeclared: boolean,
): Record<string, unknown> {
  if (message.role === 'assistant') {
    const out: Record<string, unknown> = { role: 'assistant', content: message.content }
    if (message.toolCalls?.length) {
      out.tool_calls = message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      }))
    }
    if (message.reasoningContent !== undefined || toolsDeclared) {
      out.reasoning_content = message.reasoningContent ?? ''
    }
    return out
  }
  if (message.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: message.toolCallId ?? '',
      content: typeof message.content === 'string' ? message.content : '',
    }
  }
  return { role: message.role, content: message.content }
}

function parseJsonFrame(payload: string): any {
  try {
    return JSON.parse(payload)
  } catch {
    throw new GatewayError('model.bad_response', 'SSE 数据帧不是合法 JSON')
  }
}

/** 上游 error.code 常见前缀到本地 errorKey 的粗映射，未知码归 upstream_error */
function mapVendorCode(code: string): string {
  if (/auth|key|permission|unauthor/i.test(code)) return 'model.auth_failed'
  if (/rate|quota|capacity|overload/i.test(code)) return 'model.rate_limited'
  if (/timeout|deadline/i.test(code)) return 'model.timeout'
  if (/model|deployment|not.?found|invalid/i.test(code)) return 'model.config_invalid'
  return 'model.upstream_error'
}
