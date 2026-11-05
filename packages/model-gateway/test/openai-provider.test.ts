import { describe, expect, test, afterEach } from 'bun:test'
import {
  GatewayError,
  OpenAICompatibleProvider,
  parseSseEvents,
} from '../src/index.js'
import type { NormalizedChatRequest } from '@zebby/core'
import type { FetchLike } from '../src/index.js'
import {
  JSON_HEADERS,
  SSE_HEADERS,
  collect,
  startFixture,
  sseFrame,
  waitForAbort,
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
  model: 'gpt-test',
  messages: [{ role: 'user', content: '你好 zebby' }],
}

function openaiChunk(delta: string) {
  return { id: 'c', choices: [{ index: 0, delta: { content: delta } }] }
}
const openaiUsage = {
  choices: [],
  usage: { prompt_tokens: 11, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 3 } },
}

describe('OpenAI 兼容适配：正常路径', () => {
  test('SSE 归一化：chunk → usage(含 cachedIn) → done，鉴权头与请求体正确', async () => {
    const observed: { value: { auth: string; body: any } | null } = { value: null }
    const fx = track(async (req) => {
      observed.value = { auth: req.headers.get('authorization') ?? '', body: await req.json() }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseFrame(openaiChunk('你'))))
          controller.enqueue(new TextEncoder().encode(sseFrame({ choices: [{ delta: { content: '好' } }] })))
          controller.enqueue(new TextEncoder().encode(sseFrame(openaiUsage)))
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
          controller.close()
        },
      })
      return new Response(stream, { headers: SSE_HEADERS })
    })

    const prov = new OpenAICompatibleProvider({
      baseUrl: fx.url + '/v1/',
      modelName: 'gpt-test',
      apiKey: 'sk-secret-1234',
    })
    const events = await collect(prov.streamChat(REQ, new AbortController().signal))

    expect(observed.value?.auth).toBe('Bearer sk-secret-1234')
    expect(observed.value?.body.stream).toBe(true)
    expect(observed.value?.body.stream_options.include_usage).toBe(true)
    expect(observed.value?.body.model).toBe('gpt-test')
    // 未传 tools 时请求体不出现这个字段，保持老行为
    expect(observed.value?.body.tools).toBeUndefined()
    expect(events).toEqual([
      { type: 'chunk', text: '你' },
      { type: 'chunk', text: '好' },
      { type: 'usage', tokensIn: 11, tokensOut: 7, cachedIn: 3, estimated: false },
      { type: 'done' },
    ])
  })

  test('原生工具调用：请求体带 tools，分包 tool_calls 合并成一次完整调用', async () => {
    let bodySeen: any = null
    const fx = track(async (req) => {
      bodySeen = await req.json()
      const body =
        sseFrame({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_abc',
                    function: { name: 'web_search', arguments: '{"q":' },
                  },
                ],
              },
            },
          ],
        }) +
        sseFrame({
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, function: { arguments: '"zebby"}' } }] },
            },
          ],
        }) +
        'data: [DONE]\n\n'
      return new Response(body, { headers: SSE_HEADERS })
    })
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm' })
    const events = await collect(
      prov.streamChat(
        {
          ...REQ,
          tools: [
            {
              name: 'web_search',
              description: '联网搜索',
              parameters: {
                type: 'object',
                properties: { q: { type: 'string' } },
                required: ['q'],
              },
            },
          ],
        },
        new AbortController().signal,
      ),
    )

    expect(bodySeen.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'web_search',
          description: '联网搜索',
          parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        },
      },
    ])
    expect(events.find((e) => e.type === 'tool-call')).toEqual({
      type: 'tool-call',
      call: { id: 'call_abc', name: 'web_search', arguments: '{"q":"zebby"}' },
    })
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'tool-calls' })
  })

  test('reasoning_content / reasoning 思考增量 → reasoning 事件', async () => {
    const fx = track(() => {
      const body =
        sseFrame({ choices: [{ index: 0, delta: { reasoning_content: 'DeepSeek 式' } }] }) +
        sseFrame({ choices: [{ index: 0, delta: { reasoning: '新规范式' } }] }) +
        sseFrame(openaiChunk('正文')) +
        'data: [DONE]\n\n'
      return new Response(body, { headers: SSE_HEADERS })
    })
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm' })
    const events = await collect(prov.streamChat(REQ, new AbortController().signal))
    expect(events.slice(0, 3)).toEqual([
      { type: 'reasoning', text: 'DeepSeek 式' },
      { type: 'reasoning', text: '新规范式' },
      { type: 'chunk', text: '正文' },
    ])
  })

  test('端点不回 usage 时按估算兜底并打 estimated 标记', async () => {
    const fx = track(() => {
      const body = sseFrame(openaiChunk('Zebby')) + sseFrame(openaiChunk('部署')) + 'data: [DONE]\n\n'
      return new Response(body, { headers: SSE_HEADERS })
    })
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm' })
    const events = await collect(prov.streamChat(REQ, new AbortController().signal))
    const usage = events.find((e) => e.type === 'usage')
    expect(usage).toMatchObject({ estimated: true })
    expect(events.at(-1)).toEqual({ type: 'done' })
  })

  test('SSE 帧跨字节分包（含中文多字节）仍完整解析', async () => {
    const payload = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"斑马"}}]}\n\n')
    const fx = track(() => {
      const stream = new ReadableStream({
        start(controller) {
          for (let i = 0; i < payload.length; i++) {
            controller.enqueue(payload.subarray(i, i + 1))
          }
          controller.close()
        },
      })
      return new Response(stream, { headers: SSE_HEADERS })
    })
    const events = await collect(parseSseEvents(await (await fetch(fx.url)).body!))
    expect(JSON.parse(events[0]!).choices[0].delta.content).toBe('斑马')
  })
})

describe('OpenAI 兼容适配：真中止', () => {
  test('abort 后客户端迭代结束，服务端观察到连接中止', async () => {
    let serverReq: Request | null = null
    const fx = track((req) => {
      serverReq = req
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseFrame(openaiChunk('第一段'))))
        },
        pull() {
          // 第二帧永不到达，直到连接被中止
          return new Promise<void>(() => {})
        },
      })
      return new Response(stream, { headers: SSE_HEADERS })
    })

    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm' })
    const ac = new AbortController()
    const gen = prov.streamChat(REQ, ac.signal)
    const first = await gen.next()
    expect(first.value).toEqual({ type: 'chunk', text: '第一段' })

    ac.abort()
    const next = await gen.next()
    expect(next.done).toBe(true)
    await waitForAbort(serverReq!)
  })
})

describe('OpenAI 兼容适配：错误归一化', () => {
  test.each([
    [401, 'model.auth_failed'],
    [403, 'model.auth_failed'],
    [429, 'model.rate_limited'],
    [404, 'model.config_invalid'],
    [400, 'model.config_invalid'],
    [500, 'model.upstream_error'],
    [503, 'model.upstream_error'],
  ])('HTTP %s → %s', async (status, errorKey) => {
    const fx = track(
      () => new Response(JSON.stringify({ error: { message: 'boom' } }), { status, headers: JSON_HEADERS }),
    )
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm', apiKey: 'sk-secret-1234' })
    const err = await collect(prov.streamChat(REQ, new AbortController().signal)).then(
      () => null,
      (e) => e,
    )
    expect(err).toBeInstanceOf(GatewayError)
    expect(err.errorKey).toBe(errorKey)
    // 密钥不得出现在错误序列化结果中
    expect(JSON.stringify(err)).not.toContain('sk-secret-1234')
  })

  test('连接超时 → model.timeout', async () => {
    const fx = track(() => new Promise<Response>(() => {}))
    const prov = new OpenAICompatibleProvider({
      baseUrl: fx.url,
      modelName: 'm',
      connectTimeoutMs: 80,
      maxRetries: 0,
    })
    const err = await collect(prov.streamChat(REQ, new AbortController().signal)).then(
      () => null,
      (e) => e,
    )
    expect(err.errorKey).toBe('model.timeout')
  })

  test('流内空闲超时 → model.timeout', async () => {
    const fx = track(() => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseFrame(openaiChunk('x'))))
        },
        pull() {
          return new Promise<void>(() => {})
        },
      })
      return new Response(stream, { headers: SSE_HEADERS })
    })
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm', idleTimeoutMs: 80 })
    const gen = prov.streamChat(REQ, new AbortController().signal)
    expect((await gen.next()).value).toEqual({ type: 'chunk', text: 'x' })
    const err = await gen.next().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(GatewayError)
    expect(err.errorKey).toBe('model.timeout')
  })

  test('坏 JSON 帧 → model.bad_response', async () => {
    const fx = track(() => new Response('data: {not json\n\n', { headers: SSE_HEADERS }))
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm' })
    const err = await collect(prov.streamChat(REQ, new AbortController().signal)).then(
      () => null,
      (e) => e,
    )
    expect(err.errorKey).toBe('model.bad_response')
  })

  test('连接建立阶段网络失败重试一次后成功', async () => {
    let calls = 0
    const fetchImpl: FetchLike = async () => {
      calls++
      if (calls === 1) throw new TypeError('fetch failed: connection refused')
      const body = sseFrame(openaiChunk('ok')) + 'data: [DONE]\n\n'
      return new Response(body, { headers: SSE_HEADERS })
    }

    const prov = new OpenAICompatibleProvider({
      baseUrl: 'http://127.0.0.1:1/v1',
      modelName: 'm',
      fetchImpl,
    })
    const events = await collect(prov.streamChat(REQ, new AbortController().signal))
    expect(calls).toBe(2)
    expect(events[0]).toEqual({ type: 'chunk', text: 'ok' })
  })

  test('外部信号在发请求前已 abort → model.aborted，不产生请求', async () => {
    let called = false
    const fetchImpl: FetchLike = async () => {
      called = true
      return new Response('', { status: 200 })
    }
    const prov = new OpenAICompatibleProvider({ baseUrl: 'http://x', modelName: 'm', fetchImpl })
    const ac = new AbortController()
    ac.abort()
    const err = await collect(prov.streamChat(REQ, ac.signal)).then(() => null, (e) => e)
    expect(err.errorKey).toBe('model.aborted')
    expect(called).toBe(false)
  })

  test('原生回填：assistant(tool_calls) 与 role:tool 按 callId 对齐', async () => {
    let bodySeen: any = null
    const fx = track(async (req) => {
      bodySeen = await req.json()
      return new Response(sseFrame(openaiChunk('好')) + 'data: [DONE]\n\n', {
        headers: SSE_HEADERS,
      })
    })
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'm' })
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
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'web_search', arguments: '{"q":"zebby"}' },
        },
      ],
    })
    expect(bodySeen.messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '结果正文',
    })
  })

  test('思考模式续答：声明 tools 时回填 reasoning_content，缺失按空串补', async () => {
    let bodySeen: any = null
    const fx = track(async (req) => {
      bodySeen = await req.json()
      return new Response(sseFrame(openaiChunk('好')) + 'data: [DONE]\n\n', {
        headers: SSE_HEADERS,
      })
    })
    const prov = new OpenAICompatibleProvider({ baseUrl: fx.url, modelName: 'deepseek-flash' })
    await collect(
      prov.streamChat(
        {
          ...REQ,
          messages: [
            { role: 'user', content: '查一下' },
            {
              role: 'assistant',
              content: '我查一下。',
              reasoningContent: '需要联网搜索。',
              toolCalls: [{ id: 'call_1', name: 'web_search', arguments: '{"q":"zebby"}' }],
            },
            { role: 'tool', content: '结果正文', toolCallId: 'call_1', toolName: 'web_search' },
            // 分身连续发多条正文时历史里会出现连续的 assistant：只要前一条缺字段整轮就 400，
            // 所以声明 tools 时每一条都要补（没有思考可回传时补空串）
            { role: 'assistant', content: '上一轮发言' },
            { role: 'assistant', content: '这一轮发言' },
          ],
          tools: [{ name: 'web_search', description: '搜索', parameters: { type: 'object' } }],
        },
        new AbortController().signal,
      ),
    )
    expect(bodySeen.messages[1].reasoning_content).toBe('需要联网搜索。')
    expect(bodySeen.messages[3].reasoning_content).toBe('')
    expect(bodySeen.messages[4].reasoning_content).toBe('')
  })
})
