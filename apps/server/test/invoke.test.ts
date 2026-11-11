import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCipher, type FetchLike } from '@zebby/model-gateway'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@zebby/db'
import { createApp } from '../src/app.js'
import { ensureDefaults } from '../src/domain.js'
import { RoomHub } from '../src/ws/room-channel.js'
import { InvokeService } from '../src/speech/invoke.js'
import { asAuthedApp, seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

/* ------------------------------- 模型端 mock ------------------------------ */

interface MockOptions {
  /** 不同 modelName 回不同内容 */
  replies?: Record<string, string>
  /** 运行期可变回复：优先级高于 replies（按轮改回复内容） */
  replyOverrides?: Map<string, string>
  /** 不同 modelName 回不同思考过程（先发 reasoning_content 两帧，再发正文） */
  reasoning?: Record<string, string[]>
  /** 分帧慢速正文：每片间隔推送，供节流期（250ms）内的流式预算检查触发 */
  chunked?: Record<string, string[]>
  /** slow 模型挂起流直到 abort，并记录底层 signal 是否触发（连接真关闭） */
  slowSignal?: { aborted: boolean }
  /** 覆盖默认 usage 帧：用于缓存命中埋点等记账断言 */
  usageFrame?: Record<string, unknown>
  capturedBodies?: any[]
}

function mockFetch(opts: MockOptions = {}): FetchLike {
  return (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    opts.capturedBodies?.push(body)
    const model: string = body.model
    const encoder = new TextEncoder()

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (frame: unknown) =>
          controller.enqueue(
            encoder.encode(`data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`),
          )
        if (model === 'slow') {
          // 挂起流：网关中止时通过 reader.cancel() 释放底层连接，cancel 即连接关闭证据
          return
        }
        const chunked = opts.chunked?.[model]
        if (chunked) {
          let i = 0
          const pushNext = () => {
            try {
              if (i < chunked.length) {
                send({ choices: [{ delta: { content: chunked[i] } }] })
                i += 1
                setTimeout(pushNext, 120)
                return
              }
              send({ usage: { prompt_tokens: 10, completion_tokens: 40 } })
              send('[DONE]')
              controller.close()
            } catch {
              // abort 后 reader.cancel()，定时器再入队会抛错：停止推送
            }
          }
          pushNext()
          return
        }
        for (const piece of opts.reasoning?.[model] ?? []) {
          send({ choices: [{ delta: { reasoning_content: piece } }] })
        }
        const reply = opts.replyOverrides?.get(model) ?? opts.replies?.[model] ?? '默认回复'
        send({ choices: [{ delta: { content: reply } }] })
        send({ usage: opts.usageFrame ?? { prompt_tokens: 10, completion_tokens: 4 } })
        send('[DONE]')
        controller.close()
      },
      // 响应头到达后中止走 body reader.cancel()（fetch signal 已按网关设计解绑）
      cancel() {
        if (opts.slowSignal) opts.slowSignal.aborted = true
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
  }
}

/* -------------------------------- 夹具 -------------------------------- */

interface Harness {
  app: ReturnType<typeof createApp>
  hub: RoomHub
  repos: Repositories
  port: number
}

let opened: OpenedDatabase | null = null
let dbPath = ''
let live: { stop: (c?: boolean) => void } | null = null
/** 当前用例的 WS 会话 cookie，供 watch() 建连携带 */
let wsToken = ''

async function setup(fetchImpl: FetchLike): Promise<Harness> {
  dbPath = join(tmpdir(), `zebby-invoke-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const invoker = new InvokeService(repos, cipher, hub, fetchImpl)
  const app = createApp({ repos, cipher, avatarsDir: tmpdir(), manager: hub.manager, invoker })
  ensureDefaults(repos)
  const token = seedAccountSession(repos)

  const server = Bun.serve({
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
  live = server
  // WS 建连需要会话 cookie：记为模块态供 watch() 使用
  wsToken = token
  return { app: asAuthedApp(app, token), hub, repos, port: server.port! }
}

async function makePersona(
  app: ReturnType<typeof createApp>,
  modelName: string,
  name: string,
  prices?: { in: number; out: number },
): Promise<{ personaId: string; personaName: string }> {
  const personaName = `${name}-${randomUUID().slice(0, 6)}`
  const cfgRes = await app.request('/api/model-configs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: `cfg-${modelName}`,
      protocol: 'openai_compatible',
      baseUrl: 'http://mock.local/v1',
      modelName,
      ...(prices ? { priceInputPerMtok: prices.in, priceOutputPerMtok: prices.out } : {}),
    }),
  })
  const cfg = (await cfgRes.json()) as any
  const pRes = await app.request('/api/personas', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelConfigId: cfg.id, name: personaName, personality: '直言不讳' }),
  })
  const persona = (await pRes.json()) as any
  return { personaId: persona.id as string, personaName }
}

async function openRoom(
  app: ReturnType<typeof createApp>,
  personaIds: string[],
  opts: { title?: string; settings?: Record<string, unknown> } | string = {},
): Promise<string> {
  const o = typeof opts === 'string' ? { title: opts } : opts
  const res = await app.request('/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: o.title ?? '评审室',
      personaIds,
      ...(o.settings ? { settings: o.settings } : {}),
    }),
  })
  return ((await res.json()) as any).room.id
}

/** 这些用例只把真人发言当历史种子，不希望触发自由模式自动接龙 */
const AUTO_CHAIN_OFF = { settings: { autoReply: 'off' as const } }

async function postHuman(app: ReturnType<typeof createApp>, roomId: string, text: string): Promise<void> {
  await app.request(`/api/rooms/${roomId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })
}

function watch(roomId: string, port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/room/${roomId}`, {
    headers: { cookie: sessionCookieHeader(wsToken) },
  })
  const events: any[] = []
  ws.addEventListener('message', (e) => events.push(JSON.parse(e.data as string)))
  return {
    ws,
    events,
    async hello(lastEventId?: number) {
      if (ws.readyState !== WebSocket.OPEN) {
        await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }))
      }
      ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now(), ...(lastEventId ? { lastEventId } : {}) }))
    },
  }
}

async function waitEvent(events: any[], pred: (e: any) => boolean, timeoutMs = 3000): Promise<any> {
  const start = Date.now()
  for (;;) {
    const hit = events.find(pred)
    if (hit) return hit
    if (Date.now() - start > timeoutMs) throw new Error('等待事件超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  for (;;) {
    if (pred()) return
    if (Date.now() - start > timeoutMs) throw new Error('等待条件超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function invoke(app: ReturnType<typeof createApp>, roomId: string, body: unknown): Promise<Response> {
  return app.request(`/api/rooms/${roomId}/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

afterEach(async () => {
  live?.stop(true)
  live = null
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
  await new Promise((r) => setTimeout(r, 20))
})

/* --------------------------------- 用例 --------------------------------- */

describe('发言主链路', () => {
  test('缓存命中 token 落库并计入房间用量', async () => {
    const h = await setup(
      mockFetch({
        replies: { echo: '好的' },
        usageFrame: {
          prompt_tokens: 100,
          completion_tokens: 4,
          prompt_tokens_details: { cached_tokens: 80 },
        },
      }),
    )
    const { personaId } = await makePersona(h.app, 'echo', '回声')
    const roomId = await openRoom(h.app, [personaId], AUTO_CHAIN_OFF)

    await postHuman(h.app, roomId, '这个方案怎么样？')
    const res = await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    expect(res.status).toBe(202)

    await waitFor(() =>
      h.repos.messages
        .listLatest(roomId, 10)
        .some((m) => m.senderKind === 'persona' && m.status === 'done'),
    )
    const row = h.repos.messages
      .listLatest(roomId, 10)
      .find((m) => m.senderKind === 'persona' && m.status === 'done')!
    expect(row.tokensIn).toBe(100)
    expect(row.cachedInTokens).toBe(80)
    expect(h.repos.messages.sumDoneUsage(roomId).cachedIn).toBe(80)
  }, 10000)

  test('@分身：created 承载正文→done，正文落库且按配置价格记账', async () => {
    const h = await setup(mockFetch({ replies: { echo: '我觉得可行' } }))
    const { personaId } = await makePersona(h.app, 'echo', '回声', { in: 1, out: 2 })
    const roomId = await openRoom(h.app, [personaId])

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    await postHuman(h.app, roomId, '这个方案怎么样？')
    const res = await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    expect(res.status).toBe(202)
    expect(((await res.json()) as any).invokeIds).toHaveLength(1)

    // 自由轨首次放行就把已清洗正文写进 created 载荷（不再把同一段当 delta 重发），
    // 单帧回复下前端可见正文直接来自 created，避免"脏原稿→干净短句"的闪烁。
    const created = await waitEvent(
      client.events,
      (e) => e.event === 'message.created' && e.payload.message.senderKind === 'persona',
    )
    expect(created.payload.message.payload.text).toBe('我觉得可行')
    const done = await waitEvent(client.events, (e) => e.event === 'message.done')
    expect(done.payload).toMatchObject({ tokensIn: 10, tokensOut: 4, costEstimated: false })
    // 10/1e6*1 + 4/1e6*2 = 18e-6
    expect(done.payload.cost).toBeCloseTo(0.000018, 10)

    const ai = h.repos.messages.listLatest(roomId, 10).find((m) => m.senderKind === 'persona')!
    expect(ai.status).toBe('done')
    expect(JSON.parse(ai.payloadJson).text).toBe('我觉得可行')
    expect(ai.tokensIn).toBe(10)
    expect(ai.cost).toBeCloseTo(0.000018, 10)
    client.ws.close()
  })

  test('一起回答：并行分身上下文物理隔离（互不可见，只共享触发前历史）', async () => {
    const capturedBodies: any[] = []
    const h = await setup(
      mockFetch({
        replies: { pa: '这是甲的独家判断AAA', pb: '这是乙的独家判断BBB' },
        capturedBodies,
      }),
    )
    const a = await makePersona(h.app, 'pa', '甲')
    const b = await makePersona(h.app, 'pb', '乙')
    const roomId = await openRoom(h.app, [a.personaId, b.personaId], AUTO_CHAIN_OFF)
    await postHuman(h.app, roomId, '共同的议题')

    // 先订阅再触发，避免极快的 mock 流在握手前结束导致漏事件
    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    const res = await invoke(h.app, roomId, { target: 'all' })
    expect(res.status).toBe(202)

    const doneIds = new Set<string>()
    await waitEvent(client.events, (e) => {
      if (e.event === 'message.done') {
        doneIds.add(e.payload.messageId)
        return doneIds.size === 2
      }
      return false
    })
    // 两次上游调用全部完成
    for (let i = 0; i < 100 && capturedBodies.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(capturedBodies).toHaveLength(2)

    for (const body of capturedBodies) {
      const ctx = JSON.stringify(body.messages)
      expect(ctx).toContain('共同的议题')
      // 互不可见对方的作答（不变量 9：上下文物理隔离）
      expect(ctx).not.toContain('AAA')
      expect(ctx).not.toContain('BBB')
    }
    client.ws.close()
  })

  test('思考过程：reasoning 实时广播、随消息落库，但不进入后续模型上下文', async () => {
    const capturedBodies: any[] = []
    const h = await setup(
      mockFetch({
        reasoning: { thinker: ['内心盘算', '一下下'] },
        replies: { thinker: '公开结论SECRET正文', echo: '我看到了' },
        capturedBodies,
      }),
    )
    const thinker = await makePersona(h.app, 'thinker', '沉思者')
    const other = await makePersona(h.app, 'echo', '回声')
    const roomId = await openRoom(h.app, [thinker.personaId, other.personaId])

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    await invoke(h.app, roomId, { target: 'personas', personaIds: [thinker.personaId] })
    await waitEvent(client.events, (e) => e.event === 'message.done')

    // 思考增量实时广播，顺序在正文上墙（created）之前
    const thoughtEvents = client.events.filter((e) => e.event === 'message.reasoning')
    expect(thoughtEvents.map((e) => e.payload.textDelta).join('')).toBe('内心盘算一下下')
    expect(client.events.indexOf(thoughtEvents[0])).toBeLessThan(
      client.events.findIndex((e) => e.event === 'message.created'),
    )

    // 落库：payload.reasoning 与 text 分流；REST DTO 同样带出 reasoning
    const ai = h.repos.messages.listLatest(roomId, 10).find((m) => m.senderKind === 'persona')!
    const payload = JSON.parse(ai.payloadJson)
    expect(payload.reasoning).toBe('内心盘算一下下')
    expect(payload.text).toBe('公开结论SECRET正文')
    const history = (await (await h.app.request(`/api/rooms/${roomId}/messages`)).json()) as any
    const dto = history.messages.find((m: any) => m.senderKind === 'persona')
    expect(dto.payload.reasoning).toBe('内心盘算一下下')

    // 第二轮：另一分身上下文只见到正文，见不到思考内容
    await invoke(h.app, roomId, { target: 'personas', personaIds: [other.personaId] })
    for (let i = 0; i < 100 && capturedBodies.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    const secondCtx = JSON.stringify(capturedBodies[1]!.messages)
    expect(secondCtx).toContain('公开结论SECRET正文')
    expect(secondCtx).not.toContain('内心盘算')
    client.ws.close()
  })

  test('AI 结构化引用：合法引用落 quote、摘录服务端重取；伪造引用丢弃并剥离标记块', async () => {
    const replyOverrides = new Map<string, string>()
    const h = await setup(mockFetch({ replyOverrides }))
    const { personaId } = await makePersona(h.app, 'citer', '引经据典')
    const roomId = await openRoom(h.app, [personaId], AUTO_CHAIN_OFF)
    // 他室消息：即使 ID 被模型吐出也必须拒绝
    const otherRoom = await openRoom(h.app, [], '别室')
    await postHuman(h.app, otherRoom, '他室的机密原文')
    const foreign = h.repos.messages.listLatest(otherRoom, 5).find((m) => m.senderKind === 'human')!

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    await postHuman(h.app, roomId, '本室的真实原文AAA')
    const mine = h.repos.messages.listLatest(roomId, 5).find((m) => m.senderKind === 'human')!

    const fence = (ids: string[]) =>
      `同意这个判断。\n\n\`\`\`zebby-refs\n${JSON.stringify(
        ids.map((id) => ({ messageId: id, excerpt: '模型伪造的摘录' })),
      )}\n\`\`\``

    // 第一轮：一个本室合法 + 一个他室伪造 → 只留合法
    replyOverrides.set('citer', fence([mine.id, foreign.id]))
    await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    const done1 = await waitEvent(client.events, (e) => e.event === 'message.done')
    expect(done1.payload.text).toBe('同意这个判断。')
    expect(done1.payload.refs).toEqual([
      { kind: 'human', messageId: mine.id, excerpt: '本室的真实原文AAA' },
    ])
    const ai1 = h.repos.messages
      .listLatest(roomId, 10)
      .find((m) => m.senderKind === 'persona')!
    const payload1 = JSON.parse(ai1.payloadJson)
    expect(payload1.type).toBe('quote')
    expect(payload1.text).toBe('同意这个判断。')
    expect(payload1.refs[0].excerpt).toBe('本室的真实原文AAA')
    const rows = (opened!.raw as unknown as {
      query: (sql: string) => { all: (...args: unknown[]) => Array<{ rid: string }> }
    })
      .query('SELECT ref_message_id AS rid FROM message_refs WHERE message_id = ?1')
      .all(ai1.id)
    expect(rows).toEqual([{ rid: mine.id }])

    // 第二轮：全部伪造 → 降级纯文本，标记块剥离，done 文本干净
    replyOverrides.set('citer', fence(['not-exist-id']))
    const doneCountBefore = client.events.filter((e) => e.event === 'message.done').length
    await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    for (let i = 0; i < 300; i++) {
      if (client.events.filter((e) => e.event === 'message.done').length > doneCountBefore) break
      await new Promise((r) => setTimeout(r, 10))
    }
    const doneEvents = client.events.filter((e) => e.event === 'message.done')
    const done2 = doneEvents[doneEvents.length - 1]!
    expect(done2.payload.text).toBe('同意这个判断。')
    expect(done2.payload.refs).toBeUndefined()
    const ai2 = h.repos.messages
      .listLatest(roomId, 20)
      .filter((m) => m.senderKind === 'persona')
      .at(-1)!
    const payload2 = JSON.parse(ai2.payloadJson)
    expect(payload2.type).toBe('text')
    expect(payload2.text).toBe('同意这个判断。')
    expect(payload2.text).not.toContain('zebby-refs')
    client.ws.close()
  })

  test('AI 结构化引用超过上限：截断到 30 条并把省略条数写进 done 与落库载荷', async () => {
    const replyOverrides = new Map<string, string>()
    const h = await setup(mockFetch({ replyOverrides }))
    const { personaId } = await makePersona(h.app, 'manyrefs', '引用狂人')
    const roomId = await openRoom(h.app, [personaId], AUTO_CHAIN_OFF)

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    const ids: string[] = []
    for (let i = 1; i <= 32; i += 1) {
      await postHuman(h.app, roomId, `第${i}条原文`)
      ids.push(h.repos.messages.listLatest(roomId, 1)[0]!.id)
    }

    replyOverrides.set(
      'manyrefs',
      `都看过。\n\n\`\`\`zebby-refs\n${JSON.stringify(
        ids.map((id) => ({ messageId: id, excerpt: '模型给的摘录' })),
      )}\n\`\`\``,
    )
    await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    const done = await waitEvent(client.events, (e) => e.event === 'message.done')

    expect(done.payload.refs).toHaveLength(30)
    expect(done.payload.refsOmitted).toBe(2)
    const ai = h.repos.messages
      .listLatest(roomId, 5)
      .find((m) => m.senderKind === 'persona')!
    const payload = JSON.parse(ai.payloadJson)
    expect(payload.type).toBe('quote')
    expect(payload.refs).toHaveLength(30)
    expect(payload.refsOmitted).toBe(2)
    client.ws.close()
  })

  test('AI 结构化引用：围栏短横 Unicode 变体仍解析；损坏 JSON 块剥离但不裸奔', async () => {
    const replyOverrides = new Map<string, string>()
    const h = await setup(mockFetch({ replyOverrides }))
    const { personaId } = await makePersona(h.app, 'dasher', '破折号君')
    const roomId = await openRoom(h.app, [personaId], AUTO_CHAIN_OFF)

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    await postHuman(h.app, roomId, '本室原文BBB')
    const mine = h.repos.messages.listLatest(roomId, 5).find((m) => m.senderKind === 'human')!

    // 模型把连字符写成 en dash（U+2013）——仍应正常解析为 quote
    replyOverrides.set(
      'dasher',
      `同意。\n\n\`\`\`zebby–refs\n${JSON.stringify([
        { messageId: mine.id, excerpt: 'whatever' },
      ])}\n\`\`\``,
    )
    await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    const done1 = await waitEvent(client.events, (e) => e.event === 'message.done')
    expect(done1.payload.text).toBe('同意。')
    expect(done1.payload.refs).toEqual([
      { kind: 'human', messageId: mine.id, excerpt: '本室原文BBB' },
    ])

    // 围栏内 JSON 损坏：降级纯文本且整块剥离，不把裸 JSON 留给读者
    replyOverrides.set('dasher', '结论如下。\n\n```zebby–refs\n[这不是JSON\n```')
    const doneCountBefore = client.events.filter((e) => e.event === 'message.done').length
    await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    for (let i = 0; i < 300; i++) {
      if (client.events.filter((e) => e.event === 'message.done').length > doneCountBefore) break
      await new Promise((r) => setTimeout(r, 10))
    }
    const done2 = client.events.filter((e) => e.event === 'message.done').at(-1)!
    expect(done2.payload.text).toBe('结论如下。')
    expect(done2.payload.refs).toBeUndefined()
    client.ws.close()
  })

  test('真中止：底层连接 signal 触发、消息置 aborted、不发 done', async () => {
    const slowSignal = { aborted: false }
    const h = await setup(mockFetch({ slowSignal }))
    const { personaId } = await makePersona(h.app, 'slow', '慢吞吞')
    const roomId = await openRoom(h.app, [personaId])

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    const res = await invoke(h.app, roomId, { target: 'all' })
    const accepted = (await res.json()) as any
    const invokeId = accepted.invokeIds[0].invokeId
    // slow 模型不吐任何 chunk：占位行落库但按延迟 created 设计不上墙，
    // 这里直接等仓储里出现 streaming 行确认调用已启动
    await waitFor(() =>
      h.repos.messages
        .listLatest(roomId, 10)
        .some((m) => m.senderKind === 'persona' && m.status === 'streaming'),
    )
    // 等底层 fetch 挂起
    await new Promise((r) => setTimeout(r, 100))

    client.ws.send(JSON.stringify({ op: 'abort', invokeId }))
    const abortedEvt = await waitEvent(client.events, (e) => e.event === 'message.aborted')
    expect(abortedEvt.payload.partialKept).toBe(false)
    // 不变量 1：中止信号确实透传到底层连接
    expect(slowSignal.aborted).toBe(true)
    expect(client.events.some((e) => e.event === 'message.done')).toBe(false)

    const ai = h.repos.messages.listLatest(roomId, 10).find((m) => m.senderKind === 'persona')!
    expect(ai.status).toBe('aborted')
    client.ws.close()
  })

  test('POST /abort：REST 真中止同样透传并收口', async () => {
    const slowSignal = { aborted: false }
    const h = await setup(mockFetch({ slowSignal }))
    const { personaId } = await makePersona(h.app, 'slow', '慢吞吞2')
    const roomId = await openRoom(h.app, [personaId])

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    const res = await invoke(h.app, roomId, { target: 'all' })
    const invokeId = ((await res.json()) as any).invokeIds[0].invokeId
    await waitFor(() =>
      h.repos.messages
        .listLatest(roomId, 10)
        .some((m) => m.senderKind === 'persona' && m.status === 'streaming'),
    )
    await new Promise((r) => setTimeout(r, 100))

    const abortRes = await h.app.request(`/api/rooms/${roomId}/abort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invokeId }),
    })
    expect(abortRes.status).toBe(200)
    expect(((await abortRes.json()) as any).aborted).toEqual([invokeId])
    await waitEvent(client.events, (e) => e.event === 'message.aborted')
    expect(slowSignal.aborted).toBe(true)
    client.ws.close()
  })

  test('keyword 命中；点未在席分身 → 400；关闭房间 → 409', async () => {
    const h = await setup(mockFetch({ replies: { echo: '在' } }))
    const { personaId, personaName } = await makePersona(h.app, 'echo', '阿辩')
    const roomId = await openRoom(h.app, [personaId])

    const ok = await invoke(h.app, roomId, { target: 'keyword', keyword: `@${personaName}` })
    expect(ok.status).toBe(202)

    const missing = await invoke(h.app, roomId, { target: 'personas', personaIds: ['nobody-id'] })
    expect(missing.status).toBe(400)
    expect(((await missing.json()) as any).error.messageKey).toBe('room.personaUnavailable')

    await h.app.request(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'closed' }),
    })
    const closed = await invoke(h.app, roomId, { target: 'all' })
    expect(closed.status).toBe(409)
  })

  test('预算硬顶：触顶中止的半截发言补落用量，随后 invoke 一律 409', async () => {
    const h = await setup(
      mockFetch({ chunked: { longwinded: Array(8).fill('滔滔不绝长篇大论的一大段') } }),
    )
    const { personaId } = await makePersona(h.app, 'longwinded', '话密君', { in: 1, out: 2 })
    const createRes = await h.app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '三十token预算房', personaIds: [personaId], budgetTokens: 30 }),
    })
    const roomId = ((await createRes.json()) as any).room.id

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')
    await postHuman(h.app, roomId, '请开始发言')

    const first = await invoke(h.app, roomId, { target: 'all' })
    expect(first.status).toBe(202)
    await waitEvent(client.events, (e) => e.event === 'message.created')

    // 流式投影触顶 → 中止并广播 budget
    const budgetEvt = await waitEvent(client.events, (e) => e.event === 'budget')
    expect(budgetEvt.payload).toMatchObject({ hit: true, reason: 'tokens' })
    await waitEvent(client.events, (e) => e.event === 'message.aborted')
    expect(client.events.some((e) => e.event === 'message.done')).toBe(false)

    // 半截发言已被上游计费：aborted 行必须带着用量落账
    const ai = h.repos.messages.listLatest(roomId, 10).find((m) => m.senderKind === 'persona')!
    expect(ai.status).toBe('aborted')
    expect(ai.tokensIn + ai.tokensOut).toBeGreaterThanOrEqual(30)
    expect(ai.costEstimated).toBe(true)

    // 硬顶：补账后第二次点名在受理前即被拒，不再启动生成
    const second = await invoke(h.app, roomId, { target: 'all' })
    expect(second.status).toBe(409)
    expect(((await second.json()) as any).error.messageKey).toBe('room.budgetExceeded')
    client.ws.close()
  })
})

/* ------------------------------ 群聊计划 ------------------------------ */

/** 按系统提示分流：规划请求回计划 JSON，步骤请求回对应步骤正文，普通请求回默认正文 */
function planningFetch(reply: {
  plan: unknown
  step: string
  final: string
  plain: string
}): { fetchImpl: FetchLike; calls: () => number } {
  let calls = 0
  const fetchImpl: FetchLike = (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    const system = JSON.stringify(body.messages ?? [])
    calls += 1
    const content =
      system.includes('先规划再执行') || system.includes('重规划模式')
        ? JSON.stringify(reply.plan)
        : system.includes('本步是最后一步')
          ? reply.final
          : system.includes('本步不是最后一步')
            ? reply.step
            : reply.plain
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
  return { fetchImpl, calls: () => calls }
}

describe('群聊计划', () => {
  test('复杂请求先规划再执行：中间步骤只进计划卡，时间线只留最后一步答复', async () => {
    const { fetchImpl, calls } = planningFetch({
      plan: {
        steps: [
          { title: '归纳价值点', instruction: '找出三个核心价值点' },
          { title: '给出答复', instruction: '汇总成一段可以直接发到群里的话' },
        ],
      },
      step: '三个核心价值点：甲、乙、丙',
      final: '最终答复',
      plain: '普通回复',
    })
    const h = await setup(fetchImpl)
    const { personaId } = await makePersona(h.app, 'planner', '规划者')
    const roomId = await openRoom(h.app, [personaId], AUTO_CHAIN_OFF)

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    const question =
      '请帮我系统梳理一下这个方案：先归纳三个核心价值点，再对比两种落地路径的投入与风险，' +
      '然后给出推荐顺序，最后整理成一段能直接发到群里的话，让大家一眼看懂重点和下一步。'
    await postHuman(h.app, roomId, question)
    const res = await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    expect(res.status).toBe(202)

    const done = await waitEvent(client.events, (e) => e.event === 'message.done')
    expect(done.payload.text).toBe('最终答复')
    // 一次规划 + 两步执行
    expect(calls()).toBe(3)

    // 分身正文只留最后一步：中间步骤不上墙
    const timeline = h.repos.messages.listLatest(roomId, 10)
    const personaTexts = timeline
      .filter((m) => m.senderKind === 'persona')
      .map((m) => JSON.parse(m.payloadJson).text)
    expect(personaTexts).toEqual(['最终答复'])
    // 中间步骤落在计划卡里：一张卡、计划已完成、步骤摘要可见
    const planCards = timeline
      .map((m) => JSON.parse(m.payloadJson))
      .filter((payload) => payload.type === 'plan')
    expect(planCards).toHaveLength(1)
    expect(planCards[0]).toMatchObject({ status: 'succeeded', goal: question })
    expect(planCards[0].steps.map((step: any) => step.outputSummary)).toEqual([
      '三个核心价值点：甲、乙、丙',
      '最终答复',
    ])

    // 计划查询接口：房间内可回看步骤、状态与指令
    const latestRes = await h.app.request(`/api/rooms/${roomId}/plans/latest`)
    expect(latestRes.status).toBe(200)
    const { plan } = (await latestRes.json()) as any
    expect(plan).toMatchObject({ roomId, status: 'succeeded' })
    expect(plan.steps.map((step: any) => step.status)).toEqual(['succeeded', 'succeeded'])
    expect(plan.steps[0]).toMatchObject({
      ordinal: 1,
      title: '归纳价值点',
      instruction: '找出三个核心价值点',
    })
    expect(typeof plan.createdAt).toBe('number')
    client.ws.close()
  })

  test('计划按依赖分批：不同分身并行执行，汇总步合并全部产出', async () => {
    let planJson = ''
    let active = 0
    let peak = 0
    const captured: any[] = []
    const fetchImpl: FetchLike = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      captured.push(body)
      const system = JSON.stringify(body.messages ?? [])
      const content =
        system.includes('先规划再执行') || system.includes('重规划模式')
          ? planJson
          : system.includes('本步是最后一步')
            ? '最终答复'
            : system.includes('查产品定位')
              ? '产品结论'
              : system.includes('查竞品差异')
                ? '竞品结论'
                : '普通回复'
      // 并行步骤同时请求模型：用一小段延迟让两路真正重叠
      if (system.includes('本步不是最后一步')) {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 40))
        active -= 1
      }
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`),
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
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }

    const h = await setup(fetchImpl)
    const leader = await makePersona(h.app, 'leader', '主理人')
    const researcherB = await makePersona(h.app, 'research-b', '调研乙')
    const researcherC = await makePersona(h.app, 'research-c', '调研丙')
    const roomId = await openRoom(
      h.app,
      [leader.personaId, researcherB.personaId, researcherC.personaId],
      AUTO_CHAIN_OFF,
    )
    planJson = JSON.stringify({
      steps: [
        {
          title: '查产品定位',
          instruction: '查产品定位',
          assignee: researcherB.personaName,
          dependsOn: [],
        },
        {
          title: '查竞品差异',
          instruction: '查竞品差异',
          assignee: researcherC.personaName,
          dependsOn: [],
        },
        {
          title: '汇总答复',
          instruction: '合并两份调研并答复',
          assignee: '不在席的人',
        },
      ],
    })

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    const question =
      '请帮我系统梳理一下这个方案：先查清产品定位，再对照同类工具整理竞品差异，' +
      '然后把两份调研合并成一段能直接发到群里的话，让大家一眼看懂重点和下一步。'
    await postHuman(h.app, roomId, question)
    const res = await invoke(h.app, roomId, { target: 'personas', personaIds: [leader.personaId] })
    expect(res.status).toBe(202)
    const done = await waitEvent(client.events, (e) => e.event === 'message.done')
    expect(done.payload.text).toBe('最终答复')

    // 两个无依赖步骤确实同时在跑
    expect(peak).toBeGreaterThanOrEqual(2)

    // 同一批共享批次开始前的快照：互相看不到对方的产出
    const stepBodies = captured.filter((body) =>
      JSON.stringify(body.messages).includes('本步不是最后一步'),
    )
    const productBody = stepBodies.find((body) =>
      JSON.stringify(body.messages).includes('查产品定位'),
    )!
    const rivalBody = stepBodies.find((body) =>
      JSON.stringify(body.messages).includes('查竞品差异'),
    )!
    expect(JSON.stringify(productBody.messages)).not.toContain('竞品结论')
    expect(JSON.stringify(rivalBody.messages)).not.toContain('产品结论')

    // 汇总步等全部前序完成，能同时看到两份产出
    const finalBody = captured.find((body) =>
      JSON.stringify(body.messages).includes('本步是最后一步'),
    )!
    const finalPrompt = JSON.stringify(finalBody.messages)
    expect(finalPrompt).toContain('产品结论')
    expect(finalPrompt).toContain('竞品结论')

    // 计划卡展示分工与回退标注
    const timeline = h.repos.messages.listLatest(roomId, 10)
    const planPayload = timeline
      .map((message) => JSON.parse(message.payloadJson))
      .find((payload) => payload.type === 'plan')!
    expect(planPayload.status).toBe('succeeded')
    expect(planPayload.steps.map((step: any) => step.assignee)).toEqual([
      researcherB.personaName,
      researcherC.personaName,
      '不在席的人',
    ])
    // 最后一步固定由触发人执行：没在席的执行人标为回退
    expect(planPayload.steps[2].assigneeFallback).toBe(true)
    expect(planPayload.steps[0].assigneeFallback).toBeUndefined()
    expect(planPayload.steps.map((step: any) => step.outputSummary)).toEqual([
      '产品结论',
      '竞品结论',
      '最终答复',
    ])
    client.ws.close()
  })

  test('短寒暄不规划：一次生成直接回复', async () => {
    const { fetchImpl, calls } = planningFetch({
      plan: { steps: [{ title: '不该出现', instruction: '不该出现' }] },
      step: '不该出现',
      final: '不该出现',
      plain: '普通回复',
    })
    const h = await setup(fetchImpl)
    const { personaId } = await makePersona(h.app, 'plain', '闲聊者')
    const roomId = await openRoom(h.app, [personaId], AUTO_CHAIN_OFF)

    const client = watch(roomId, h.port)
    await client.hello()
    await waitEvent(client.events, (e) => e.event === 'snapshot')

    await postHuman(h.app, roomId, '这个方案怎么样？')
    await invoke(h.app, roomId, { target: 'personas', personaIds: [personaId] })
    const done = await waitEvent(client.events, (e) => e.event === 'message.done')
    expect(done.payload.text).toBe('普通回复')
    expect(calls()).toBe(1)
    client.ws.close()
  })
})
