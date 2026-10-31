import { describe, expect, test, afterEach } from 'bun:test'
import { GatewayError, OllamaProvider } from '../src/index.js'
import type { NormalizedChatRequest } from '@zebby/core'
import {
  JSON_HEADERS,
  collect,
  startFixture,
  type FixtureServer,
} from './fixtures.js'

let servers: FixtureServer[] = []
afterEach(() => {
  for (const s of servers) s.stop()
  servers = []
})

function track(handler: (req: Request) => Response | Promise<Response>): FixtureServer {
  const s = startFixture(handler)
  servers.push(s)
  return s
}

const REQ: NormalizedChatRequest = {
  model: 'q2',
  messages: [{ role: 'user', content: '继续' }],
  temperature: 0.5,
  maxTokens: 1,
}

function ndjson(line: unknown): string {
  return JSON.stringify(line) + '\n'
}

describe('Ollama 适配', () => {
  test('NDJSON 归一化：content 分片 → 末帧 eval_count 折算 usage → done', async () => {
    let bodySeen: any = null
    const fx = track(async (req) => {
      bodySeen = await req.json()
      const text =
        ndjson({ message: { role: 'assistant', content: '斑' } }) +
        ndjson({ message: { role: 'assistant', content: '马' } }) +
        ndjson({
          done: true,
          prompt_eval_count: 9,
          eval_count: 2,
          done_reason: 'stop',
        })
      return new Response(text, { headers: JSON_HEADERS })
    })

    const prov = new OllamaProvider({ baseUrl: fx.url, modelName: 'q2' })
    const events = await collect(prov.streamChat(REQ, new AbortController().signal))
    expect(bodySeen.stream).toBe(true)
    expect(bodySeen.options).toEqual({ temperature: 0.5, num_predict: 1 })
    // 未传 tools 时请求体不出现这个字段，保持老行为
    expect(bodySeen.tools).toBeUndefined()
    expect(events).toEqual([
      { type: 'chunk', text: '斑' },
      { type: 'chunk', text: '马' },
      { type: 'usage', tokensIn: 9, tokensOut: 2, estimated: false },
      { type: 'done' },
    ])
  })

  test('配置 numCtx → 请求体携带 options.num_ctx', async () => {
    let bodySeen: any = null
    const fx = track(async (req) => {
      bodySeen = await req.json()
      return new Response(
        ndjson({ message: { role: 'assistant', content: '好' } }) +
          ndjson({ done: true, prompt_eval_count: 3, eval_count: 1 }),
        { headers: JSON_HEADERS },
      )
    })
    const prov = new OllamaProvider({ baseUrl: fx.url, modelName: 'q2', numCtx: 16384 })
    await collect(prov.streamChat(REQ, new AbortController().signal))
    expect(bodySeen.options).toEqual({ temperature: 0.5, num_predict: 1, num_ctx: 16384 })
  })

  test('thinking 分片 → reasoning 事件，与正文 chunk 分流', async () => {
    const fx = track(
      () =>
        new Response(
          ndjson({ message: { role: 'assistant', content: '', thinking: '先' } }) +
          ndjson({ message: { role: 'assistant', content: '', thinking: '想' } }) +
          ndjson({ message: { role: 'assistant', content: '答' } }) +
          ndjson({ done: true, prompt_eval_count: 5, eval_count: 3 }),
          { headers: JSON_HEADERS },
        ),
    )

    const prov = new OllamaProvider({ baseUrl: fx.url, modelName: 'q2' })
    const events = await collect(prov.streamChat(REQ, new AbortController().signal))
    expect(events).toEqual([
      { type: 'reasoning', text: '先' },
      { type: 'reasoning', text: '想' },
      { type: 'chunk', text: '答' },
      { type: 'usage', tokensIn: 5, tokensOut: 3, estimated: false },
      { type: 'done' },
    ])
  })

  test('原生工具调用：请求体带 tools，对象参数序列化为 JSON 字符串', async () => {
    let bodySeen: any = null
    const fx = track(async (req) => {
      bodySeen = await req.json()
      return new Response(
        ndjson({
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ function: { name: 'web_search', arguments: { q: 'zebby' } } }],
          },
        }) + ndjson({ done: true, prompt_eval_count: 5, eval_count: 2 }),
        { headers: JSON_HEADERS },
      )
    })
    const prov = new OllamaProvider({ baseUrl: fx.url, modelName: 'q2' })
    const events = await collect(
      prov.streamChat(
        {
          ...REQ,
          tools: [
            {
              name: 'web_search',
              description: '联网搜索',
              parameters: { type: 'object', properties: { q: { type: 'string' } } },
            },
          ],
        },
        new AbortController().signal,
      ),
    )

    expect(bodySeen.tools[0].function.name).toBe('web_search')
    expect(events[0]).toEqual({
      type: 'tool-call',
      call: { id: 'ollama-call-1', name: 'web_search', arguments: '{"q":"zebby"}' },
    })
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'tool-calls' })
  })

  test('末帧缺计数 → 估算 usage', async () => {
    const fx = track(
      () =>
        new Response(
          ndjson({ message: { content: 'ok' } }) + ndjson({ done: true }),
          { headers: JSON_HEADERS },
        ),
    )
    const prov = new OllamaProvider({ baseUrl: fx.url, modelName: 'q2' })
    const events = await collect(prov.streamChat(REQ, new AbortController().signal))
    expect(events.find((e) => e.type === 'usage')).toMatchObject({ estimated: true })
  })

  test('上游错误（模型不存在）→ GatewayError', async () => {
    const fx = track(
      () => new Response(JSON.stringify({ error: 'model not found, pull it first' }), {
        status: 404,
        headers: JSON_HEADERS,
      }),
    )
    const prov = new OllamaProvider({ baseUrl: fx.url, modelName: 'nope' })
    const err = await collect(prov.streamChat(REQ, new AbortController().signal)).then(
      () => null,
      (e) => e,
    )
    expect(err).toBeInstanceOf(GatewayError)
    expect(err.errorKey).toBe('model.upstream_error')
    expect(JSON.stringify(err)).toContain('model not found')
  })

  test('原生回填：assistant 的 tool_calls 用对象参数，tool 消息带 tool_name', async () => {
    let bodySeen: any = null
    const fx = track(async (req) => {
      bodySeen = await req.json()
      return new Response(
        ndjson({ message: { role: 'assistant', content: '好' } }) +
          ndjson({ done: true, prompt_eval_count: 3, eval_count: 1 }),
        { headers: JSON_HEADERS },
      )
    })
    const prov = new OllamaProvider({ baseUrl: fx.url, modelName: 'q2' })
    await collect(
      prov.streamChat(
        {
          ...REQ,
          messages: [
            { role: 'user', content: '查一下' },
            {
              role: 'assistant',
              content: '我查一下。',
              toolCalls: [{ id: 'call_1', name: 'web_search', arguments: '{"q":"zebby"}' }],
            },
            { role: 'tool', content: '结果正文', toolCallId: 'call_1', toolName: 'web_search' },
          ],
        },
        new AbortController().signal,
      ),
    )
    expect(bodySeen.messages[1]).toEqual({
      role: 'assistant',
      content: '我查一下。',
      tool_calls: [{ function: { name: 'web_search', arguments: { q: 'zebby' } } }],
    })
    expect(bodySeen.messages[2]).toEqual({
      role: 'tool',
      content: '结果正文',
      tool_name: 'web_search',
    })
  })
})
