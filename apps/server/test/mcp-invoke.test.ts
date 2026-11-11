import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ToolCallRecord } from '@zebby/shared'
import { createCipher, type FetchLike } from '@zebby/model-gateway'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@zebby/db'
import { createApp } from '../src/app.js'
import { ensureDefaults, DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { RoomHub } from '../src/ws/room-channel.js'
import { InvokeService } from '../src/speech/invoke.js'
import type {
  PreparedToolCall,
  ToolExecutor,
  ToolInitStatus,
  ToolRunOutcome,
} from '../src/mcp/tool-runner.js'
import type { ToolRequest } from '../src/mcp/tool-block.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

/* ------------------------------- 模型端 mock ------------------------------ */

/** 按全局调用次序返回正文：第 N 次调用取 replies[N] */
function sequencedFetch(replies: string[], captured: string[]): FetchLike {
  let calls = 0
  return (_input, init) => {
    captured.push(String(init?.body ?? ''))
    const content = replies[Math.min(calls, replies.length - 1)] ?? '默认回复'
    calls += 1
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
          ),
        )
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 4 } })}\n\n`,
          ),
        )
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
  }
}

/* ------------------------------- 工具执行替身 ----------------------------- */

interface FakeOptions {
  /** 注入下一轮的结果区块 */
  injection?: string | null
  /** execute 挂起直到收到中止信号 */
  hangUntilAbort?: boolean
}

class FakeToolExecutor implements ToolExecutor {
  executeCalls = 0
  constructor(private readonly opts: FakeOptions = {}) {}

  prepare(
    _persona: unknown,
    requests: ToolRequest[],
    status: ToolInitStatus = 'running',
  ): PreparedToolCall[] {
    return requests.map((request) => ({
      record: {
        callId: randomUUID(),
        serverId: 'server-1',
        serverName: request.server,
        toolName: request.tool,
        arguments: request.arguments,
        status,
      },
      rawArguments: request.arguments,
    }))
  }

  async execute(
    prepared: PreparedToolCall[],
    signal: AbortSignal,
    onUpdate?: (records: ToolCallRecord[]) => void,
  ): Promise<ToolRunOutcome> {
    this.executeCalls += 1
    if (this.opts.hangUntilAbort) {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
      const records: ToolCallRecord[] = prepared.map((item) => ({
        ...item.record,
        status: 'aborted',
        errorKey: 'mcp.callAborted',
      }))
      onUpdate?.(records.map((record) => ({ ...record })))
      return { records, injection: null }
    }
    const records: ToolCallRecord[] = prepared.map((item) => ({
      ...item.record,
      status: 'ok',
      resultText: 'Zebby 是一个多模型讨论室',
      resultSummary: 'Zebby 是一个多模型讨论室',
      durationMs: 5,
    }))
    onUpdate?.(records.map((record) => ({ ...record })))
    return {
      records,
      injection:
        this.opts.injection ??
        '【外部工具结果】\n\n## 1. 搜索服务器 / search\nZebby 是一个多模型讨论室',
    }
  }
}

/* -------------------------------- 夹具 -------------------------------- */

interface Harness {
  app: ReturnType<typeof createApp>
  hub: RoomHub
  repos: Repositories
  roomId: string
  personaId: string
  captured: string[]
  executor: FakeToolExecutor
}

let opened: OpenedDatabase | null = null
let dbPath = ''
let live: { stop: (c?: boolean) => void } | null = null

const TOOL_BLOCK =
  '\n```zebby-tool\n' +
  JSON.stringify({
    server: '搜索服务器',
    tool: 'search',
    arguments: { query: 'Zebby 是什么' },
  }) +
  '\n```'

async function setup(
  replies: string[],
  options: FakeOptions = {},
  mode: 'meeting' | 'free' = 'meeting',
  /** 原生 function calling 用例注入自定义模型端 */
  fetchImpl?: FetchLike,
): Promise<Harness> {
  dbPath = join(tmpdir(), `zebby-mcp-invoke-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const captured: string[] = []
  const executor = new FakeToolExecutor(options)
  const invoker = new InvokeService(
    repos,
    cipher,
    hub,
    fetchImpl ?? sequencedFetch(replies, captured),
    undefined,
    executor,
  )
  const app = createApp({ repos, cipher, avatarsDir: tmpdir(), manager: hub.manager, invoker })
  ensureDefaults(repos)
  const token = seedAccountSession(repos)
  live = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url)
      if (url.pathname.startsWith('/ws/room/')) {
        const id = decodeURIComponent(url.pathname.slice('/ws/room/'.length).split('/')[0] ?? '')
        const up = hub.handleUpgrade(req, srv, id)
        return up === undefined ? undefined : up
      }
      return app.fetch(req)
    },
    websocket: hub.handler,
  })
  const authed = asAuthedApp(app, token)

  const cfgRes = await authed.request('/api/model-configs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: `cfg-${randomUUID().slice(0, 6)}`,
      protocol: 'openai_compatible',
      baseUrl: 'http://mock.local/v1',
      modelName: 'mock',
    }),
  })
  if (!cfgRes.ok) throw new Error(`create config ${cfgRes.status} ${await cfgRes.text()}`)
  const cfg = (await cfgRes.json()) as any
  const pRes = await authed.request('/api/personas', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelConfigId: cfg.id, name: '调研分身' }),
  })
  if (!pRes.ok) throw new Error(`create persona ${pRes.status} ${await pRes.text()}`)
  const persona = (await pRes.json()) as any
  // 议事房：无职能席位时不自动接龙，只有被 @ 的分身响应
  const roomRes = await authed.request('/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: '工具房', mode, personaIds: [persona.id] }),
  })
  if (!roomRes.ok) throw new Error(`create room ${roomRes.status} ${await roomRes.text()}`)
  const room = ((await roomRes.json()) as any).room

  return {
    app: authed,
    hub,
    repos,
    roomId: room.id,
    personaId: persona.id,
    captured,
    executor,
  }
}

async function postHuman(app: ReturnType<typeof createApp>, roomId: string, personaId: string) {
  const res = await app.request(`/api/rooms/${roomId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '帮我查一下 Zebby 是什么？', mentionPersonaIds: [personaId] }),
  })
  expect(res.status).toBe(201)
}

interface TimelineMessage {
  id: string
  senderKind: string
  type: string
  status: string
  payload: any
}

async function listMessages(
  app: ReturnType<typeof createApp>,
  roomId: string,
): Promise<TimelineMessage[]> {
  const res = await app.request(`/api/rooms/${roomId}/messages?limit=100`)
  return ((await res.json()) as any).messages
}

async function waitFor<T>(
  fn: () => T | null | undefined | Promise<T | null | undefined>,
  timeoutMs = 4000,
): Promise<T> {
  const start = Date.now()
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 25))
  }
}

afterEach(() => {
  live?.stop(true)
  live = null
  if (dbPath) {
    try {
      rmSync(dbPath, { force: true })
    } catch {
      // Windows 偶发占用：临时文件可留
    }
  }
  opened = null
})

/* -------------------------------- 用例 -------------------------------- */

describe('工具调用多轮链路', () => {
  test('正文先 done，再执行工具并续答，工具记录不进入下一轮上下文', async () => {
    const h = await setup(['让我查一下。' + TOOL_BLOCK, '查到了，Zebby 是一个多模型讨论室。'])
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      const personaMessages = messages.filter((m) => m.type !== 'tool' && m.senderKind === 'persona')
      return personaMessages.length >= 2 &&
        messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })

    const types = timeline.map((m) => m.type)
    expect(types).toEqual(['text', 'text', 'tool', 'text'])
    expect(timeline[1]!.payload.text).toBe('让我查一下。')
    expect(timeline[3]!.payload.text).toContain('Zebby 是一个多模型讨论室')

    // 同一任务的多条消息共享任务锚点，片段序号按创建顺序递增
    const taskRows = timeline.filter((m) => m.type === 'tool' || m.senderKind === 'persona')
    expect(new Set(taskRows.map((m) => m.payload.invokeId)).size).toBe(1)
    expect(taskRows.map((m) => m.payload.seq)).toEqual([0, 1, 2])

    const tool = timeline[2]!
    expect(tool.senderKind).toBe('system')
    expect(tool.payload.round).toBe(1)
    expect(tool.payload.parentMessageId).toBe(timeline[1]!.id)
    expect(tool.payload.calls).toHaveLength(1)
    expect(tool.payload.calls[0].status).toBe('ok')
    expect(tool.payload.calls[0].toolName).toBe('search')

    expect(h.captured).toHaveLength(2)
    // 续答轮能看到第一轮正文与工具结果，但看不到工具记录消息本身
    expect(h.captured[1]).toContain('让我查一下。')
    expect(h.captured[1]).toContain('外部工具结果')
    expect(h.captured[1]).not.toContain(tool.id)
    // 第一轮请求里没有工具结果区块
    expect(h.captured[0]).not.toContain('外部工具结果')
  }, 10000)

  test('工具块写在正文中间：请求作废，但正文末尾给出可见说明', async () => {
    const h = await setup(['我先查一下。' + TOOL_BLOCK + '就这些。'])
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      const personaDone = messages.filter(
        (m) => m.senderKind === 'persona' && m.status === 'done',
      )
      return personaDone.length >= 1 ? messages : null
    })
    const persona = timeline.find((m) => m.senderKind === 'persona')!
    expect(persona.payload.text).toContain('我先查一下。')
    // 块被剥离后请求数为 0，必须留下可见说明，而不是"说了要做然后没下文"
    expect(persona.payload.text).toContain('没有被受理')
    expect(h.captured).toHaveLength(1)
  })

  test('房间关闭外部工具：模型回显动作块也不触达工具', async () => {
    const h = await setup(['让我查一下。' + TOOL_BLOCK, '不应出现的续答'])
    h.repos.rooms.patch(h.roomId, { settingsJson: JSON.stringify({ toolsEnabled: false }) })
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      return messages.some((m) => m.senderKind === 'persona' && m.status === 'done')
        ? messages
        : null
    })
    expect(timeline.some((m) => m.type === 'tool')).toBe(false)
    expect(h.captured).toHaveLength(1)
    const persona = timeline.find((m) => m.senderKind === 'persona')!
    expect(persona.payload.text).toBe('让我查一下。')
  }, 10000)

  test('工具执行中被中止：不产生续答轮，记录收口为 aborted', async () => {
    const h = await setup(['让我查一下。' + TOOL_BLOCK], { hangUntilAbort: true })
    await postHuman(h.app, h.roomId, h.personaId)

    await waitFor(async () => {
      const messages = await listMessages(h.app, h.roomId)
      return messages.some((m) => m.type === 'tool')
    })
    h.hub.manager.get(h.roomId)?.abortAll()

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      return messages.some((m) => m.type === 'tool' && m.status === 'done') ? messages : null
    })
    expect(h.captured).toHaveLength(1)
    expect(timeline.filter((m) => m.senderKind === 'persona')).toHaveLength(1)
    const tool = timeline.find((m) => m.type === 'tool')!
    expect(tool.payload.calls[0].status).toBe('aborted')
  }, 10000)

  test('首轮正文全是工具块：仍然执行工具并由结果续答', async () => {
    const h = await setup([TOOL_BLOCK, '查到了，Zebby 是一个多模型讨论室。'], {}, 'free')
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      const done = messages.filter((m) => m.status === 'done')
      return done.some((m) => m.type === 'tool') &&
        done.some((m) => m.type === 'text' && m.senderKind === 'persona') &&
        messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })

    expect(h.executor.executeCalls).toBe(1)
    const tool = timeline.find((m) => m.type === 'tool')!
    expect(tool.payload.calls[0].status).toBe('ok')
    const answer = timeline.find((m) => m.type === 'text' && m.senderKind === 'persona')!
    expect(answer.payload.text).toContain('Zebby 是一个多模型讨论室')
    // 首轮正文被静默隐藏后，工具轮与续答仍共享同一任务锚点，供前端聚合成一张卡
    expect(tool.payload.invokeId).toBe(answer.payload.invokeId)
    expect(tool.payload.seq).toBeLessThan(answer.payload.seq)
    expect(h.captured).toHaveLength(2)
    expect(h.captured[1]).toContain('外部工具结果')
  }, 10000)

  test('房间设置覆盖工具额度：每轮调用数按房间上限截断', async () => {
    const twoCalls =
      '\n```zebby-tool\n' +
      JSON.stringify({ server: '搜索服务器', tool: 'search', arguments: { query: 'a' } }) +
      '\n```\n```zebby-tool\n' +
      JSON.stringify({ server: '搜索服务器', tool: 'search', arguments: { query: 'b' } }) +
      '\n```'
    const h = await setup(['让我查一下。' + twoCalls, '结论：Zebby 是一个多模型讨论室。'], {}, 'free')
    const patch = await h.app.request(`/api/rooms/${h.roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { toolCallsPerRound: 1 } }),
    })
    expect(patch.status).toBe(200)
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      return messages.some((m) => m.type === 'tool' && m.status === 'done') &&
        messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })
    const tool = timeline.find((m) => m.type === 'tool')!
    expect(tool.payload.calls).toHaveLength(1)
    expect(h.executor.executeCalls).toBe(1)
    const answer = timeline
      .filter((m) => m.type === 'text' && m.senderKind === 'persona')
      .pop()!
    expect(answer.payload.text).toContain('Zebby 是一个多模型讨论室')
  }, 10000)

  test('续答轮只回工具块：常规轮数用完后先决策，宽限一轮再强制收口', async () => {
    const secondBlock =
      '\n```zebby-tool\n' +
      JSON.stringify({ server: '搜索服务器', tool: 'search', arguments: { query: 'Zebby 官网' } }) +
      '\n```'
    const thirdBlock =
      '\n```zebby-tool\n' +
      JSON.stringify({ server: '搜索服务器', tool: 'search', arguments: { query: '星图邻 公众号' } }) +
      '\n```'
    const h = await setup(
      [
        '让我查一下。' + TOOL_BLOCK,
        secondBlock,
        '还差一次关键检索。' + thirdBlock,
        '我建议直接看官网。',
      ],
      {},
      'free',
    )
    // 额度行为按房间设置固定为 2 轮常规 + 1 轮宽限，不受默认值调整影响
    const patch = await h.app.request(`/api/rooms/${h.roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { toolMaxRounds: 2 } }),
    })
    expect(patch.status).toBe(200)
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      const tools = messages.filter((m) => m.type === 'tool' && m.status === 'done')
      return tools.length >= 3 && messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })

    expect(h.executor.executeCalls).toBe(3)
    const root = timeline.find((m) => m.type === 'text' && m.senderKind === 'persona')!
    expect(root.payload.text).toBe('让我查一下。')
    const tools = timeline.filter((m) => m.type === 'tool')
    expect(tools.map((m) => m.payload.round)).toEqual([1, 2, 3])
    // 纯工具轮挂在上一条可见正文下；带正文的宽限轮挂在它自己的可见消息下
    expect(tools[1]!.payload.parentMessageId).toBe(root.id)
    const decision = timeline.find(
      (m) => m.type === 'text' && m.payload.text === '还差一次关键检索。',
    )!
    expect(tools[2]!.payload.parentMessageId).toBe(decision.id)
    const answer = timeline
      .filter((m) => m.type === 'text' && m.senderKind === 'persona' && m.id !== root.id)
      .pop()!
    expect(answer.payload.text).toBe('我建议直接看官网。')
    expect(h.captured).toHaveLength(4)
    // 常规轮数用完的那一轮：工具仍在，但要求模型明确判断继续还是收口
    expect(h.captured[2]).toContain('外部工具结果')
    expect(h.captured[2]).toContain('工具额度到达常规上限')
    expect(h.captured[2]).toContain('【可用工具】')
    expect(h.captured[2]).not.toContain('工具调用已结束')
    // 宽限轮之后：撤掉工具并要求收口
    expect(h.captured[3]).toContain('外部工具结果')
    expect(h.captured[3]).toContain('工具调用已结束')
    expect(h.captured[3]).not.toContain('【可用工具】')
    expect(h.captured[3]).toContain('工具调用次数已经用完')
    expect(h.captured[3]).toContain('DSML')
  }, 10000)

  test('计划工具轮跨步骤共享：额度用完不再执行后续步骤，按已完成部分收口', async () => {
    const planJson = JSON.stringify({
      steps: [
        { title: '查产品定位', instruction: '查清 Zebby 的产品定位' },
        { title: '整理差异', instruction: '对照同类工具整理差异' },
        { title: '给出建议', instruction: '给出落地建议' },
      ],
    })
    const h = await setup(
      [
        planJson,
        '第一步开始查。' + TOOL_BLOCK,
        '第一步结论：Zebby 是一个多模型讨论室。',
        '收口结论：已确认 Zebby 是多模型讨论室；其余步骤因预算未执行。',
      ],
      {},
      'free',
    )
    // 整个计划只给 1 轮工具：第一步用完后，后续步骤不得各自重新拿额度
    const patch = await h.app.request(`/api/rooms/${h.roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { planToolMaxRounds: 1 } }),
    })
    expect(patch.status).toBe(200)
    const post = await h.app.request(`/api/rooms/${h.roomId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text:
          '请帮我做一份关于 Zebby 的完整调研：先查清楚产品定位和核心能力，' +
          '再对照同类工具整理差异，最后给出针对团队的落地建议和风险提示。',
        mentionPersonaIds: [h.personaId],
      }),
    })
    expect(post.status).toBe(201)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      return messages.some((m) => m.type === 'plan') && messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    }, 10000)

    // 只执行了第一步的工具轮，没有给第二步重新发额度
    expect(h.executor.executeCalls).toBe(1)
    const plan = timeline.find((m) => m.type === 'plan')!
    expect(plan.payload.status).toBe('exhausted')
    expect(plan.payload.steps.map((step: any) => step.status)).toEqual([
      'succeeded',
      'skipped',
      'skipped',
    ])
    // 收口答复可见，并说明预算而非失败
    const visible = timeline
      .filter((m) => m.type === 'text' && m.senderKind === 'persona')
      .map((m) => m.payload.text)
      .join('\n')
    expect(visible).toContain('收口结论')
    expect(visible).toContain('预算未执行')

    // 计划查询接口同样回看得到耗尽状态与原因
    const latest = await h.app.request(`/api/rooms/${h.roomId}/plans/latest`)
    const { plan: snapshot } = (await latest.json()) as any
    expect(snapshot).toMatchObject({ status: 'exhausted', reason: 'budget-rounds' })
    expect(snapshot.steps.map((step: any) => step.status)).toEqual([
      'succeeded',
      'skipped',
      'skipped',
    ])
    // 第一步的请求里提示的是计划级剩余额度，而不是每步各自的上限
    expect(h.captured[1]).toContain('整个计划共享')
  }, 15000)

  test('原生 function calling：首轮调用工具，续答按 callId 回填 assistant + tool 消息', async () => {
    // 首轮：正文 + 原生 tool_calls；第二轮：基于结果作答
    const nativeCaptured: string[] = []
    const nativeFetch = (): FetchLike => {
      let calls = 0
      return (_input, init) => {
        nativeCaptured.push(String(init?.body ?? ''))
        calls += 1
        const frames =
          calls === 1
            ? [
                { choices: [{ index: 0, delta: { reasoning_content: '先查工具。' } }] },
                { choices: [{ index: 0, delta: { content: '我查一下。' } }] },
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_native_1',
                            function: {
                              name: 'mcp_1_search',
                              arguments: '{"query":"Zebby 是什么"}',
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
                { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
              ]
            : [
                { choices: [{ index: 0, delta: { content: '查到了，Zebby 是一个多模型讨论室。' } }] },
                { choices: [], usage: { prompt_tokens: 12, completion_tokens: 6 } },
              ]
        const body =
          frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        )
      }
    }

    const h = await setup([], {}, 'meeting', nativeFetch())
    // 原生工具声明来自绑定：登记一台 MCP 服务器并绑定 search
    const server = h.repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '搜索服务器',
      nameKey: '搜索服务器',
      transport: 'stdio',
      command: 'bun',
      argsJson: '[]',
    })
    h.repos.mcpServers.replaceTools(server.id, [
      {
        name: 'search',
        description: '联网搜索',
        inputSchemaJson: JSON.stringify({
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        }),
      },
    ])
    h.repos.mcpServers.setBindings(h.personaId, [{ serverId: server.id, toolName: 'search' }])
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      const personaMessages = messages.filter((m) => m.type !== 'tool' && m.senderKind === 'persona')
      return personaMessages.length >= 2 && messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })

    expect(h.executor.executeCalls).toBe(1)
    // 人类消息 + 首轮正文 + 工具记录 + 续答正文
    expect(timeline.map((m) => m.type)).toEqual(['text', 'text', 'tool', 'text'])
    // 请求体带原生工具声明，函数名走 ASCII 序号名
    expect(nativeCaptured[0]).toContain('"tools"')
    expect(nativeCaptured[0]).toContain('"mcp_1_search"')
    // 续答轮按协议回填：assistant 带 tool_calls，结果用 role:tool + call_id 对齐
    expect(nativeCaptured[1]).toContain('"tool_calls"')
    expect(nativeCaptured[1]).toContain('"call_native_1"')
    expect(nativeCaptured[1]).toContain('"role":"tool"')
    expect(nativeCaptured[1]).toContain('Zebby 是一个多模型讨论室')
    // 原生协议已经带回结果，system 资料块不再重复注入
    expect(nativeCaptured[1]).not.toContain('【外部工具结果】')
    // 思考模式端点要求工具续答把上一轮 reasoning_content 原样带回，缺失会被 400 拒收
    expect(nativeCaptured[1]).toContain('"reasoning_content":"先查工具。"')
    // 同一轮正文不会因为回填出现两次
    expect((nativeCaptured[1] ?? '').match(/我查一下。/g) ?? []).toHaveLength(1)
  }, 10000)

  test('原生调用超过每轮上限：未执行数量写进可见正文', async () => {
    const nativeFetch = (): FetchLike => {
      let calls = 0
      return (_input, init) => {
        calls += 1
        const frames =
          calls === 1
            ? [
                { choices: [{ index: 0, delta: { content: '我同时查两处。' } }] },
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_native_a',
                            function: { name: 'mcp_1_search', arguments: '{"query":"a"}' },
                          },
                          {
                            index: 1,
                            id: 'call_native_b',
                            function: { name: 'mcp_1_search', arguments: '{"query":"b"}' },
                          },
                        ],
                      },
                    },
                  ],
                },
                { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
              ]
            : [
                { choices: [{ index: 0, delta: { content: '只查了一处。' } }] },
                { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
              ]
        const body =
          frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
          'data: [DONE]\n\n'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        )
      }
    }

    const h = await setup([], {}, 'free', nativeFetch())
    const server = h.repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '搜索服务器',
      nameKey: '搜索服务器',
      transport: 'stdio',
      command: 'bun',
      argsJson: '[]',
    })
    h.repos.mcpServers.replaceTools(server.id, [
      {
        name: 'search',
        description: '联网搜索',
        inputSchemaJson: JSON.stringify({
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        }),
      },
    ])
    h.repos.mcpServers.setBindings(h.personaId, [{ serverId: server.id, toolName: 'search' }])
    const patch = await h.app.request(`/api/rooms/${h.roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { toolCallsPerRound: 1 } }),
    })
    expect(patch.status).toBe(200)
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      return messages.some((m) => m.type === 'tool' && m.status === 'done') &&
        messages.some((m) => m.type === 'text' && m.senderKind === 'persona' && m.status === 'done') &&
        messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })

    const tool = timeline.find((m) => m.type === 'tool')!
    expect(tool.payload.calls).toHaveLength(1)
    const firstText = timeline.find((m) => m.type === 'text' && m.senderKind === 'persona')!
    expect(firstText.payload.text).toContain('超过每轮上限 1')
  }, 10000)

  test('端点拒绝 tools：自动去掉声明重试一次，文本围栏照常执行且后续轮次不再声明', async () => {
    const nativeCaptured: string[] = []
    const incompatibleFetch = (): FetchLike => {
      let calls = 0
      return (_input, init) => {
        nativeCaptured.push(String(init?.body ?? ''))
        calls += 1
        if (calls === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ error: { message: 'tools is not supported by this model' } }),
              { status: 400, headers: { 'content-type': 'application/json' } },
            ),
          )
        }
        const content =
          calls === 2 ? '让我查一下。' + TOOL_BLOCK : '查到了，Zebby 是一个多模型讨论室。'
        const body =
          `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n` +
          `data: ${JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 4 } })}\n\n` +
          'data: [DONE]\n\n'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        )
      }
    }

    const h = await setup([], {}, 'meeting', incompatibleFetch())
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      const personaMessages = messages.filter((m) => m.type !== 'tool' && m.senderKind === 'persona')
      return personaMessages.length >= 2 && messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })

    expect(h.executor.executeCalls).toBe(1)
    expect(timeline.map((m) => m.type)).toEqual(['text', 'text', 'tool', 'text'])
    // 第一次带 tools 被 400 拒绝，第二次去掉声明重发；续答轮记住该模型不兼容
    expect(nativeCaptured).toHaveLength(3)
    expect(nativeCaptured[0]).toContain('"tools"')
    expect(nativeCaptured[1]).not.toContain('"tools"')
    expect(nativeCaptured[2]).not.toContain('"tools"')
    expect(nativeCaptured[2]).toContain('外部工具结果')
  }, 10000)

  test('原生工具回填被端点拒收：去掉 tool 消息重发一次，续答照常产出', async () => {
    const nativeCaptured: string[] = []
    const rejectExchangeFetch = (): FetchLike => {
      let calls = 0
      return (_input, init) => {
        nativeCaptured.push(String(init?.body ?? ''))
        calls += 1
        // 续答轮（带 assistant(tool_calls) + role:tool）被端点整轮拒收；
        // 错误文案刻意不含 tools/function 字样，避免命中「不认 tools 声明」的降级分支
        if (calls === 2) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { message: 'invalid message sequence' } }), {
              status: 400,
              headers: { 'content-type': 'application/json' },
            }),
          )
        }
        const frames =
          calls === 1
            ? [
                { choices: [{ index: 0, delta: { content: '我查一下。' } }] },
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_native_1',
                            function: {
                              name: 'mcp_1_search',
                              arguments: '{"query":"Zebby 是什么"}',
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
                { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
              ]
            : [
                { choices: [{ index: 0, delta: { content: '查到了，Zebby 是一个多模型讨论室。' } }] },
                { choices: [], usage: { prompt_tokens: 12, completion_tokens: 6 } },
              ]
        const body =
          frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        )
      }
    }

    const h = await setup([], {}, 'meeting', rejectExchangeFetch())
    const server = h.repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '搜索服务器',
      nameKey: '搜索服务器',
      transport: 'stdio',
      command: 'bun',
      argsJson: '[]',
    })
    h.repos.mcpServers.replaceTools(server.id, [
      {
        name: 'search',
        description: '联网搜索',
        inputSchemaJson: JSON.stringify({
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        }),
      },
    ])
    h.repos.mcpServers.setBindings(h.personaId, [{ serverId: server.id, toolName: 'search' }])
    await postHuman(h.app, h.roomId, h.personaId)

    const timeline = await waitFor<TimelineMessage[]>(async () => {
      const messages = await listMessages(h.app, h.roomId)
      const personaMessages = messages.filter((m) => m.type !== 'tool' && m.senderKind === 'persona')
      return personaMessages.length >= 2 && messages.every((m) => m.status !== 'streaming')
        ? messages
        : null
    })

    expect(h.executor.executeCalls).toBe(1)
    expect(timeline.map((m) => m.type)).toEqual(['text', 'text', 'tool', 'text'])
    // 续答轮不再落空失败消息，而是给出正文
    const answer = timeline.filter((m) => m.type === 'text' && m.senderKind === 'persona').pop()!
    expect(answer.status).toBe('done')
    expect(answer.payload.text).toContain('Zebby 是一个多模型讨论室')
    // 三次请求：首轮 → 被拒的原生回填 → 去掉 tool 消息重发的同题续答
    expect(nativeCaptured).toHaveLength(3)
    expect(nativeCaptured[1]).toContain('"role":"tool"')
    expect(nativeCaptured[2]).not.toContain('"role":"tool"')
    expect(nativeCaptured[2]).not.toContain('"tool_calls"')
    // 工具结果仍以资料块的形式在重发请求里可见
    expect(nativeCaptured[2]).toContain('Zebby 是一个多模型讨论室')
  }, 10000)

  test('原生工具名不存在：首次纠正、不执行，第二次直接中止', async () => {
    const nativeCaptured: string[] = []
    const unknownFetch = (): FetchLike => {
      let calls = 0
      return (_input, init) => {
        nativeCaptured.push(String(init?.body ?? ''))
        calls += 1
        // 第一次带正文 + 不存在的函数名；第二次只剩同样的错误调用，没有正文
        const frames =
          calls === 1
            ? [
                { choices: [{ index: 0, delta: { content: '我先调用一下。' } }] },
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_unknown_1',
                            function: { name: 'zebby_fac', arguments: '{}' },
                          },
                        ],
                      },
                    },
                  ],
                },
                { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
              ]
            : [
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_unknown_2',
                            function: { name: 'zebby_fac', arguments: '{}' },
                          },
                        ],
                      },
                    },
                  ],
                },
                { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } },
              ]
        const body =
          frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        )
      }
    }

    const h = await setup([], {}, 'meeting', unknownFetch())
    await postHuman(h.app, h.roomId, h.personaId)

    await waitFor(async () =>
      h.repos.eventLogs.listByRoom(h.roomId).some((e) => e.kind === 'tool_unknown_aborted')
        ? true
        : null,
    )

    // 不存在的函数名永远不交给执行器
    expect(h.executor.executeCalls).toBe(0)
    // 只纠正一次：首轮 + 一次纠正重试，第二次不再发起模型调用
    expect(nativeCaptured).toHaveLength(2)
    expect(nativeCaptured[1]).toContain('【工具调用不存在】')
    expect(nativeCaptured[1]).toContain('zebby-fac')

    const kinds = h.repos.eventLogs.listByRoom(h.roomId).map((e) => e.kind)
    expect(kinds).toContain('tool_unknown_corrected')
    expect(kinds).toContain('tool_unknown_aborted')
    // 中止的空轮被收成状态记录，界面上不会留下空白发言
    const messages = await listMessages(h.app, h.roomId)
    const personaTexts = messages.filter((m) => m.type === 'text' && m.senderKind === 'persona')
    expect(personaTexts).toHaveLength(1)
    expect(personaTexts[0]!.payload.text).toBe('我先调用一下。')
  }, 10000)

  test('会议轨空响应且无合法动作：记空转事件并静默收口，不留空白发言', async () => {
    const emptyFetch = (): FetchLike => {
      return () => {
        const body =
          `data: ${JSON.stringify({ choices: [{ delta: { content: '' } }] })}\n\n` +
          `data: ${JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\n` +
          'data: [DONE]\n\n'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        )
      }
    }

    const h = await setup([], {}, 'meeting', emptyFetch())
    await postHuman(h.app, h.roomId, h.personaId)

    await waitFor(async () =>
      h.repos.eventLogs.listByRoom(h.roomId).some((e) => e.kind === 'meeting_empty_turn')
        ? true
        : null,
    )

    const messages = await listMessages(h.app, h.roomId)
    expect(messages.filter((m) => m.type === 'text' && m.senderKind === 'persona')).toHaveLength(0)
    expect(messages.every((m) => m.status !== 'streaming')).toBe(true)
  }, 10000)

})
