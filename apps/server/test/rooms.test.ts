import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createRepositories,
  openDatabase,
  searchRoomMessages,
  type OpenedDatabase,
} from '@zebby/db'
import { createCipher, type SecretCipher } from '@zebby/model-gateway'
import { createApp } from '../src/app.js'
import { ensureDefaults } from '../src/domain.js'
import { RoomHub } from '../src/ws/room-channel.js'
import { SummaryService } from '../src/speech/summarize.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): {
  app: ReturnType<typeof createApp>
  raw: OpenedDatabase['raw']
  repos: ReturnType<typeof createRepositories>
} {
  dbPath = join(tmpdir(), `zebby-rooms-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher: SecretCipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const summarizer = new SummaryService(repos, cipher, hub)
  const app = createApp({
    repos,
    cipher,
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    manager: hub.manager,
    summarizer,
  })
  ensureDefaults(repos)
  return { app: asAuthedApp(app, seedAccountSession(repos)), raw: opened.raw, repos }
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟释放：清理失败不影响结论
    }
  }
})

async function createPersona(
  app: ReturnType<typeof createApp>,
  name = `点点-${randomUUID().slice(0, 8)}`,
): Promise<{ personaId: string }> {
  const cfgRes = await app.request('/api/model-configs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '本地配置',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:9',
      modelName: 'm',
    }),
  })
  const cfg: any = await cfgRes.json()
  const pRes = await app.request('/api/personas', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelConfigId: cfg.id, name }),
  })
  const persona: any = await pRes.json()
  return { personaId: persona.id as string }
}

interface SeedUsageOptions {
  createdAt: number
  tokensIn: number
  tokensOut: number
  cost: number
  /** null = 停在 streaming，不落账 */
  status?: 'done' | 'aborted' | null
  estimated?: boolean
}

/** 直接落一条带用量的分身发言，供成本看板断言使用 */
function seedUsage(
  repos: ReturnType<typeof createRepositories>,
  roomId: string,
  personaId: string,
  modelConfigId: string,
  opts: SeedUsageOptions,
) {
  const row = repos.messages.create({
    roomId,
    senderKind: 'persona',
    senderId: personaId,
    personaId,
    modelConfigId,
    type: 'text',
    payloadJson: JSON.stringify({ type: 'text', text: 'usage' }),
    status: 'streaming',
    createdAt: new Date(opts.createdAt),
  })
  if (opts.status === null) return row
  return repos.messages.finish(row.id, {
    status: opts.status ?? 'done',
    tokensIn: opts.tokensIn,
    tokensOut: opts.tokensOut,
    cost: opts.cost,
    ...(opts.estimated ? { costEstimated: true } : {}),
  })
}

describe('房间 REST', () => {
  test('创建房间：默认自由模式 + 本地真人自动入席', async () => {
    const { app } = setup()
    const res = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '  技术方案评审  ' }),
    })
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.room.title).toBe('技术方案评审')
    expect(body.room.mode).toBe('free')
    expect(body.room.status).toBe('open')
    expect(body.room.closedAt).toBeNull()
    expect(body.members).toHaveLength(1)
    expect(body.members[0]).toMatchObject({ memberKind: 'human', userId: 'local' })
  })

  test('携带分身创建：分身在席且费用归属其模型配置；重复 id 去重', async () => {
    const { app } = setup()
    const { personaId } = await createPersona(app)
    const res = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '双席', personaIds: [personaId, personaId] }),
    })
    const body: any = await res.json()
    expect(res.status).toBe(201)
    expect(body.members).toHaveLength(2)
    const seat = body.members.find((m: any) => m.memberKind === 'persona')
    expect(seat.personaId).toBe(personaId)
    // 席位 DTO 不外露费用归属列，归属正确性在仓储层测试断言
    expect('costOwnerRef' in seat).toBe(false)
  })

  test('入座不存在/已归档分身 → 400', async () => {
    const { app } = setup()
    const res = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x', personaIds: ['nope'] }),
    })
    expect(res.status).toBe(400)
    const body: any = await res.json()
    expect(body.error.messageKey).toBe('room.personaUnavailable')
  })

  test('建房后邀请分身入席；重复邀请返回 409', async () => {
    const { app } = setup()
    const { personaId } = await createPersona(app)
    const created: any = await (
      await app.request('/api/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '后补席位' }),
      })
    ).json()

    const invited = await app.request(`/api/rooms/${created.room.id}/personas`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ personaId }),
    })
    expect(invited.status).toBe(201)
    const invitedBody: any = await invited.json()
    expect(invitedBody.members).toHaveLength(2)
    const seat = invitedBody.members.find((m: any) => m.memberKind === 'persona')
    expect(seat).toMatchObject({ personaId, seatRole: null })

    const again = await app.request(`/api/rooms/${created.room.id}/personas`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ personaId }),
    })
    expect(again.status).toBe(409)
    const againBody: any = await again.json()
    expect(againBody.error.messageKey).toBe('room.personaAlreadySeated')
  })

  test('列表/详情/404', async () => {
    const { app } = setup()
    const created: any = await (
      await app.request('/api/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '一间房' }),
      })
    ).json()

    const list: any = await (await app.request('/api/rooms')).json()
    expect(list.rooms.some((r: any) => r.id === created.room.id)).toBe(true)
    expect(list.rooms[0].members).toBeUndefined() // 列表项不带席位

    const detail: any = await (
      await app.request(`/api/rooms/${created.room.id}`)
    ).json()
    expect(detail.members).toHaveLength(1)

    expect((await app.request('/api/rooms/nope')).status).toBe(404)
  })

  test('关闭单向流转：open→closed 成功，重复关闭 409', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '关闭测试')
    const res = await app.request(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'closed' }),
    })
    const body: any = await res.json()
    expect(res.status).toBe(200)
    expect(body.room.status).toBe('closed')
    expect(typeof body.room.closedAt).toBe('number')

    const again = await app.request(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'closed' }),
    })
    expect(again.status).toBe(409)
  })

  test('settings 口袋浅合并：后改标题不丢空闲策略，显式 null 生效', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '设置测试')
    await patchRoom(app, roomId, { settings: { idleCloseMinutes: 30 } })
    await patchRoom(app, roomId, { title: '新标题' })
    let detail: any = await (await app.request(`/api/rooms/${roomId}`)).json()
    expect(detail.room.title).toBe('新标题')
    expect(detail.room.settings.idleCloseMinutes).toBe(30)

    await patchRoom(app, roomId, { settings: { idleCloseMinutes: null } })
    detail = await (await app.request(`/api/rooms/${roomId}`)).json()
    expect(detail.room.settings.idleCloseMinutes).toBeNull()
  })

  test('会议房可携带轮次/预算/时长上限；close-criteria 返回客观状态', async () => {
    const { app } = setup()
    const res = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '有界会议',
        mode: 'meeting',
        maxRounds: 3,
        budgetTokens: 1000,
        budgetCost: 0.5,
        settings: { maxDurationMinutes: 45 },
      }),
    })
    expect(res.status).toBe(201)
    const body: any = await res.json()
    const roomId: string = body.room.id
    expect(body.room.maxRounds).toBe(3)
    expect(body.room.settings.maxDurationMinutes).toBe(45)

    const cc: any = await (await app.request(`/api/rooms/${roomId}/close-criteria`)).json()
    expect(cc.satisfied).toBe(false)
    expect(cc.reasons).toEqual([])
    expect(cc.rounds).toBe(0)
    expect(cc.maxRounds).toBe(3)
    expect(cc.budgetTokens).toBe(1000)
    expect(cc.maxDurationMs).toBe(45 * 60_000)
    expect(cc.taggingIncomplete).toBe(false)

    expect((await app.request('/api/rooms/nope/close-criteria')).status).toBe(404)
  })
})

describe('房间消息 REST', () => {
  test('发消息：落库 done、FTS 同事务可检索中文', async () => {
    const { app, raw } = setup()
    const roomId = await createRoom(app, '消息测试')
    const res = await postMessage(app, roomId, '这个方案的延迟需要再评审一次')
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body).toMatchObject({
      roomId,
      senderKind: 'human',
      type: 'text',
      status: 'done',
    })
    expect(body.payload.text).toContain('延迟')

    // 消息写入与 FTS 索引同事务：中文按字建索引后可命中本条
    const hits = searchRoomMessages(raw, roomId, '评审')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.messageId).toBe(body.id)
  })

  test('引用他室消息 → 400；同室引用 → quote 类型且摘录由服务端截取', async () => {
    const { app } = setup()
    const roomA = await createRoom(app, 'A')
    const roomB = await createRoom(app, 'B')
    const aMsg: any = await (await postMessage(app, roomA, '来自 A 室的原话')).json()

    const cross = await postMessage(app, roomB, '引用', [aMsg.id])
    expect(cross.status).toBe(400)
    expect((await cross.json() as any).error.messageKey).toBe('room.refInvalid')

    const ok = await postMessage(app, roomA, '回应', [aMsg.id])
    expect(ok.status).toBe(201)
    const body: any = await ok.json()
    expect(body.type).toBe('quote')
    expect(body.payload.refs[0]).toMatchObject({
      messageId: aMsg.id,
      excerpt: '来自 A 室的原话',
    })
  })

  test('回复线程：root 自动推导、回复的回复挂同一根、错根/他室拒绝', async () => {
    const { app } = setup()
    const roomA = await createRoom(app, '线程室')
    const roomB = await createRoom(app, '别室')
    const rootMsg: any = await (await postMessage(app, roomA, '根话题')).json()
    const foreign: any = await (await postMessage(app, roomB, '别室话题')).json()

    // 回复他室消息 → 400
    expect((await replyMessage(app, roomA, '挂他室', { replyToId: foreign.id })).status).toBe(400)

    // 首条回复：只给 replyToId，root 由服务端补成根消息
    const r1 = await replyMessage(app, roomA, '第一层回复', { replyToId: rootMsg.id })
    expect(r1.status).toBe(201)
    const r1Body: any = await r1.json()
    expect(r1Body.threadRootId).toBe(rootMsg.id)
    expect(r1Body.replyToId).toBe(rootMsg.id)

    // 回复一条回复：root 仍指向最初的根
    const r2 = await replyMessage(app, roomA, '第二层回复', { replyToId: r1Body.id })
    const r2Body: any = await (await r2).json()
    expect(r2Body.threadRootId).toBe(rootMsg.id)
    expect(r2Body.replyToId).toBe(r1Body.id)

    // 显式 threadRootId 与推导不一致 → 400
    const mismatch = await replyMessage(app, roomA, '错根', {
      replyToId: r1Body.id,
      threadRootId: foreign.id,
    })
    expect(mismatch.status).toBe(400)
    expect((await mismatch.json() as any).error.messageKey).toBe('room.threadInvalid')
  })

  test('线程接口：取根与全部正序回复，他室 404', async () => {
    const { app } = setup()
    const roomA = await createRoom(app, '线程室')
    const roomB = await createRoom(app, '别室')
    const rootMsg: any = await (await postMessage(app, roomA, '根话题')).json()
    await replyMessage(app, roomA, '回一', { replyToId: rootMsg.id })
    const r2 = await replyMessage(app, roomA, '回二', { replyToId: rootMsg.id })
    const r2Body: any = await (await r2).json()

    const res = await app.request(`/api/rooms/${roomA}/threads/${rootMsg.id}`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.root.id).toBe(rootMsg.id)
    expect(body.replies.map((m: any) => m.payload.text)).toEqual(['回一', '回二'])

    // 用回复 id 查询也能归位到根
    const viaReply: any = await (
      await app.request(`/api/rooms/${roomA}/threads/${r2Body.id}`)
    ).json()
    expect(viaReply.root.id).toBe(rootMsg.id)
    expect(viaReply.replies).toHaveLength(2)

    const cross = await app.request(`/api/rooms/${roomB}/threads/${rootMsg.id}`)
    expect(cross.status).toBe(404)
  })

  test('游标分页：limit=2 取最近两页，nextBefore 逐页变 null', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '分页')
    const ids: string[] = []
    for (const word of ['第一条', '第二条', '第三条']) {
      const body: any = await (await postMessage(app, roomId, word)).json()
      ids.push(body.id)
    }

    const page1: any = await (
      await app.request(`/api/rooms/${roomId}/messages?limit=2`)
    ).json()
    expect(page1.messages.map((m: any) => m.payload.text)).toEqual(['第二条', '第三条'])
    expect(page1.nextBefore).toBe(ids[1])

    const page2: any = await (
      await app.request(
        `/api/rooms/${roomId}/messages?before=${encodeURIComponent(page1.nextBefore)}&limit=2`,
      )
    ).json()
    expect(page2.messages.map((m: any) => m.payload.text)).toEqual(['第一条'])
    expect(page2.nextBefore).toBeNull()
  })

  test('房间关闭后拒绝发消息 → 409', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '关闭发言')
    await patchRoom(app, roomId, { status: 'closed' })
    const res = await postMessage(app, roomId, '还能说吗')
    expect(res.status).toBe(409)
    expect((await res.json() as any).error.messageKey).toBe('room.notOpen')
  })

  test('空消息/超长消息 → 400', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '校验')
    expect((await postMessage(app, roomId, '   ')).status).toBe(400)
    expect((await postMessage(app, roomId, 'x'.repeat(20_001))).status).toBe(400)
  })
})

describe('房间消息搜索 REST', () => {
  test('中文关键词命中并返回含关键词的片段', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '搜索室')
    const hit: any = await (await postMessage(app, roomId, '这个方案的延迟需要再评审一次')).json()
    await postMessage(app, roomId, '部署流程与回滚策略')

    const res = await app.request(`/api/rooms/${roomId}/search?q=${encodeURIComponent('评审')}`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.hits).toHaveLength(1)
    expect(body.hits[0].message.id).toBe(hit.id)
    expect(body.hits[0].message.payload.text).toContain('评审')
    expect(body.hits[0].snippet).toContain('评审')
  })

  test('仅返回本房间命中', async () => {
    const { app } = setup()
    const roomA = await createRoom(app, 'A 室')
    const roomB = await createRoom(app, 'B 室')
    const inA: any = await (await postMessage(app, roomA, 'A 室的珊瑚话题')).json()
    await postMessage(app, roomB, 'B 室的珊瑚话题')

    const body: any = await (
      await app.request(`/api/rooms/${roomA}/search?q=${encodeURIComponent('珊瑚')}`)
    ).json()
    expect(body.hits).toHaveLength(1)
    expect(body.hits[0].message.id).toBe(inA.id)
  })

  test('空/超长/越界参数 → 400；未知房间 → 404', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '搜索校验')
    const base = `/api/rooms/${roomId}/search`
    expect((await app.request(base)).status).toBe(400)
    expect((await app.request(`${base}?q=%20%20`)).status).toBe(400)
    expect((await app.request(`${base}?q=${'x'.repeat(201)}`)).status).toBe(400)
    expect((await app.request(`${base}?q=ok&limit=0`)).status).toBe(400)
    expect((await app.request('/api/rooms/nope/search?q=ok')).status).toBe(404)
  })

  test('上下文窗口包含目标消息并按插入序正序返回', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '上下文室')
    const ids: string[] = []
    for (const text of ['第一句', '第二句', '第三句', '第四句', '第五句']) {
      const row: any = await (await postMessage(app, roomId, text)).json()
      ids.push(row.id)
    }

    const res = await app.request(`/api/rooms/${roomId}/messages/${ids[2]}/context`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.messages.map((m: any) => m.id)).toEqual(ids)

    const roomB = await createRoom(app, '别室')
    expect(
      (await app.request(`/api/rooms/${roomB}/messages/${ids[2]}/context`)).status,
    ).toBe(404)
    expect((await app.request(`/api/rooms/${roomId}/messages/nope/context`)).status).toBe(404)
  })
})

describe('房间成本看板 REST', () => {
  test('空房间：零用量、未设预算', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '空看板')

    const body: any = await (await app.request(`/api/rooms/${roomId}/usage`)).json()
    expect(body.windowDays).toBe(30)
    expect(body.overall).toEqual({
      tokensIn: 0,
      tokensOut: 0,
      cost: 0,
      messages: 0,
      estimatedMessages: 0,
    })
    expect(body.window.messages).toBe(0)
    expect(body.byPersona).toEqual([])
    expect(body.byModel).toEqual([])
    expect(body.byDay).toEqual([])
    expect(body.budget).toEqual({
      budgetTokens: null,
      budgetCost: null,
      tokensRemaining: null,
      costRemaining: null,
    })

    await patchRoom(app, roomId, { budgetTokens: 1000, budgetCost: 1 })
    const funded: any = await (await app.request(`/api/rooms/${roomId}/usage`)).json()
    expect(funded.budget.tokensRemaining).toBe(1000)
    expect(funded.budget.costRemaining).toBe(1)
  })

  test('只算 done/aborted 的计费发言，按分身/模型/天分组', async () => {
    const { app, repos } = setup()
    const roomId = await createRoom(app, '看板聚合')
    const a = await createPersona(app, '甲')
    const b = await createPersona(app, '乙')
    const pa = repos.personas.get(a.personaId)!
    const pb = repos.personas.get(b.personaId)!
    const now = Date.now()

    seedUsage(repos, roomId, pa.id, pa.modelConfigId, {
      createdAt: now,
      tokensIn: 50,
      tokensOut: 20,
      cost: 0.004,
    })
    seedUsage(repos, roomId, pa.id, pa.modelConfigId, {
      createdAt: now,
      tokensIn: 10,
      tokensOut: 10,
      cost: 0.001,
    })
    seedUsage(repos, roomId, pb.id, pb.modelConfigId, {
      createdAt: now - 86_400_000,
      tokensIn: 20,
      tokensOut: 20,
      cost: 0.008,
      status: 'aborted',
    })
    // 流式未落账：不应进入任何统计
    seedUsage(repos, roomId, pb.id, pb.modelConfigId, {
      createdAt: now,
      tokensIn: 999,
      tokensOut: 999,
      cost: 9,
      status: null,
    })

    const res = await app.request(`/api/rooms/${roomId}/usage`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.windowDays).toBe(30)
    expect(body.overall.tokensIn).toBe(80)
    expect(body.overall.tokensOut).toBe(50)
    expect(body.overall.cost).toBeCloseTo(0.013)
    expect(body.overall.messages).toBe(3)
    expect(body.window).toEqual(body.overall)

    expect(body.byPersona).toHaveLength(2)
    expect(body.byPersona[0]).toMatchObject({
      key: pb.id,
      name: '乙',
      tokensIn: 20,
      tokensOut: 20,
      cost: 0.008,
      messages: 1,
    })
    expect(body.byPersona[1]).toMatchObject({ key: pa.id, name: '甲', tokensIn: 60, messages: 2 })
    expect(body.byPersona[1].cost).toBeCloseTo(0.005)

    expect(body.byModel).toHaveLength(2)
    expect(body.byModel[0].key).toBe(pb.modelConfigId)

    expect(body.byDay).toHaveLength(2)
    const dayTotals = body.byDay.reduce(
      (acc: { tokensIn: number; cost: number }, day: any) => ({
        tokensIn: acc.tokensIn + day.tokensIn,
        cost: acc.cost + day.cost,
      }),
      { tokensIn: 0, cost: 0 },
    )
    expect(dayTotals.tokensIn).toBe(80)
    expect(dayTotals.cost).toBeCloseTo(0.013)
    expect(body.byDay[0].date < body.byDay[1].date).toBe(true)

    const explicit: any = await (await app.request(`/api/rooms/${roomId}/usage?days=30`)).json()
    expect(explicit.window).toEqual(body.window)
  })

  test('时间窗只影响 window 与分组，不影响全房累计', async () => {
    const { app, repos } = setup()
    const roomId = await createRoom(app, '看板窗口')
    const p = await createPersona(app, '窗')
    const persona = repos.personas.get(p.personaId)!
    seedUsage(repos, roomId, persona.id, persona.modelConfigId, {
      createdAt: Date.now() - 40 * 86_400_000,
      tokensIn: 5,
      tokensOut: 5,
      cost: 0.01,
    })

    const week: any = await (await app.request(`/api/rooms/${roomId}/usage?days=7`)).json()
    expect(week.overall.messages).toBe(1)
    expect(week.window.messages).toBe(0)
    expect(week.byPersona).toEqual([])

    const quarter: any = await (await app.request(`/api/rooms/${roomId}/usage?days=90`)).json()
    expect(quarter.window.messages).toBe(1)
    expect(quarter.byPersona).toHaveLength(1)
  })

  test('预算触顶：余量取 0 不为负', async () => {
    const { app, repos } = setup()
    const roomId = await createRoom(app, '看板预算')
    const p = await createPersona(app, '顶')
    const persona = repos.personas.get(p.personaId)!
    await patchRoom(app, roomId, { budgetTokens: 10, budgetCost: 0.001 })
    seedUsage(repos, roomId, persona.id, persona.modelConfigId, {
      createdAt: Date.now(),
      tokensIn: 20,
      tokensOut: 20,
      cost: 0.01,
    })

    const body: any = await (await app.request(`/api/rooms/${roomId}/usage`)).json()
    expect(body.budget.tokensRemaining).toBe(0)
    expect(body.budget.costRemaining).toBe(0)
  })

  test('非法时间窗 → 400；未知房间 → 404', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '看板校验')
    const base = `/api/rooms/${roomId}/usage`
    expect((await app.request(`${base}?days=0`)).status).toBe(400)
    expect((await app.request(`${base}?days=366`)).status).toBe(400)
    expect((await app.request(`${base}?days=abc`)).status).toBe(400)
    expect((await app.request('/api/rooms/nope/usage')).status).toBe(404)
  })

  test('预估费用条数单独披露', async () => {
    const { app, repos } = setup()
    const roomId = await createRoom(app, '看板估算')
    const p = await createPersona(app, '估')
    const persona = repos.personas.get(p.personaId)!
    seedUsage(repos, roomId, persona.id, persona.modelConfigId, {
      createdAt: Date.now(),
      tokensIn: 3,
      tokensOut: 2,
      cost: 0.0001,
      estimated: true,
    })

    const body: any = await (await app.request(`/api/rooms/${roomId}/usage`)).json()
    expect(body.overall.messages).toBe(1)
    expect(body.overall.estimatedMessages).toBe(1)
  })
})

describe('会议待办 REST', () => {
  async function postBoardItem(app: ReturnType<typeof createApp>, roomId: string, body: unknown) {
    return app.request(`/api/rooms/${roomId}/board`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  test('创建事项：raisedBy 为本机成员；列表可读；指派校验', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '看板')

    // 指派给不存在的成员 → 400
    const badAssignee = await postBoardItem(app, roomId, {
      content: 'x',
      assigneeKind: 'account',
      assigneeRef: 'nope',
    })
    expect(badAssignee.status).toBe(400)

    // 指派给席位职能 → 成功
    const seatRes = await postBoardItem(app, roomId, {
      content: '主持人控场',
      assigneeKind: 'seat_role',
      assigneeRef: 'facilitator',
    })
    expect(seatRes.status).toBe(201)
    const seatItem: any = await seatRes.json()
    expect(seatItem.assigneeKind).toBe('seat_role')
    expect(seatItem.raisedBy).toBeTruthy()

    // 无指派普通事项
    const plainRes = await postBoardItem(app, roomId, { content: '补充预算数据' })
    expect(plainRes.status).toBe(201)
    const plainItem: any = await plainRes.json()
    expect(plainItem.status).toBe('pending')
    expect(plainItem.assigneeKind).toBeNull()

    const list: any = await (await app.request(`/api/rooms/${roomId}/board`)).json()
    expect(list.items).toHaveLength(2)
    expect(list.items[0].content).toBe('主持人控场')

    // kind/ref 只给一个 → 400
    const mismatched = await postBoardItem(app, roomId, { content: 'x', assigneeKind: 'account' })
    expect(mismatched.status).toBe(400)
  })

  test('更新事项：决定写 decidedAt；他室事项 404', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '看板')
    const otherId = await createRoom(app, '另一间')
    const created: any = await (
      await postBoardItem(app, roomId, { content: '待决议' })
    ).json()

    const patchRes = await app.request(`/api/rooms/${roomId}/board/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'in_progress' }),
    })
    expect(patchRes.status).toBe(200)
    expect((await patchRes.json() as any).status).toBe('in_progress')

    const decideRes = await app.request(`/api/rooms/${roomId}/board/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'decided', note: '会上拍板' }),
    })
    const decided: any = await decideRes.json()
    expect(decided.status).toBe('decided')
    expect(decided.decidedAt).toBeGreaterThan(0)

    // 已处理事项仍可回看，并带上处理人与处理时间
    const list: any = await (await app.request(`/api/rooms/${roomId}/board`)).json()
    expect(list.items).toHaveLength(1)
    expect(list.items[0].status).toBe('decided')
    expect(list.items[0].decidedBy).not.toBeNull()
    expect(list.items[0].decidedAt).toBeGreaterThan(0)

    // 重新打开：回到待办并清空 decidedAt
    const reopenRes = await app.request(`/api/rooms/${roomId}/board/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'pending' }),
    })
    const reopened: any = await reopenRes.json()
    expect(reopened.status).toBe('pending')
    expect(reopened.decidedAt).toBeNull()

    // 用他室路径访问同一事项 → 404
    const cross = await app.request(`/api/rooms/${otherId}/board/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note: 'x' }),
    })
    expect(cross.status).toBe(404)
  })

  test('关闭房间后不能新建事项 → 409', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '关')
    await patchRoom(app, roomId, { status: 'closed' })
    const res = await postBoardItem(app, roomId, { content: 'x' })
    expect(res.status).toBe(409)
  })
})

describe('发言钉住 REST', () => {
  test('钉住/取消返回最新消息态；他室消息 404', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '钉')
    const otherId = await createRoom(app, '另一间')
    const msg: any = await (await postMessage(app, roomId, '关键结论')).json()
    expect(msg.pinned).toBe(false)

    const pinRes = await app.request(
      `/api/rooms/${roomId}/messages/${msg.id}/pin`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pinned: true }),
      },
    )
    expect(pinRes.status).toBe(200)
    expect((await pinRes.json() as any).pinned).toBe(true)

    const unpinRes = await app.request(
      `/api/rooms/${roomId}/messages/${msg.id}/pin`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pinned: false }),
      },
    )
    expect((await unpinRes.json() as any).pinned).toBe(false)

    // 他室路径 → 404
    const cross = await app.request(`/api/rooms/${otherId}/messages/${msg.id}/pin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    })
    expect(cross.status).toBe(404)

    // 非法体 → 400
    const bad = await app.request(`/api/rooms/${roomId}/messages/${msg.id}/pin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(bad.status).toBe(400)
  })
})

describe('会议摘要 REST', () => {
  test('无摘要 current=null；房主 PUT 编辑立即生效并出版本；坏三段式 400', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '摘要')

    const empty: any = await (await app.request(`/api/rooms/${roomId}/summary`)).json()
    expect(empty.current).toBeNull()

    const edit = {
      body: {
        facts: ['事实 A'],
        disagreements: [{ party: '甲', claim: '观点一' }],
        openQuestions: ['问题一'],
      },
    }
    const putRes = await app.request(`/api/rooms/${roomId}/summary`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(edit),
    })
    expect(putRes.status).toBe(200)
    const saved: any = await putRes.json()
    expect(saved.version).toBe(1)
    expect(saved.source).toBe('manual')
    expect(saved.body.facts).toEqual(['事实 A'])
    expect(saved.createdBy).toBe('local')

    const after: any = await (await app.request(`/api/rooms/${roomId}/summary`)).json()
    expect(after.current.version).toBe(1)

    // 再编辑 → 新版本
    const put2 = await app.request(`/api/rooms/${roomId}/summary`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: { facts: ['事实 B'], disagreements: [], openQuestions: [] } }),
    })
    expect((await put2.json() as any).version).toBe(2)

    const bad = await app.request(`/api/rooms/${roomId}/summary`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: { facts: '不是数组' } }),
    })
    expect(bad.status).toBe(400)
  })

  test('无分身可执行压缩时手动 refresh → 503', async () => {
    const { app } = setup()
    const roomId = await createRoom(app, '摘要')
    const res = await app.request(`/api/rooms/${roomId}/summary/refresh`, { method: 'POST' })
    expect(res.status).toBe(503)
  })
})

describe('会议职能席位 REST', () => {
  async function createMeeting(
    app: ReturnType<typeof createApp>,
    seatRoles?: Record<string, string | null>,
    personaIds?: string[],
  ): Promise<{ roomId: string; members: any[] }> {
    const res = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '会议房',
        mode: 'meeting',
        personaIds,
        ...(seatRoles ? { seatRoles } : {}),
      }),
    })
    const body: any = await res.json()
    return { roomId: body.room.id, members: body.members }
  }

  const patchSeat = (app: ReturnType<typeof createApp>, roomId: string, memberId: string, seatRole: string | null) =>
    app.request(`/api/rooms/${roomId}/members/${memberId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seatRole }),
    })

  test('创建会议房带席位：成员 seatRole 落库，房间职能开关与主持人指针同步', async () => {
    const { app } = setup()
    const a = await createPersona(app, '阿主')
    const b = await createPersona(app, '阿书')
    const c = await createPersona(app, '阿草')
    const { roomId, members } = await createMeeting(
      app,
      { facilitator: a.personaId, clerk: b.personaId, draftsperson: c.personaId },
      [a.personaId, b.personaId, c.personaId],
    )
    const seatOf = (pid: string) => members.find((m) => m.personaId === pid)?.seatRole
    expect(seatOf(a.personaId)).toBe('facilitator')
    expect(seatOf(b.personaId)).toBe('clerk')
    expect(seatOf(c.personaId)).toBe('draftsperson')

    const detail: any = await (await app.request(`/api/rooms/${roomId}`)).json()
    expect(detail.room.enabledFacilitator).toBe(true)
    expect(detail.room.enabledClerk).toBe(true)
    expect(detail.room.enabledDraftsperson).toBe(true)
    expect(detail.room.facilitatorPersonaId).toBe(a.personaId)
  })

  test('同一分身占两个席位 → 400；指派未入座分身 → 400', async () => {
    const { app } = setup()
    const a = await createPersona(app, '阿主')
    const b = await createPersona(app, '阿书')

    const conflict = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '冲突房',
        mode: 'meeting',
        personaIds: [a.personaId],
        seatRoles: { facilitator: a.personaId, clerk: a.personaId },
      }),
    })
    expect(conflict.status).toBe(400)
    expect((await conflict.json() as any).error.code).toBe('seat_persona_conflict')

    const notSeated = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '空席位房',
        mode: 'meeting',
        personaIds: [a.personaId],
        seatRoles: { facilitator: b.personaId },
      }),
    })
    expect(notSeated.status).toBe(400)
    expect((await notSeated.json() as any).error.code).toBe('seat_persona_not_seated')
  })

  test('自由房带 seatRoles 不生效（全部无席位）', async () => {
    const { app } = setup()
    const a = await createPersona(app, '阿闲')
    const res = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '自由房',
        mode: 'free',
        personaIds: [a.personaId],
        seatRoles: { facilitator: a.personaId },
      }),
    })
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.room.mode).toBe('free')
    expect(body.members.find((m: any) => m.personaId === a.personaId).seatRole).toBeNull()
    expect(body.room.enabledFacilitator).toBe(false)
  })

  test('PATCH 改派：同席唯一自动卸任前任；分身可改任；卸任 null 生效', async () => {
    const { app } = setup()
    const a = await createPersona(app, '阿主')
    const b = await createPersona(app, '阿二')
    const { roomId, members } = await createMeeting(
      app,
      { facilitator: a.personaId },
      [a.personaId, b.personaId],
    )
    const memberA = members.find((m: any) => m.personaId === a.personaId)
    const memberB = members.find((m: any) => m.personaId === b.personaId)

    // B 改派为主持人 → A 自动卸任
    const r1 = await patchSeat(app, roomId, memberB.id, 'facilitator')
    expect(r1.status).toBe(200)
    let detail: any = await (await app.request(`/api/rooms/${roomId}`)).json()
    expect(detail.members.find((m: any) => m.id === memberB.id).seatRole).toBe('facilitator')
    expect(detail.members.find((m: any) => m.id === memberA.id).seatRole).toBeNull()

    // B 从主持人改任书记：主持人席位空出，书记为 B
    expect((await patchSeat(app, roomId, memberB.id, 'clerk')).status).toBe(200)
    detail = await (await app.request(`/api/rooms/${roomId}`)).json()
    expect(detail.members.find((m: any) => m.id === memberB.id).seatRole).toBe('clerk')
    expect(detail.room.enabledFacilitator).toBe(false)
    expect(detail.room.enabledClerk).toBe(true)

    // 卸任
    expect((await patchSeat(app, roomId, memberB.id, null)).status).toBe(200)
    detail = await (await app.request(`/api/rooms/${roomId}`)).json()
    expect(detail.members.find((m: any) => m.id === memberB.id).seatRole).toBeNull()
    expect(detail.room.enabledClerk).toBe(false)
  })

  test('PATCH 边界：自由房 409、真人成员 400、不存在成员 404、坏载荷 400', async () => {
    const { app } = setup()
    const a = await createPersona(app, '阿会')
    const meeting = await createMeeting(app, { facilitator: a.personaId }, [a.personaId])
    const freeId = await createRoom(app, '自由房')
    const freeDetail: any = await (await app.request(`/api/rooms/${freeId}`)).json()
    const humanInFree = freeDetail.members.find((m: any) => m.memberKind === 'human')
    const meetingDetail: any = await (
      await app.request(`/api/rooms/${meeting.roomId}`)
    ).json()
    const humanInMeeting = meetingDetail.members.find((m: any) => m.memberKind === 'human')

    const inFree = await patchSeat(app, freeId, humanInFree.id, 'facilitator')
    expect(inFree.status).toBe(409)

    const onHuman = await patchSeat(app, meeting.roomId, humanInMeeting.id, 'facilitator')
    expect(onHuman.status).toBe(400)

    const missing = await patchSeat(app, meeting.roomId, 'nope', 'clerk')
    expect(missing.status).toBe(404)

    const personaMember = meeting.members.find((m: any) => m.personaId === a.personaId)
    const bad = await app.request(
      `/api/rooms/${meeting.roomId}/members/${personaMember.id}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seatRole: 'king' }),
      },
    )
    expect(bad.status).toBe(400)
  })
})

/* --------------------------------- 夹具辅助 --------------------------------- */

async function createRoom(app: ReturnType<typeof createApp>, title: string): Promise<string> {
  const body: any = await (
    await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    })
  ).json()
  return body.room.id
}

async function patchRoom(app: ReturnType<typeof createApp>, roomId: string, patch: unknown): Promise<Response> {
  return app.request(`/api/rooms/${roomId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

async function postMessage(
  app: ReturnType<typeof createApp>,
  roomId: string,
  text: string,
  refs?: string[],
): Promise<Response> {
  return app.request(`/api/rooms/${roomId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text,
      ...(refs ? { refs: refs.map((id) => ({ messageId: id })) } : {}),
    }),
  })
}

async function replyMessage(
  app: ReturnType<typeof createApp>,
  roomId: string,
  text: string,
  extra: { replyToId?: string; threadRootId?: string | null },
): Promise<Response> {
  return app.request(`/api/rooms/${roomId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, ...extra }),
  })
}
