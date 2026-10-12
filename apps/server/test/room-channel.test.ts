import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCipher } from '@zebby/model-gateway'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { createApp } from '../src/app.js'
import { ensureDefaults } from '../src/domain.js'
import { RoomHub } from '../src/ws/room-channel.js'
import { asAuthedApp, seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

/** 当前用例的 WS 会话 cookie 头，setup 时刷新 */
let wsCookie = ''

interface WsClient {
  ws: WebSocket
  events: any[]
  closed: Promise<{ code: number }>
}

async function waitFor<T>(
  events: any[],
  predicate: (e: any) => boolean,
  timeoutMs = 2000,
): Promise<T> {
  const start = Date.now()
  for (;;) {
    const hit = events.find(predicate)
    if (hit) return hit as T
    if (Date.now() - start > timeoutMs) throw new Error('等待 WS 事件超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function connect(port: number, roomId: string): WsClient {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/room/${roomId}`, {
    headers: { cookie: wsCookie },
  })
  const events: any[] = []
  ws.addEventListener('message', (e) => events.push(JSON.parse(e.data as string)))
  const closed = new Promise<{ code: number }>((resolve) => {
    ws.addEventListener('close', (ev) => resolve({ code: ev.code }))
  })
  return { ws, events, closed }
}

/** 等连接 open */
function waitOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return Promise.resolve()
  return new Promise((resolve) => ws.addEventListener('open', () => resolve(), { once: true }))
}

describe('房间 WS 频道', () => {
  let opened: OpenedDatabase | null = null
  let dbPath = ''
  let server: { port: number | undefined; stop: (closeActive?: boolean) => void } | null = null
  let hub: RoomHub
  let app: ReturnType<typeof createApp>
  let port: number

  async function setup() {
    dbPath = join(tmpdir(), `zebby-ws-${randomUUID()}.db`)
    opened = openDatabase({ path: dbPath })
    const repos = createRepositories(opened.db)
    const cipher = createCipher(Buffer.from('k'.repeat(32)))
    hub = new RoomHub(repos)
    app = createApp({ repos, cipher, avatarsDir: tmpdir(), manager: hub.manager })
    ensureDefaults(repos)
    const token = seedAccountSession(repos)
    wsCookie = sessionCookieHeader(token)
    app = asAuthedApp(app, token)

    const room = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '频道室' }),
    })
    const body = (await room.json()) as any
    const roomId = body.room.id

    server = Bun.serve({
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
    port = server.port!
    return { roomId, repos }
  }

  afterEach(async () => {
    server?.stop(true)
    server = null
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

  test('hello 后收到 snapshot（房间/席位/历史消息）', async () => {
    const { roomId } = await setup()
    // 先有一条真人消息，snapshot 消息列表应含它
    await app.request(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '开场白' }),
    })
    const client = connect(port, roomId)
    await waitOpen(client.ws)
    client.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))

    const snap = await waitFor<any>(client.events, (e) => e.event === 'snapshot')
    expect(snap.payload.room.id).toBe(roomId)
    expect(snap.payload.room.status).toBe('open')
    expect(snap.payload.members.length).toBeGreaterThanOrEqual(1)
    expect(snap.payload.messages.map((m: any) => m.payload.text)).toContain('开场白')
    client.ws.close()
  })

  test('房间不存在 → 握手直接 404 拒绝（WS 与 REST 同口径）', async () => {
    await setup()
    const client = connect(port, 'no-such-room')
    const opened = await Promise.race([
      waitOpen(client.ws).then(() => true),
      new Promise<boolean>((resolve) =>
        client.ws.addEventListener('error', () => resolve(false), { once: true }),
      ),
      new Promise<boolean>((_, rej) =>
        setTimeout(() => rej(new Error('握手既未成功也未报错')), 2000),
      ),
    ])
    expect(opened).toBe(false)
  })

  test('eventId 单调；lastEventId 命中事件窗 → replay，过期 → snapshot', async () => {
    const { roomId } = await setup()
    const a = connect(port, roomId)
    await waitOpen(a.ws)
    a.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor(a.events, (e) => e.event === 'snapshot')

    // 领域侧产生一个可回放事件
    hub.sinkFor(roomId).emit('queue', { speak: [], hands: [] })
    const queueEvent = await waitFor<any>(a.events, (e) => e.event === 'queue')
    expect(queueEvent.eventId).toBeGreaterThan(0)

    // 新连接带最新 eventId：只收增量，不发 snapshot
    const b = connect(port, roomId)
    await waitOpen(b.ws)
    b.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now(), lastEventId: queueEvent.eventId }))
    // 等一拍让服务端处理
    await new Promise((r) => setTimeout(r, 100))
    expect(b.events.some((e) => e.event === 'snapshot')).toBe(false)
    expect(b.events.some((e) => e.event === 'replay')).toBe(true)

    // 过期 eventId → snapshot 兜底
    const c = connect(port, roomId)
    await waitOpen(c.ws)
    c.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now(), lastEventId: 0 }))
    await waitFor(c.events, (e) => e.event === 'snapshot')
    a.ws.close()
    b.ws.close()
    c.ws.close()
  })

  test('typing 指令 → 其他在连客户端收到 presence(typing)', async () => {
    const { roomId } = await setup()
    const watcher = connect(port, roomId)
    await waitOpen(watcher.ws)
    watcher.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor(watcher.events, (e) => e.event === 'snapshot')

    const typer = connect(port, roomId)
    await waitOpen(typer.ws)
    typer.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor(typer.events, (e) => e.event === 'snapshot')
    typer.ws.send(JSON.stringify({ op: 'typing', state: true }))

    const presence = await waitFor<any>(
      watcher.events,
      (e) => e.event === 'presence' && e.payload.status === 'typing',
    )
    expect(presence.payload.memberKind).toBe('human')
    watcher.ws.close()
    typer.ws.close()
  })

  test('真人消息 POST 后 typing 让路标记清除（presence 回到 online）', async () => {
    const { roomId } = await setup()
    const watcher = connect(port, roomId)
    await waitOpen(watcher.ws)
    watcher.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor(watcher.events, (e) => e.event === 'snapshot')

    const typer = connect(port, roomId)
    await waitOpen(typer.ws)
    typer.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor(typer.events, (e) => e.event === 'snapshot')

    typer.ws.send(JSON.stringify({ op: 'typing', state: true }))
    const typing = await waitFor<any>(
      watcher.events,
      (e) => e.event === 'presence' && e.payload.status === 'typing',
    )
    const typingAt = watcher.events.indexOf(typing)

    await app.request(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '说完了' }),
    })
    const backOnline = await waitFor<any>(
      watcher.events,
      (e) =>
        watcher.events.indexOf(e) > typingAt &&
        e.event === 'presence' &&
        e.payload.status === 'online',
    )
    expect(backOnline.payload.memberKind).toBe('human')
    watcher.ws.close()
    typer.ws.close()
  })

  test('REST 关闭房间 → 进行中 invoke 真中止且广播 room.updated(closed)', async () => {
    const { roomId } = await setup()
    const client = connect(port, roomId)
    await waitOpen(client.ws)
    client.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor(client.events, (e) => e.event === 'snapshot')

    const session = hub.manager.getOrCreate(roomId)!
    const controller = new AbortController()
    session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller, messageIds: ['m1'] })

    const res = await app.request(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'closed' }),
    })
    expect(res.status).toBe(200)
    expect(controller.signal.aborted).toBe(true)

    const updated = await waitFor<any>(
      client.events,
      (e) => e.event === 'room.updated' && e.payload.room.status === 'closed',
    )
    expect(updated.payload.room.id).toBe(roomId)
    client.ws.close()
  })

  test('hello → 入会贴条/在线 presence；正常关闭 → 审计落 join+leave 且席位离线', async () => {
    const { roomId, repos } = await setup()
    const watcher = connect(port, roomId)
    await waitOpen(watcher.ws)
    watcher.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))

    const online = await waitFor<any>(
      watcher.events,
      (e) => e.event === 'presence' && e.payload.status === 'online',
    )
    const batch = await waitFor<any>(watcher.events, (e) => e.event === 'room.event.batch')
    expect(batch.payload.joins.map((m: any) => m.memberId)).toContain(online.payload.memberId)
    expect(batch.payload.leaves).toEqual([])

    watcher.ws.close()
    await new Promise((r) => setTimeout(r, 80))

    expect(repos.eventLogs.listByRoom(roomId).map((e) => e.kind)).toEqual([
      'member.join',
      'member.leave',
    ])
    const human = repos.roomMembers
      .listByRoom(roomId)
      .find((m) => m.userId === 'local')
    expect(human?.online).toBe(false)
  })

  test('同席位多连接：只关一个不触发离席，全部断开才离席', async () => {
    const { roomId, repos } = await setup()
    const a = connect(port, roomId)
    await waitOpen(a.ws)
    a.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor<any>(a.events, (e) => e.event === 'snapshot')
    await waitFor<any>(a.events, (e) => e.event === 'room.event.batch')

    const b = connect(port, roomId)
    await waitOpen(b.ws)
    b.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor<any>(b.events, (e) => e.event === 'snapshot')
    await new Promise((r) => setTimeout(r, 50))

    // b 断开（1000 正常关闭），但 a 仍在 → a 不应收到 offline/退会贴条
    const beforeA = a.events.length
    b.ws.close()
    await new Promise((r) => setTimeout(r, 80))
    const newEvents = a.events.slice(beforeA)
    expect(newEvents.some((e) => e.event === 'presence')).toBe(false)
    expect(newEvents.some((e) => e.event === 'room.event.batch')).toBe(false)

    // a 也断开后无其他观察者，直接校验持久态为离线
    a.ws.close()
    await new Promise((r) => setTimeout(r, 80))
    const human = repos.roomMembers.listByRoom(roomId).find((m) => m.userId === 'local')
    expect(human?.online).toBe(false)
  })

  test('raise_hand / lower_hand → queue 事件顺序可见', async () => {
    const { roomId } = await setup()
    const a = connect(port, roomId)
    await waitOpen(a.ws)
    a.ws.send(JSON.stringify({ op: 'hello', clientTs: Date.now() }))
    await waitFor<any>(a.events, (e) => e.event === 'snapshot')

    a.ws.send(JSON.stringify({ op: 'raise_hand' }))
    const raised = await waitFor<any>(
      a.events,
      (e) => e.event === 'queue' && e.payload.hands.length === 1,
    )
    const memberId = raised.payload.hands[0]

    a.ws.send(JSON.stringify({ op: 'lower_hand' }))
    const lowered = await waitFor<any>(
      a.events,
      (e) => e.event === 'queue' && e.payload.hands.length === 0,
    )
    expect(lowered.eventId).toBeGreaterThan(raised.eventId)
    expect(memberId).toBeTruthy()
    a.ws.close()
  })

  test('非法 JSON → error 事件；hello 前发指令 → 1002 关闭', async () => {
    const { roomId } = await setup()

    const bad = connect(port, roomId)
    await waitOpen(bad.ws)
    bad.ws.send('{not-json')
    const err = await waitFor<any>(bad.events, (e) => e.event === 'error')
    expect(err.payload.error.code).toBe('bad_request')
    bad.ws.close()

    const early = connect(port, roomId)
    await waitOpen(early.ws)
    early.ws.send(JSON.stringify({ op: 'typing', state: true }))
    const { code } = await Promise.race([
      early.closed,
      new Promise<{ code: number }>((_, rej) => setTimeout(() => rej(new Error('未关闭')), 2000)),
    ])
    expect(code).toBe(1002)
  })
})
