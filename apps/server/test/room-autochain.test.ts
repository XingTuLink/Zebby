import { describe, expect, test, afterEach } from 'bun:test'
// 测试环境跳过点名缓冲延迟，避免用例超时
process.env.ZEBBY_SPEAK_DELAY_MS = '0'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCipher, type FetchLike } from '@zebby/model-gateway'
import { CHAIN_SILENCE_MARKER } from '@zebby/prompts'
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
import {
  cutControlMarkers,
  hasSpokenSubstance,
  isChainSilence,
  sanitizePersonaOutput,
  trimPartialControlMarker,
} from '../src/speech/output.js'
import type { ToolExecutor } from '../src/mcp/tool-runner.js'
import { asAuthedApp, seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

/* ------------------------------- 模型端 mock ------------------------------ */

interface MockOptions {
  /** 按 modelName 返回正文；缺省「默认回复」；'slow' 挂起直到 abort */
  replies?: Record<string, string>
  /** 按 modelName 分帧推送正文（每数组元素一个 SSE chunk），优先于 replies */
  chunked?: Record<string, string[]>
  /** 这些模型首次调用挂起（模拟长时间思考），之后按 replies 正常回复 */
  slowFirst?: string[]
  /** 这些模型一律返回 HTTP 500，用于模拟汇总失败 */
  failModels?: string[]
  capturedBodies?: Array<{ model: string; raw: string }>
}

function mockFetch(opts: MockOptions = {}): FetchLike {
  const callCounts = new Map<string, number>()
  return (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    const model: string = body.model
    opts.capturedBodies?.push({ model, raw: String(init?.body ?? '') })
    const calls = (callCounts.get(model) ?? 0) + 1
    callCounts.set(model, calls)
    if (opts.failModels?.includes(model)) {
      return Promise.resolve(
        new Response('{"error":{"message":"mock failure"}}', {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      )
    }
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (frame: unknown) =>
          controller.enqueue(
            encoder.encode(`data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`),
          )
        if (model === 'slow' || (opts.slowFirst?.includes(model) && calls === 1)) return // 挂起直到 abort
        const frames = opts.chunked?.[model]
        if (frames) {
          for (const piece of frames) send({ choices: [{ delta: { content: piece } }] })
        } else {
          send({ choices: [{ delta: { content: opts.replies?.[model] ?? '默认回复' } }] })
        }
        send({ usage: { prompt_tokens: 10, completion_tokens: 4 } })
        send('[DONE]')
        controller.close()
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
  invoker: InvokeService
  port: number
  captured: Array<{ model: string; raw: string }>
}

let opened: OpenedDatabase | null = null
let dbPath = ''
let live: { stop: (c?: boolean) => void } | null = null
let wsToken = ''

async function setup(
  replies?: Record<string, string>,
  chunked?: Record<string, string[]>,
  slowFirst?: string[],
  options: { failModels?: string[]; toolExecutor?: ToolExecutor } = {},
): Promise<Harness> {
  dbPath = join(tmpdir(), `zebby-autochain-${randomUUID()}.db`)
  const opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const captured: Array<{ model: string; raw: string }> = []
  const invoker = new InvokeService(
    repos,
    cipher,
    hub,
    mockFetch({ replies, chunked, slowFirst, failModels: options.failModels, capturedBodies: captured }),
    undefined,
    options.toolExecutor,
  )
  const app = createApp({ repos, cipher, avatarsDir: tmpdir(), manager: hub.manager, invoker })
  // 生产环境由 index.ts 注入；测试里也要接上，decision.submit 才能唤醒讨论循环
  hub.setInvoker(invoker)
  ensureDefaults(repos)
  wsToken = seedAccountSession(repos)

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
  return { app: asAuthedApp(app, wsToken), hub, repos, invoker, port: server.port!, captured }
}

async function makePersona(
  app: ReturnType<typeof createApp>,
  modelName: string,
  personaNameOverride?: string,
): Promise<{ personaId: string; personaName: string }> {
  const personaName = personaNameOverride ?? `分身-${randomUUID().slice(0, 6)}`
  const cfgRes = await app.request('/api/model-configs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: `cfg-${modelName}-${randomUUID().slice(0, 6)}`,
      protocol: 'openai_compatible',
      baseUrl: 'http://mock.local/v1',
      modelName,
    }),
  })
  const cfg = (await cfgRes.json()) as any
  const pRes = await app.request('/api/personas', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelConfigId: cfg.id, name: personaName }),
  })
  const persona = (await pRes.json()) as any
  return { personaId: persona.id as string, personaName }
}

async function openRoom(
  app: ReturnType<typeof createApp>,
  personaIds: string[],
  extra: Record<string, unknown> = {},
): Promise<string> {
  const res = await app.request('/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: '接龙房', personaIds, ...extra }),
  })
  return ((await res.json()) as any).room.id
}

async function postHuman(
  app: ReturnType<typeof createApp>,
  roomId: string,
  text: string,
  mentionPersonaIds?: string[],
): Promise<Response> {
  const res = await app.request(`/api/rooms/${roomId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, ...(mentionPersonaIds ? { mentionPersonaIds } : {}) }),
  })
  expect(res.status).toBe(201)
  return res
}

interface TimelineMessage {
  id: string
  senderKind: string
  personaId: string | null
  status: string
}

async function listMessages(
  app: ReturnType<typeof createApp>,
  roomId: string,
): Promise<TimelineMessage[]> {
  const res = await app.request(`/api/rooms/${roomId}/messages?limit=100`)
  return ((await res.json()) as any).messages
}

async function waitFor<T>(fn: () => T | Promise<T>, timeoutMs = 3000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 25))
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function modelCallCount(captured: Array<{ model: string }>, model: string): number {
  return captured.filter((b) => b.model === model).length
}

/** 主持人批量点名动作块：每人一条 task */
function batchCallOnFence(tasks: Array<[string, string]>): string {
  return (
    '```zebby-fac\n' +
    JSON.stringify({
      actions: tasks.map(([target, task]) => ({ type: 'call_on', target, task })),
    }) +
    '\n```'
  )
}

function payloadOf(repos: Repositories, messageId: string): any {
  const row = repos.messages.get(messageId)
  return row ? JSON.parse(row.payloadJson) : null
}

function watchEvents(roomId: string, port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/room/${roomId}`, {
    headers: { cookie: sessionCookieHeader(wsToken) },
  })
  const events: any[] = []
  ws.addEventListener('message', (e) => events.push(JSON.parse(e.data as string)))
  return {
    ws,
    events,
    async hello() {
      if (ws.readyState !== WebSocket.OPEN) {
        await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }))
      }
      ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    },
  }
}

afterEach(() => {
  live?.stop(true)
  live = null
  if (dbPath) {
    try {
      rmSync(dbPath, { force: true })
    } catch {
      // Windows 文件偶发占用：临时文件可留
    }
  }
  opened = null
})

/* -------------------------------- 用例 -------------------------------- */

describe('isChainSilence 标记解析', () => {
  test('仅整段输出为标记（容忍空白、大小写、代码围栏、中文变体），正文出现不算', () => {
    expect(isChainSilence(CHAIN_SILENCE_MARKER)).toBe(true)
    expect(isChainSilence('  [SILENCE] ')).toBe(true)
    expect(isChainSilence('```\n[silence]\n```')).toBe(true)
    expect(isChainSilence('[静默]')).toBe(true)
    expect(isChainSilence(' 【静默】 ')).toBe(true)
    expect(isChainSilence('（沉默）')).toBe(true)
    expect(isChainSilence('我觉得不该说 [silence]')).toBe(false)
    expect(isChainSilence('[silence] 好的')).toBe(false)
    expect(isChainSilence('')).toBe(false)
  })
})

describe('sanitizePersonaOutput 发言清洗', () => {
  const opts = { personaName: '点点', speakerNames: ['admin', '沉思者', '默默'] }

  test('正常发言原样保留且不标记 tainted', () => {
    const r = sanitizePersonaOutput('哈哈这个我同意，不过有个细节…', opts)
    expect(r).toEqual({ text: '哈哈这个我同意，不过有个细节…', tainted: false })
  })

  test('剥除自己与任意房间成员的复读前缀（含 [id]），可连续剥多层', () => {
    const r1 = sanitizePersonaOutput('点点：我来说一句', opts)
    expect(r1.text).toBe('我来说一句')
    expect(r1.tainted).toBe(true)
    const r2 = sanitizePersonaOutput('admin：你们好', opts)
    expect(r2.text).toBe('你们好')
    expect(r2.tainted).toBe(true)
    const r3 = sanitizePersonaOutput('[abc-123] 沉思者：[def-456] 默默：行了吧', opts)
    expect(r3.text).toBe('行了吧')
    expect(r3.tainted).toBe(true)
  })

  test('内部通道记号 <| 之后全部截断', () => {
    const r = sanitizePersonaOutput(
      '正方请下一位。<|start|>assistant<|channel|>analysis 内部思考',
      opts,
    )
    expect(r.text).toBe('正方请下一位。')
    expect(r.tainted).toBe(true)
  })

  test('正文中间的静默标记截断其后全部内容', () => {
    const r = sanitizePersonaOutput('你们好[silence] 沉思者：[静默]', opts)
    expect(r.text).toBe('你们好')
    expect(r.tainted).toBe(true)
  })

  test('正文中偶然出现类似名字的词不误伤', () => {
    const r = sanitizePersonaOutput('管理员后台我看过了，没什么问题', opts)
    expect(r.text).toBe('管理员后台我看过了，没什么问题')
    expect(r.tainted).toBe(false)
  })

  test('prompt 模板回显从标志串处截断并标记 tainted', () => {
    const r1 = sanitizePersonaOutput('We have conversation: user: 你好', opts)
    expect(r1.text).toBe('')
    expect(r1.tainted).toBe(true)
    const r2 = sanitizePersonaOutput(
      '我先说结论。The instruction: respond as 点点. assistant:',
      opts,
    )
    expect(r2.text).toBe('我先说结论。')
    expect(r2.tainted).toBe(true)
  })

  test('句中出现的其他成员说话标签视为脚本续写，从该处截断', () => {
    const r = sanitizePersonaOutput('先来！ 默默：我觉得不行，正方辩手：附议', opts)
    expect(r.text).toBe('先来！')
    expect(r.tainted).toBe(true)
  })

  test('控制标记族从正文截断，正常尖括号文本不误伤', () => {
    expect(cutControlMarkers('我先查一下。<|DSML||calls>\n<|DSML||invoke>')).toBe(
      '我先查一下。',
    )
    expect(cutControlMarkers('结论如下</|DSML||parameter>')).toBe('结论如下')
    expect(cutControlMarkers('结论如下<function_call>{"name":"x"}</function_call>')).toBe(
      '结论如下',
    )
    expect(cutControlMarkers('结论如下[TOOL_CALL]{"tool":"x"}')).toBe('结论如下')
    expect(cutControlMarkers('a < b && c > d')).toBe('a < b && c > d')
    expect(cutControlMarkers('if (a < b) { return c }')).toBe('if (a < b) { return c }')
  })

  test('流式阶段扣住未拼完的控制标记，拼完后从标记处截断', () => {
    expect(trimPartialControlMarker('我先查一下。<|DS')).toBe('我先查一下。')
    expect(trimPartialControlMarker('我先查一下。<|DSML||cal')).toBe('我先查一下。')
    expect(trimPartialControlMarker('我先查一下。[TOOL_C')).toBe('我先查一下。')
    expect(trimPartialControlMarker('a < b')).toBe('a < b')
    expect(cutControlMarkers(trimPartialControlMarker('我先查一下。<|DSML||cal'))).toBe(
      '我先查一下。',
    )
  })

  test('hasSpokenSubstance：纯标点无实质内容，emoji 算有效内容', () => {
    expect(hasSpokenSubstance('[')).toBe(false)
    expect(hasSpokenSubstance('…。！')).toBe(false)
    expect(hasSpokenSubstance('🙌🏼')).toBe(true)
    expect(hasSpokenSubstance('好')).toBe(true)
  })

  test('纯 emoji 发言完整保留不被误清洗', () => {
    const r = sanitizePersonaOutput('🙌🏼', opts)
    expect(r.text).toBe('🙌🏼')
  })

  test('整段只剩一个在席成员的名字：不算发言，清空并标记 tainted', () => {
    expect(sanitizePersonaOutput('默默', opts)).toEqual({ text: '', tainted: true })
    expect(sanitizePersonaOutput('点点：点点', opts)).toEqual({ text: '', tainted: true })
    expect(sanitizePersonaOutput('  沉思者  ', opts)).toEqual({ text: '', tainted: true })
  })

  test('整段只剩成员名的前几个字（写标签写到一半停笔）：同样不算发言', () => {
    expect(sanitizePersonaOutput('点', opts)).toEqual({ text: '', tainted: true })
    expect(sanitizePersonaOutput('反方辩', { personaName: '反方辩手', speakerNames: [] })).toEqual({
      text: '',
      tainted: true,
    })
    // 与任何成员名都不构成前缀的单字回复仍是正常发言
    expect(sanitizePersonaOutput('好', opts)).toEqual({ text: '好', tainted: false })
  })

  test('只是句子中出现成员名（非整段）不误伤', () => {
    expect(sanitizePersonaOutput('默默这个主意不错', opts)).toEqual({
      text: '默默这个主意不错',
      tainted: false,
    })
  })
})

describe('自由模式自动接龙', () => {
  test('真人发言后在席分身按座次串行各接一次，后位能看到前位发言', async () => {
    const h = await setup({ m1: '甲接龙内容XYZ', m2: '乙接龙内容ABC' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId])

    await postHuman(h.app, roomId, '大家好，开个话题')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 2
    })
    // 多等一拍确认不会触发第二轮（AI 消息不续聊）
    await sleep(400)

    const ms = await listMessages(h.app, roomId)
    const personas = ms.filter((m) => m.senderKind === 'persona')
    expect(personas.map((m) => m.personaId)).toEqual([p1.personaId, p2.personaId])
    expect(modelCallCount(h.captured, 'm1')).toBe(1)
    expect(modelCallCount(h.captured, 'm2')).toBe(1)

    const m2Body = h.captured.find((b) => b.model === 'm2')!.raw
    // 串行证据：m2 的上下文里带 m1 的接龙正文；两人的请求都注入了接龙规则
    expect(m2Body).toContain('甲接龙内容XYZ')
    for (const body of h.captured) expect(body.raw).toContain(CHAIN_SILENCE_MARKER)
  })

  test('分身静默时不上墙、不阻断后续、用量照记账，并广播 message.removed', async () => {
    const h = await setup({ quiet: '  [SILENCE]  ', normal: '我来补一句' })
    const quiet = await makePersona(h.app, 'quiet')
    const normal = await makePersona(h.app, 'normal')
    const roomId = await openRoom(h.app, [quiet.personaId, normal.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    // 必须等服务端完成 hello 订阅再触发，否则瞬时生成的事件不会推给本连接
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '这件事只跟乙有关')

    // normal 完成接龙
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === normal.personaId && m.status === 'done')
    })
    await sleep(200)

    // 时间线上只有真人 + normal；静默分身没有消息
    const ms = await listMessages(h.app, roomId)
    expect(ms.filter((m) => m.personaId === quiet.personaId)).toHaveLength(0)
    expect(modelCallCount(h.captured, 'quiet')).toBe(1)
    expect(modelCallCount(h.captured, 'normal')).toBe(1)
    // 静默行不进下一位上下文：请求体中 [silence] 只可能来自接龙规则本身
    // （输出纪律里共出现两次），历史区里不应该再出现静默分身的输出行
    const normalBody = h.captured.find((b) => b.model === 'normal')!.raw
    expect(normalBody.split('[silence]').length - 1).toBe(2)

    // 占位行转 status 记账行：done + 用量落账，但读取面查不到
    const removed = watcher.events.find((e) => e.event === 'message.removed')
    expect(removed).toBeTruthy()
    const ledger = h.repos.messages.get(removed.payload.messageId)
    expect(ledger?.type).toBe('status')
    expect(ledger?.status).toBe('done')
    expect(ledger?.personaId).toBe(quiet.personaId)
    expect(Number(ledger?.tokensIn ?? 0)).toBeGreaterThan(0)
  })

  test('房间设置关闭接龙后，真人发言不再触发分身', async () => {
    const h = await setup()
    const p1 = await makePersona(h.app, 'm1')
    const roomId = await openRoom(h.app, [p1.personaId], { settings: { autoReply: 'off' } })

    await postHuman(h.app, roomId, '你好')
    await sleep(400)

    const ms = await listMessages(h.app, roomId)
    expect(ms.filter((m) => m.senderKind === 'persona')).toHaveLength(0)
    expect(h.captured).toHaveLength(0)
  })

  test('会议模式未设主持人时降级为轮流发言，不再静默', async () => {
    const h = await setup()
    const p1 = await makePersona(h.app, 'm1')
    const roomId = await openRoom(h.app, [p1.personaId], { mode: 'meeting' })

    await postHuman(h.app, roomId, '主持人开场')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p1.personaId && m.status === 'done')
    })

    expect(modelCallCount(h.captured, 'm1')).toBe(1)
    // 降级留痕，便于排查"为什么没有主持人还在说话"
    expect(h.repos.eventLogs.listByRoom(roomId).some((e) => e.kind === 'discussion_degraded')).toBe(
      true,
    )
  })

  test('会议模式流式与终审都不把 DSML 标记写进正文', async () => {
    const h = await setup(undefined, {
      fac: ['先看结论。', '<|DSML||calls>', '\n<|DSML||invoke name="zebby_tool_call">', '</|DSML||invoke>'],
    })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const roomId = await openRoom(h.app, [fac.personaId], {
      mode: 'meeting',
      maxRounds: 1,
      seatRoles: { facilitator: fac.personaId },
    })
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '开始')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === fac.personaId && m.status === 'done')
    })

    const row = h.repos.messages
      .listLatest(roomId, 20)
      .find((m) => m.personaId === fac.personaId && m.type === 'text')
    expect(row).toBeDefined()
    expect(payloadOf(h.repos, row!.id).text).toBe('先看结论。')
    const deltas = watcher.events
      .filter((e) => e.event === 'message.delta')
      .map((e) => e.textDelta as string)
      .join('')
    expect(deltas).not.toContain('<|')
    expect(deltas).not.toContain('DSML')
    watcher.ws.close()
  })

  test('失败与中止留下的半截正文会先清洗控制标记', async () => {
    const h = await setup()
    const p = await makePersona(h.app, 'm1')
    const roomId = await openRoom(h.app, [p.personaId])

    const failed = h.repos.messages.create({
      roomId,
      senderKind: 'persona',
      senderId: p.personaId,
      personaId: p.personaId,
      type: 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({ type: 'text', text: '' }),
    })
    ;(h.invoker as any).markFailed(roomId, failed.id, 'mock_error', '已查到部分。<|DSML||calls>x', '')
    expect(payloadOf(h.repos, failed.id).text).toBe('已查到部分。')
    expect(h.repos.messages.get(failed.id)?.status).toBe('failed')

    const aborted = h.repos.messages.create({
      roomId,
      senderKind: 'persona',
      senderId: p.personaId,
      personaId: p.personaId,
      type: 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({ type: 'text', text: '' }),
    })
    ;(h.invoker as any).markAborted(roomId, aborted.id, '先答到这里。[TOOL_CALL]{"tool":"x"}', '')
    expect(payloadOf(h.repos, aborted.id).text).toBe('先答到这里。')
    expect(h.repos.messages.get(aborted.id)?.status).toBe('aborted')
  })

  test('会议模式无 @ 时主持人自动接棒，无人可点时收场', async () => {
    const h = await setup({ fac: '先记下这个点，我们继续。', other: '我来补充一句' })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const other = await makePersona(h.app, 'other', '旁观者')
    const roomId = await openRoom(h.app, [fac.personaId, other.personaId], {
      mode: 'meeting',
      seatRoles: { facilitator: fac.personaId },
    })

    await postHuman(h.app, roomId, '今天评审登录方案')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return (
        ms.some((m) => m.personaId === fac.personaId && m.status === 'done') &&
        ms.some((m) => m.personaId === other.personaId && m.status === 'done')
      )
    })
    await sleep(200)

    // 主持人开场 + 兜底请一位未发言者，随后无人可点即收场；
    // 阶段点由状态机强制收口，没有起草/书记席时回落到主持人产出结构化结果
    expect(modelCallCount(h.captured, 'fac')).toBe(2)
    expect(modelCallCount(h.captured, 'other')).toBe(1)
    // 一场讨论只产出一次结构化结果，不随参与人数重复触发
    const stageEvents = h.repos.eventLogs
      .listByRoom(roomId)
      .filter((e) => e.kind === 'meeting_stage_result')
    expect(stageEvents).toHaveLength(1)
  })

  test('主持人把决策题写成正文却漏掉 ask_user：补发自由输入决策卡并暂停', async () => {
    const h = await setup({ fac: '方案有 A/B 两条路，你更倾向哪一条？' })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const roomId = await openRoom(h.app, [fac.personaId], {
      mode: 'meeting',
      maxRounds: 1,
      seatRoles: { facilitator: fac.personaId },
    })
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '今天评审登录方案')
    await waitFor(() => watcher.events.some((e) => e.event === 'discussion.paused'))

    const paused = watcher.events.find((e) => e.event === 'discussion.paused')
    // 主持人没给选项时补一张只有自由输入框的卡：题目取正文里的问句
    expect(paused.payload.question).toContain('A/B')
    expect(paused.payload.options).toEqual([])
    expect(paused.payload.askedBy).toBe('主持人')

    watcher.ws.send(
      JSON.stringify({
        op: 'decision.submit',
        question: paused.payload.question,
        selected: ['选 A'],
      }),
    )
    await waitFor(() => watcher.events.some((e) => e.event === 'discussion.resumed'))
    watcher.ws.close()
  })

  test('主持人正文里给了 A/B 备选：兜底决策卡把备项提为可点选项', async () => {
    const h = await setup({
      fac: 'A（独立对标）和 B（帮客户完成立项）之间你选哪个？请只给一条理由。',
    })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const roomId = await openRoom(h.app, [fac.personaId], {
      mode: 'meeting',
      maxRounds: 1,
      seatRoles: { facilitator: fac.personaId },
    })
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '今天评审立项方案')
    await waitFor(() => watcher.events.some((e) => e.event === 'discussion.paused'))

    const paused = watcher.events.find((e) => e.event === 'discussion.paused')
    // 正文里的「A（…）」「B（…）」要变成可点选项，而不是只剩自由输入框
    expect(paused.payload.options).toEqual(['A 独立对标', 'B 帮客户完成立项'])
    expect(paused.payload.multi).toBe(false)

    watcher.ws.send(
      JSON.stringify({
        op: 'decision.submit',
        question: paused.payload.question,
        selected: ['A 独立对标'],
      }),
    )
    await waitFor(() => watcher.events.some((e) => e.event === 'discussion.resumed'))
    watcher.ws.close()
  })

  test('主持人动作块点名秘书时，秘书被自动请出发言', async () => {
    const h = await setup({
      fac: '现在进入记录环节。\n```zebby-fac\n{"actions":[{"type":"call_on","target":"秘书"}]}\n```',
      clerk: '已把要点记到看板。',
    })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const clerk = await makePersona(h.app, 'clerk', '秘书')
    const roomId = await openRoom(h.app, [fac.personaId, clerk.personaId], {
      mode: 'meeting',
      seatRoles: { facilitator: fac.personaId, clerk: clerk.personaId },
    })

    await postHuman(h.app, roomId, '请开始记录')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return (
        ms.some((m) => m.personaId === fac.personaId && m.status === 'done') &&
        ms.some((m) => m.personaId === clerk.personaId && m.status === 'done')
      )
    })
    // 等主持人第二轮（重复点名 → 判定停滞收场）跑完再断言
    await sleep(300)

    expect(modelCallCount(h.captured, 'fac')).toBe(2)
    // 秘书发言一次 + 阶段点作为收口席位产出一次结构化结果
    expect(modelCallCount(h.captured, 'clerk')).toBe(2)
  })

  test('主持人只在正文里点名秘书、漏掉动作块：兜底仍把秘书请出发言', async () => {
    const h = await setup({
      fac: '按确认的路径推进：先由秘书把要点逐条列出，暂不给出处置结论。',
      clerk: '已按要点逐条整理。',
    })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const clerk = await makePersona(h.app, 'clerk', '秘书')
    const roomId = await openRoom(h.app, [fac.personaId, clerk.personaId], {
      mode: 'meeting',
      maxRounds: 1,
      seatRoles: { facilitator: fac.personaId, clerk: clerk.personaId },
    })

    await postHuman(h.app, roomId, '请继续推进')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return (
        ms.some((m) => m.personaId === fac.personaId && m.status === 'done') &&
        ms.some((m) => m.personaId === clerk.personaId && m.status === 'done')
      )
    })
    // 秘书发言一次 + 阶段点作为收口席位产出一次结构化结果
    expect(modelCallCount(h.captured, 'clerk')).toBe(2)
  })

  test('房间已有历史草案时，续聊仍按正文点名把秘书请出来', async () => {
    const h = await setup({
      fac: '改为 5 页、只讲平台本身。\n秘书，请按此重出 5 页大纲，不要编造产品能力。',
      clerk: '已按 5 页重出大纲。',
    })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const clerk = await makePersona(h.app, 'clerk', '秘书')
    const roomId = await openRoom(h.app, [fac.personaId, clerk.personaId], {
      mode: 'meeting',
      maxRounds: 1,
      seatRoles: { facilitator: fac.personaId, clerk: clerk.personaId },
    })
    // 上一轮讨论已经起过草案：历史草案不该把本次续聊在主持人说完第一句就掐掉
    h.repos.decisions.create({
      roomId,
      draftspersonPersonaId: fac.personaId,
      body: '旧版 15 页大纲草案',
      status: 'draft',
      windowExpiresAt: new Date(Date.now() + 60_000),
    })

    await postHuman(h.app, roomId, '简短一点，5 页就行')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === clerk.personaId && m.status === 'done')
    })
    // 秘书发言一次 + 阶段点作为收口席位产出一次结构化结果
    expect(modelCallCount(h.captured, 'clerk')).toBe(2)
  })

  test('主持人同一回合既点名又向真人提问：作答后被点名的人仍然发言', async () => {
    const h = await setup({
      fac:
        '请先选一条路径。\n```zebby-fac\n' +
        JSON.stringify({
          actions: [
            { type: 'call_on', target: '秘书' },
            { type: 'ask_user', question: '选哪条路径？', options: ['A', 'B'] },
          ],
        }) +
        '\n```',
      clerk: '已按选定的路径整理要点。',
    })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const clerk = await makePersona(h.app, 'clerk', '秘书')
    const roomId = await openRoom(h.app, [fac.personaId, clerk.personaId], {
      mode: 'meeting',
      maxRounds: 1,
      seatRoles: { facilitator: fac.personaId, clerk: clerk.personaId },
    })
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '请继续推进')
    await waitFor(() => watcher.events.some((e) => e.event === 'discussion.paused'))
    const paused = watcher.events.find((e) => e.event === 'discussion.paused')
    watcher.ws.send(
      JSON.stringify({ op: 'decision.submit', question: paused.payload.question, selected: ['A'] }),
    )

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === clerk.personaId && m.status === 'done')
    })
    watcher.ws.close()
  })

  test('决策卡每场最多两次：第三次 ask_user 被抑制，不再打断讨论', async () => {
    const askBlock =
      '\n```zebby-fac\n' +
      JSON.stringify({
        actions: [{ type: 'ask_user', question: '选哪条路径？', options: ['A', 'B'] }],
      }) +
      '\n```'
    const h = await setup({ fac: askBlock, other: '我同意按 A 走。' })
    const fac = await makePersona(h.app, 'fac', '主持人')
    const other = await makePersona(h.app, 'other', '普通分身')
    const roomId = await openRoom(h.app, [fac.personaId, other.personaId], {
      mode: 'meeting',
      maxRounds: 5,
      seatRoles: { facilitator: fac.personaId },
    })
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '请继续推进')
    for (let i = 1; i <= 2; i += 1) {
      await waitFor(() => watcher.events.filter((e) => e.event === 'discussion.paused').length >= i)
      const paused = watcher.events.filter((e) => e.event === 'discussion.paused')[i - 1]
      watcher.ws.send(
        JSON.stringify({
          op: 'decision.submit',
          question: paused.payload.question,
          selected: ['A'],
        }),
      )
    }

    await waitFor(() =>
      h.repos.eventLogs.listByRoom(roomId).some((e) => e.kind === 'ask_user_suppressed'),
    )
    const pauses = watcher.events.filter((e) => e.event === 'discussion.paused')
    expect(pauses).toHaveLength(2)
    expect(
      h.repos.eventLogs.listByRoom(roomId).filter((e) => e.kind === 'ask_user_suppressed').length,
    ).toBeGreaterThanOrEqual(1)
    watcher.ws.close()
  }, 10000)

  test('真人插话时中断主持人正在进行的思考，并按最新发言重新生成', async () => {
    const h = await setup({ fac: '按最新发言调整议程。' }, undefined, ['fac'])
    const fac = await makePersona(h.app, 'fac', '主持人')
    const roomId = await openRoom(h.app, [fac.personaId], {
      mode: 'meeting',
      seatRoles: { facilitator: fac.personaId },
    })

    await postHuman(h.app, roomId, '先讨论手机号登录')
    await waitFor(() => modelCallCount(h.captured, 'fac') === 1)
    await sleep(80)

    await postHuman(h.app, roomId, '改主意了，改用短信验证码登录')
    await waitFor(() => modelCallCount(h.captured, 'fac') === 2)
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === fac.personaId && m.status === 'done')
    })

    const rows = h.repos.messages
      .listLatest(roomId, 100)
      .filter((m) => m.personaId === fac.personaId)
    expect(rows.filter((m) => m.status === 'aborted')).toHaveLength(1)
    expect(rows.filter((m) => m.status === 'done')).toHaveLength(1)
    // 第二次请求携带了最新一条真人发言
    expect(h.captured[1]!.raw).toContain('短信验证码登录')
  })

  test('链中预算触顶后不再启动后续分身', async () => {
    const h = await setup({ m1: '甲说了一大段', m2: '乙不该有机会说' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    // 1 token 硬顶：首条回复落账（10+4）即冲顶
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId], { budgetTokens: 1 })

    await postHuman(h.app, roomId, '开始')
    await waitFor(() => modelCallCount(h.captured, 'm1') === 1)
    await sleep(400)

    expect(modelCallCount(h.captured, 'm2')).toBe(0)
    const ms = await listMessages(h.app, roomId)
    expect(ms.filter((m) => m.personaId === p2.personaId)).toHaveLength(0)
  })

  test('脏输出收口：复读脚本残料与空回复按静默，内部通道记号截断后上墙', async () => {
    const h = await setup({
      dirty: '你们好[silence] 沉思者：[静默] 用户代言人：台词',
      blank: '',
      leak: '哈哈好玩<|start|>assistant<|channel|>analysis We have a meeting',
    })
    const dirty = await makePersona(h.app, 'dirty')
    const blank = await makePersona(h.app, 'blank')
    const leak = await makePersona(h.app, 'leak')
    const roomId = await openRoom(h.app, [dirty.personaId, blank.personaId, leak.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '你们好')

    // leak 的干净正文上墙即代表整条链跑完
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === leak.personaId && m.status === 'done')
    })
    await sleep(200)

    // 三个模型都实际调用过（链未被脏输出中断）
    expect(modelCallCount(h.captured, 'dirty')).toBe(1)
    expect(modelCallCount(h.captured, 'blank')).toBe(1)
    expect(modelCallCount(h.captured, 'leak')).toBe(1)

    // 脏脚本与空回复：占位行转 status 记账（读取面 listLatest 排除 status，
    // 经 removed 事件拿到占位行 id 后直接查仓储验证）
    const removedIds = watcher.events
      .filter((e) => e.event === 'message.removed')
      .map((e) => e.payload.messageId as string)
    expect(removedIds).toHaveLength(2)
    const silencedPersonaIds = removedIds.map((id) => h.repos.messages.get(id)).map((m) => {
      expect(m?.type).toBe('status')
      expect(m?.status).toBe('done')
      return m?.personaId
    })
    expect(silencedPersonaIds.sort()).toEqual([blank.personaId, dirty.personaId].sort())

    // channel 泄漏：时间线只保留记号之前的正文
    const visible = await listMessages(h.app, roomId)
    const leakMsg = visible.filter((m) => m.personaId === leak.personaId)
    expect(leakMsg).toHaveLength(1)
    const leakRow = h.repos.messages.get(leakMsg[0]!.id)!
    expect(leakRow.type).toBe('text')
    expect(JSON.parse(leakRow.payloadJson).text).toBe('哈哈好玩')
  })

  test('接龙链广播 chain.typing：按座次逐位指示，正文上墙不影响，链尾收 null', async () => {
    const h = await setup({ m1: '第一位说点啥', m2: '第二位跟上' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '开始接龙')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 2
    })
    await waitFor(() =>
      watcher.events.some((e) => e.event === 'chain.typing' && e.payload.personaId === null),
    )

    const typingHits = watcher.events
      .filter((e) => e.event === 'chain.typing')
      .map((e) => e.payload.personaId)
    // 同一时刻只有一位被指示；顺序与座次一致，结尾 null 收口
    expect(typingHits).toEqual([p1.personaId, p2.personaId, null])
  })

  test('静默分身也先显示其正在输入，静默后指示切到下一位', async () => {
    const h = await setup({ quiet: '  [SILENCE]  ', normal: '轮到我了' })
    const quiet = await makePersona(h.app, 'quiet')
    const normal = await makePersona(h.app, 'normal')
    const roomId = await openRoom(h.app, [quiet.personaId, normal.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '第一位会静默')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === normal.personaId && m.status === 'done')
    })
    await waitFor(() =>
      watcher.events.some((e) => e.event === 'chain.typing' && e.payload.personaId === null),
    )

    const typingHits = watcher.events
      .filter((e) => e.event === 'chain.typing')
      .map((e) => e.payload.personaId)
    expect(typingHits).toEqual([quiet.personaId, normal.personaId, null])
  })

  test('parallel 模式：真人发言后在席分身并行齐答，互看不到对方正文', async () => {
    const h = await setup({ m1: '甲并行内容XYZ', m2: '乙并行内容ABC' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId], {
      settings: { autoReply: 'parallel' },
    })

    await postHuman(h.app, roomId, '一起聊聊这个话题')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 2
    })

    expect(modelCallCount(h.captured, 'm1')).toBe(1)
    expect(modelCallCount(h.captured, 'm2')).toBe(1)
    // 并行：同一 triggerTs 开跑，m2 的上下文里没有 m1 刚生成的正文
    const m2Body = h.captured.find((b) => b.model === 'm2')!.raw
    expect(m2Body).not.toContain('甲并行内容XYZ')
    // 并行批次不注入接龙规则
    expect(m2Body).not.toContain(CHAIN_SILENCE_MARKER)
  })

  test('@ 点名：off 模式下仅被 @ 的分身立即回应，且注入点名规则', async () => {
    const h = await setup({ m1: '被点到了我来说', m2: '没人点我' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId], {
      settings: { autoReply: 'off' },
    })

    await postHuman(h.app, roomId, `@${'分身'} 你怎么看？`, [p1.personaId])

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p1.personaId && m.status === 'done')
    })
    await sleep(300)

    expect(modelCallCount(h.captured, 'm1')).toBe(1)
    expect(modelCallCount(h.captured, 'm2')).toBe(0)
    const m1Body = h.captured.find((b) => b.model === 'm1')!.raw
    expect(m1Body).toContain('点名规则')
  })

  test('@ 点名在会议模式同样生效（该房未设主持人，无 @ 时不自动应答）', async () => {
    const h = await setup({ m1: '会议里被点到' })
    const p1 = await makePersona(h.app, 'm1')
    const roomId = await openRoom(h.app, [p1.personaId], { mode: 'meeting' })

    await postHuman(h.app, roomId, '@点名 请回答', [p1.personaId])

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p1.personaId && m.status === 'done')
    })
    expect(modelCallCount(h.captured, 'm1')).toBe(1)
    expect(h.captured[0]!.raw).toContain('点名规则')
  })

  test('@ 不在席/不存在的分身返回 400', async () => {
    const h = await setup()
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const roomId = await openRoom(h.app, [p1.personaId])

    const res = await h.app.request(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '喊个外人', mentionPersonaIds: [p2.personaId, 'nonexistent-id'] }),
    })
    expect(res.status).toBe(400)
    await sleep(300)
    expect(h.captured).toHaveLength(0)
  })

  test('静默分身不广播 message.created，时间线无闪烁占位', async () => {
    const h = await setup({ quiet: '  [SILENCE]  ', normal: '正常接一句' })
    const quiet = await makePersona(h.app, 'quiet')
    const normal = await makePersona(h.app, 'normal')
    const roomId = await openRoom(h.app, [quiet.personaId, normal.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '这条 quiet 会静默')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === normal.personaId && m.status === 'done')
    })
    await sleep(200)

    const createdIds = watcher.events
      .filter((e) => e.event === 'message.created')
      .map((e) => e.payload.message.id as string)
    const createdPersonaIds = createdIds
      .map((id) => h.repos.messages.get(id)?.personaId)
      .filter(Boolean)
    expect(createdPersonaIds).not.toContain(quiet.personaId)
    expect(createdPersonaIds).toContain(normal.personaId)
  })

  test('流式防闪：脚本残料中途也绝不推给前端，气泡不会先长后缩', async () => {
    const h = await setup(undefined, {
      m1: ['规则定了玩起来才更顺畅。 沉', '思者：后面全是脚本台词'],
    })
    const p1 = await makePersona(h.app, 'm1', '沉思者')
    const roomId = await openRoom(h.app, [p1.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '先定个规则')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p1.personaId && m.status === 'done')
    })
    await sleep(100)

    const created = watcher.events.filter(
      (e) => e.event === 'message.created' && e.payload.message.senderKind === 'persona',
    )
    expect(created).toHaveLength(1)
    const messageId = created[0]!.payload.message.id
    // 自由轨首次放行即把已清洗正文写进 created 载荷，之后才有增量的 delta；
    // 前端可见文本 = created 载荷 + 后续 delta。created 载荷必须是干净正文，
    // 不能是 persistPartial 存下的未清洗原稿（否则前端先显示脏稿再被覆盖）。
    const createdText = created[0]!.payload.message.payload.text as string
    expect(createdText).toBe('规则定了玩起来才更顺畅。')
    const streamed = watcher.events
      .filter((e) => e.event === 'message.delta' && e.payload.messageId === messageId)
      .map((e) => e.payload.textDelta as string)
      .join('')
    expect(createdText + streamed).toBe('规则定了玩起来才更顺畅。')
    expect(
      watcher.events.some(
        (e) => e.event === 'message.removed' && e.payload.messageId === messageId,
      ),
    ).toBe(false)
    const done = watcher.events.find(
      (e) => e.event === 'message.done' && e.payload.messageId === messageId,
    )
    expect(done!.payload.text).toBe('规则定了玩起来才更顺畅。')
  })

  test('流式防闪：模型逐字写自己的名字标签时，名字残片不上墙', async () => {
    const h = await setup(undefined, { m1: ['点', '点：我支持这个想法。'] })
    const p1 = await makePersona(h.app, 'm1', '点点')
    const roomId = await openRoom(h.app, [p1.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '大家说说看')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p1.personaId && m.status === 'done')
    })
    await sleep(100)

    const created = watcher.events.filter(
      (e) => e.event === 'message.created' && e.payload.message.senderKind === 'persona',
    )
    expect(created).toHaveLength(1)
    const createdText = created[0]!.payload.message.payload.text as string
    // 首帧"点"是分身"点点"的名字前缀：必须挂起，放行的应是剥掉名字标签后的完整正文
    expect(createdText).toBe('我支持这个想法。')
    const messageId = created[0]!.payload.message.id
    const streamed = watcher.events
      .filter((e) => e.event === 'message.delta' && e.payload.messageId === messageId)
      .map((e) => e.payload.textDelta as string)
      .join('')
    expect(createdText + streamed).toBe('我支持这个想法。')
  })

  test('流式防闪：模型只写出自己名字的前几个字就停笔，气泡根本不出现', async () => {
    const h = await setup({ m1: '点' })
    const p1 = await makePersona(h.app, 'm1', '点点')
    const roomId = await openRoom(h.app, [p1.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '大家说说看')

    // 整段只有名字残片：按静默收口——既不能把残片当发言上墙，也不能先上墙再撤回
    await waitFor(() => watcher.events.some((e) => e.event === 'message.removed'))
    await sleep(100)

    const created = watcher.events.filter(
      (e) => e.event === 'message.created' && e.payload.message.senderKind === 'persona',
    )
    expect(created).toHaveLength(0)
    const msgs = await listMessages(h.app, roomId)
    expect(msgs.filter((m) => m.senderKind === 'persona')).toHaveLength(0)
  })

  test('流式防闪：多帧增长时 created 载正文、增量走 delta，气泡只增不减', async () => {
    const h = await setup(undefined, {
      m1: ['第一句说完了。', '第二句接着说。'],
    })
    const p1 = await makePersona(h.app, 'm1', '叙述者')
    const roomId = await openRoom(h.app, [p1.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '请连续说两句')

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p1.personaId && m.status === 'done')
    })
    await sleep(100)

    const created = watcher.events.filter(
      (e) => e.event === 'message.created' && e.payload.message.senderKind === 'persona',
    )
    expect(created).toHaveLength(1)
    const messageId = created[0]!.payload.message.id
    // 首帧放行只写 created 载荷，第二帧的增长才作为 delta 下发；
    // 前端可见文本 = created 载荷 + delta 拼接，等于落库终稿。
    expect(created[0]!.payload.message.payload.text).toBe('第一句说完了。')
    const streamed = watcher.events
      .filter((e) => e.event === 'message.delta' && e.payload.messageId === messageId)
      .map((e) => e.payload.textDelta as string)
      .join('')
    expect(streamed).toBe('第二句接着说。')
    expect(
      watcher.events.some(
        (e) => e.event === 'message.removed' && e.payload.messageId === messageId,
      ),
    ).toBe(false)
    const done = watcher.events.find(
      (e) => e.event === 'message.done' && e.payload.messageId === messageId,
    )
    expect(done!.payload.text).toBe('第一句说完了。第二句接着说。')
  })

  test('流式防闪：实质内容全在将被截断的脚本标签里时，全程不创建气泡', async () => {
    const h = await setup(undefined, {
      m1: ['…… 正', '方辩手：观点如下，脚本台词一堆'],
    })
    const p1 = await makePersona(h.app, 'm1', '正方辩手')
    const roomId = await openRoom(h.app, [p1.personaId])
    const watcher = watchEvents(roomId, h.port)
    await watcher.hello()
    await waitFor(() => watcher.events.some((e) => e.event === 'snapshot'))

    await postHuman(h.app, roomId, '这条会变静默')

    await waitFor(() =>
      watcher.events.some((e) => e.event === 'chain.typing' && e.payload.personaId === null),
    )
    await sleep(100)

    expect(
      watcher.events.some(
        (e) => e.event === 'message.created' && e.payload.message.senderKind === 'persona',
      ),
    ).toBe(false)
    expect(watcher.events.some((e) => e.event === 'message.delta')).toBe(false)
    const rows = h.repos.messages
      .listLatest(roomId, 20)
      .filter((m) => m.personaId === p1.personaId && m.type === 'text')
    expect(rows).toHaveLength(0)
  })

  test('全部中止会终止接龙链，后续分身不再启动', async () => {
    const h = await setup()
    const slow = await makePersona(h.app, 'slow')
    const p2 = await makePersona(h.app, 'm2')
    const roomId = await openRoom(h.app, [slow.personaId, p2.personaId])

    await postHuman(h.app, roomId, '开始')
    // 等 slow 占位消息上墙（流挂起）
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === slow.personaId && m.status === 'streaming')
    })

    const abortRes = await h.app.request(`/api/rooms/${roomId}/abort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(abortRes.status).toBe(200)
    await sleep(400)

    expect(modelCallCount(h.captured, 'm2')).toBe(0)
    const ms = await listMessages(h.app, roomId)
    expect(ms.filter((m) => m.personaId === p2.personaId)).toHaveLength(0)
  })

  test('闲聊并行按 parallelMax 取人：4 人房默认只 3 人答，未配置总结时不汇总', async () => {
    const h = await setup({ m1: '甲并行', m2: '乙并行', m3: '丙并行', m4: '丁不该答' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const p3 = await makePersona(h.app, 'm3')
    const p4 = await makePersona(h.app, 'm4')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId, p3.personaId, p4.personaId], {
      settings: { autoReply: 'parallel' },
    })

    await postHuman(h.app, roomId, '大家一起聊聊')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 3
    })
    await sleep(300)

    expect(modelCallCount(h.captured, 'm4')).toBe(0)
    const rows = h.repos.messages.listLatest(roomId, 100)
    const posts = rows.filter((m) => m.senderKind === 'persona' && m.type === 'text')
    expect(posts.map((m) => m.personaId)).toEqual([p1.personaId, p2.personaId, p3.personaId])
    // 未配置 summaryPersonaId：不产生任何总结帖
    expect(posts.every((m) => !payloadOf(h.repos, m.id).summaryOf)).toBe(true)
  })

  test('闲聊并行人数可调：parallelMax=2 时只取前两位', async () => {
    const h = await setup({ m1: '甲并行', m2: '乙并行', m3: '丙不该答' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const p3 = await makePersona(h.app, 'm3')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId, p3.personaId], {
      settings: { autoReply: 'parallel', parallelMax: 2 },
    })

    await postHuman(h.app, roomId, '一起聊聊')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 2
    })
    await sleep(250)
    expect(modelCallCount(h.captured, 'm3')).toBe(0)
  })

  test('@ 点名不受 parallelMax 限制：并行上限 1 时仍两人齐答', async () => {
    const h = await setup({ m1: '甲被点名', m2: '乙被点名' })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId], {
      settings: { autoReply: 'off', parallelMax: 1 },
    })

    await postHuman(h.app, roomId, '@两位 请回答', [p1.personaId, p2.personaId])
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 2
    })
    expect(modelCallCount(h.captured, 'm1')).toBe(1)
    expect(modelCallCount(h.captured, 'm2')).toBe(1)
  })

  test('配置 summaryPersonaId：批次结束后只发一条总结帖，载荷带 summaryOf', async () => {
    const h = await setup({
      m1: '甲并行内容XYZ',
      m2: '乙并行内容ABC',
      sum: '总结：甲乙各有侧重。',
    })
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const sum = await makePersona(h.app, 'sum')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId, sum.personaId], {
      settings: { autoReply: 'parallel', parallelMax: 2, summaryPersonaId: sum.personaId },
    })

    await postHuman(h.app, roomId, '一起聊聊')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 3
    })
    await sleep(200)

    const rows = h.repos.messages.listLatest(roomId, 100).filter((m) => m.type === 'text')
    const summaryRows = rows.filter((m) => payloadOf(h.repos, m.id).summaryOf)
    expect(summaryRows).toHaveLength(1)
    expect(summaryRows[0]!.personaId).toBe(sum.personaId)
    const postIds = rows
      .filter((m) => m.personaId !== sum.personaId && m.senderKind === 'persona')
      .map((m) => m.id)
    expect(payloadOf(h.repos, summaryRows[0]!.id).summaryOf).toEqual(postIds)
    // 汇总上下文里逐字注入了两位原帖正文
    const sumBody = h.captured.find((b) => b.model === 'sum')!.raw
    expect(sumBody).toContain('甲并行内容XYZ')
    expect(sumBody).toContain('乙并行内容ABC')
  })

  test('汇总失败：原帖完整保留，无总结帖上墙，只留审计痕迹', async () => {
    const h = await setup(
      { m1: '甲并行内容XYZ', m2: '乙并行内容ABC', sum: '不该被看到' },
      undefined,
      undefined,
      { failModels: ['sum'] },
    )
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const sum = await makePersona(h.app, 'sum')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId, sum.personaId], {
      settings: { autoReply: 'parallel', parallelMax: 2, summaryPersonaId: sum.personaId },
    })

    await postHuman(h.app, roomId, '一起聊聊')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 2
    })
    await sleep(500)

    // 失败不重试：只调用一轮（网关重试不计入模型调用数以外）
    const ms = await listMessages(h.app, roomId)
    expect(ms.filter((m) => m.personaId === sum.personaId)).toHaveLength(0)
    expect(ms.filter((m) => m.senderKind === 'persona' && m.status === 'done')).toHaveLength(2)
    expect(h.repos.eventLogs.listByRoom(roomId).some((e) => e.kind === 'parallel_summary_failed')).toBe(
      true,
    )
  })

  test('会议批量点名：并行分工、互相看不到对方、task 各自注入，纯调度不留空白气泡', async () => {
    const h = await setup({
      fac: batchCallOnFence([
        ['甲', '核对鉴权边界'],
        ['乙', '核对性能瓶颈'],
      ]),
      w1: '甲结论XYZ',
      w2: '乙结论ABC',
    })
    const fac = await makePersona(h.app, 'fac', '主持')
    const w1 = await makePersona(h.app, 'w1', '甲')
    const w2 = await makePersona(h.app, 'w2', '乙')
    const roomId = await openRoom(h.app, [fac.personaId, w1.personaId, w2.personaId], {
      mode: 'meeting',
      seatRoles: { facilitator: fac.personaId },
    })

    await postHuman(h.app, roomId, '开始评审')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return (
        ms.some((m) => m.personaId === w1.personaId && m.status === 'done') &&
        ms.some((m) => m.personaId === w2.personaId && m.status === 'done')
      )
    })
    await sleep(250)

    // 同批固定 triggerTs：后者上下文里没有前者的产出
    expect(h.captured.find((b) => b.model === 'w2')!.raw).not.toContain('甲结论XYZ')
    // task 各自注入：每人只看自己的分工
    const w1Body = h.captured.find((b) => b.model === 'w1')!.raw
    const w2Body = h.captured.find((b) => b.model === 'w2')!.raw
    expect(w1Body).toContain('核对鉴权边界')
    expect(w1Body).not.toContain('核对性能瓶颈')
    expect(w2Body).toContain('核对性能瓶颈')
    expect(w2Body).not.toContain('核对鉴权边界')

    // 纯调度回合：载荷标记 facilitation，文案是点名名单，不是空白气泡
    const facRows = h.repos.messages
      .listLatest(roomId, 100)
      .filter(
        (m) =>
          m.personaId === fac.personaId &&
          m.type === 'text' &&
          payloadOf(h.repos, m.id).kind === 'facilitation',
      )
    expect(facRows.length).toBeGreaterThan(0)
    for (const row of facRows) {
      const payload = payloadOf(h.repos, row.id)
      expect(payload.kind).toBe('facilitation')
      expect(payload.text).toBe('甲、乙')
    }
    // 动作日志记录了分工说明（两轮重复点名各记一遍）
    const callOnTasks = h.repos.eventLogs
      .listByRoom(roomId)
      .filter((e) => e.kind === 'facilitator_call_on')
      .map((e) => JSON.parse(e.payloadJson).task)
    expect(callOnTasks).toContain('核对鉴权边界')
    expect(callOnTasks).toContain('核对性能瓶颈')
  })

  test('maxParallelCallOns 切批：上限 1 时逐个执行，后者能看到前者', async () => {
    const h = await setup({
      fac: batchCallOnFence([
        ['甲', '核对鉴权边界'],
        ['乙', '核对性能瓶颈'],
      ]),
      w1: '甲结论XYZ',
      w2: '乙结论ABC',
    })
    const fac = await makePersona(h.app, 'fac', '主持')
    const w1 = await makePersona(h.app, 'w1', '甲')
    const w2 = await makePersona(h.app, 'w2', '乙')
    const roomId = await openRoom(h.app, [fac.personaId, w1.personaId, w2.personaId], {
      mode: 'meeting',
      seatRoles: { facilitator: fac.personaId },
      settings: { maxParallelCallOns: 1 },
    })

    await postHuman(h.app, roomId, '开始评审')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return (
        ms.some((m) => m.personaId === w1.personaId && m.status === 'done') &&
        ms.some((m) => m.personaId === w2.personaId && m.status === 'done')
      )
    })
    expect(h.captured.find((b) => b.model === 'w2')!.raw).toContain('甲结论XYZ')
  })

  test('meetingStrategy=debate：批量点名也强制逐个，后者可见前者', async () => {
    const h = await setup({
      fac: batchCallOnFence([
        ['甲', '核对鉴权边界'],
        ['乙', '核对性能瓶颈'],
      ]),
      w1: '甲结论XYZ',
      w2: '乙结论ABC',
    })
    const fac = await makePersona(h.app, 'fac', '主持')
    const w1 = await makePersona(h.app, 'w1', '甲')
    const w2 = await makePersona(h.app, 'w2', '乙')
    const roomId = await openRoom(h.app, [fac.personaId, w1.personaId, w2.personaId], {
      mode: 'meeting',
      seatRoles: { facilitator: fac.personaId },
      settings: { meetingStrategy: 'debate' },
    })

    await postHuman(h.app, roomId, '开始评审')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return (
        ms.some((m) => m.personaId === w1.personaId && m.status === 'done') &&
        ms.some((m) => m.personaId === w2.personaId && m.status === 'done')
      )
    })
    expect(h.captured.find((b) => b.model === 'w2')!.raw).toContain('甲结论XYZ')
  })

  test('meetingStrategy=split：批量点名并行执行，互相不可见', async () => {
    const h = await setup({
      fac: batchCallOnFence([
        ['甲', '核对鉴权边界'],
        ['乙', '核对性能瓶颈'],
      ]),
      w1: '甲结论XYZ',
      w2: '乙结论ABC',
    })
    const fac = await makePersona(h.app, 'fac', '主持')
    const w1 = await makePersona(h.app, 'w1', '甲')
    const w2 = await makePersona(h.app, 'w2', '乙')
    const roomId = await openRoom(h.app, [fac.personaId, w1.personaId, w2.personaId], {
      mode: 'meeting',
      seatRoles: { facilitator: fac.personaId },
      settings: { meetingStrategy: 'split' },
    })

    await postHuman(h.app, roomId, '开始评审')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return (
        ms.some((m) => m.personaId === w1.personaId && m.status === 'done') &&
        ms.some((m) => m.personaId === w2.personaId && m.status === 'done')
      )
    })
    expect(h.captured.find((b) => b.model === 'w2')!.raw).not.toContain('甲结论XYZ')
  })

  test('无主持人时 split 同样降级为轮流发言', async () => {
    const h = await setup()
    const p1 = await makePersona(h.app, 'm1')
    const roomId = await openRoom(h.app, [p1.personaId], {
      mode: 'meeting',
      settings: { meetingStrategy: 'split' },
    })

    await postHuman(h.app, roomId, '开场')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p1.personaId && m.status === 'done')
    })
    expect(modelCallCount(h.captured, 'm1')).toBe(1)
    expect(h.repos.eventLogs.listByRoom(roomId).some((e) => e.kind === 'discussion_degraded')).toBe(
      true,
    )
  })

  test('汇总轮只读：模型输出工具块也不会执行任何工具', async () => {
    let prepared = 0
    const toolExecutor: ToolExecutor = {
      prepare: () => {
        prepared += 1
        return []
      },
      execute: async () => ({ records: [], injection: null }),
    }
    const h = await setup(
      {
        m1: '甲并行内容XYZ',
        m2: '乙并行内容ABC',
        sum: '```zebby-tool\n{"server":"builtin","tool":"shell.run","arguments":{"command":"echo hi"}}\n```',
      },
      undefined,
      undefined,
      { toolExecutor },
    )
    const p1 = await makePersona(h.app, 'm1')
    const p2 = await makePersona(h.app, 'm2')
    const sum = await makePersona(h.app, 'sum')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId, sum.personaId], {
      settings: { autoReply: 'parallel', parallelMax: 2, summaryPersonaId: sum.personaId },
    })

    await postHuman(h.app, roomId, '一起聊聊')
    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.filter((m) => m.senderKind === 'persona' && m.status === 'done').length === 2
    })
    await sleep(500)

    expect(prepared).toBe(0)
    const ms = await listMessages(h.app, roomId)
    expect(ms.filter((m) => m.personaId === sum.personaId)).toHaveLength(0)
  })
})

describe('room.delegate 分身转派', () => {
  test('在席目标被点名接手一轮，任务说明原样注入它的上下文', async () => {
    const h = await setup({ m1: '收到，我安排下去', m2: '通讯录我导出成 CSV' })
    const p1 = await makePersona(h.app, 'm1', '通用助手')
    const p2 = await makePersona(h.app, 'm2', '企业微信助手')
    const roomId = await openRoom(h.app, [p1.personaId, p2.personaId])

    const result = (h.invoker as any).delegateTask(
      h.repos.rooms.get(roomId)!,
      p1.personaId,
      '企业微信助手',
      '把企业微信通讯录导出成 CSV，放在工作区根目录',
      0,
    )
    expect(result.isError).toBe(false)

    await waitFor(async () => {
      const ms = await listMessages(h.app, roomId)
      return ms.some((m) => m.personaId === p2.personaId && m.status === 'done')
    })
    // 只叫了被转派者，转派者自己不会被额外触发
    expect(modelCallCount(h.captured, 'm2')).toBe(1)
    expect(modelCallCount(h.captured, 'm1')).toBe(0)
    const body = h.captured.find((b) => b.model === 'm2')!.raw
    expect(body).toContain('本轮的独立任务')
    expect(body).toContain('把企业微信通讯录导出成 CSV')
  })

  test('不在席返回拉人指引；转给自己与超出转派层数直接拒绝', async () => {
    const h = await setup({ m1: '好', m2: '好' })
    const p1 = await makePersona(h.app, 'm1', '通用助手')
    const p2 = await makePersona(h.app, 'm2', '企业微信助手')
    const roomId = await openRoom(h.app, [p1.personaId])
    const room = h.repos.rooms.get(roomId)!
    const delegate = (target: string, depth = 0) =>
      (h.invoker as any).delegateTask(room, p1.personaId, target, '导出通讯录', depth)

    const away = delegate('企业微信助手')
    expect(away.isError).toBe(false)
    expect(away.text).toContain('room.addPersona')
    expect(away.text).toContain(p2.personaId)
    expect(h.captured).toHaveLength(0)

    expect(delegate('通用助手').isError).toBe(true)
    expect(delegate('企业微信助手', 2).isError).toBe(true)
  })
})
