import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import {
  RoomSession,
  RoomSessionManager,
  type RoomEventSink,
} from '../src/session/room-session.js'
import type { BroadcastEvent } from '@zebby/shared'

function recordingSink(): RoomEventSink & { events: BroadcastEvent[] } {
  const events: BroadcastEvent[] = []
  return {
    events,
    emit(event, payload) {
      events.push({ eventId: events.length + 1, event, payload } as BroadcastEvent)
    },
  }
}

describe('RoomSession', () => {
  test('register/abort：真中止透传到 AbortController，随后摘除', () => {
    const sink = recordingSink()
    const session = RoomSession.restore('r1', sink, false)
    const controller = new AbortController()
    let aborted = false
    controller.signal.addEventListener('abort', () => {
      aborted = true
    })

    expect(
      session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller }),
    ).toBe(true)
    expect(session.hasActiveInvokes()).toBe(true)

    const hit = session.abortInvoke('i1')
    expect(hit?.invokeId).toBe('i1')
    expect(hit?.messageIds).toEqual([])
    expect(aborted).toBe(true)
    expect(session.getInvoke('i1')).toBeUndefined()
    expect(session.abortInvoke('i1')).toBeNull()
  })

  test('abortAll：中止全部并回报半截消息 id；队列事件随之播报', () => {
    const sink = recordingSink()
    const session = RoomSession.restore('r1', sink, false)
    const c1 = new AbortController()
    const c2 = new AbortController()
    session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller: c1, messageIds: ['m1'] })
    session.registerInvoke({ invokeId: 'i2', personaId: 'p2', controller: c2, messageIds: ['m2'] })

    const aborted = session.abortAll()
    expect(aborted.map((i) => i.invokeId).sort()).toEqual(['i1', 'i2'])
    expect(c1.signal.aborted && c2.signal.aborted).toBe(true)
    expect(session.activeInvokeIds()).toHaveLength(0)
    expect(sink.events.some((e) => e.event === 'queue')).toBe(true)
  })

  test('closed 会话拒绝登记新 invoke', () => {
    const sink = recordingSink()
    const session = RoomSession.restore('r1', sink, true)
    expect(session.isOpen()).toBe(false)
    expect(
      session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller: new AbortController() }),
    ).toBe(false)
  })

  test('close：置关闭态并中止进行中生成', () => {
    const sink = recordingSink()
    const session = RoomSession.restore('r1', sink, false)
    const controller = new AbortController()
    session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller })
    session.close()
    expect(session.isOpen()).toBe(false)
    expect(controller.signal.aborted).toBe(true)
  })

  test('typing 让路：状态变化才广播 presence；任意真人输入时让路', () => {
    const sink = recordingSink()
    const session = RoomSession.restore('r1', sink, false)
    expect(session.anyHumanTyping()).toBe(false)
    expect(session.setTyping('local', true)).toBe(true)
    expect(session.setTyping('local', true)).toBe(false) // 重复不广播
    expect(session.anyHumanTyping()).toBe(true)
    const presence = sink.events.filter((e) => e.event === 'presence')
    expect(presence).toHaveLength(1)
    expect(presence[0]).toMatchObject({ event: 'presence', payload: { status: 'typing' } })
    session.setTyping('local', false)
    expect(session.anyHumanTyping()).toBe(false)
  })

  test('队列：进行中分身按登记序进入 speak；举手/放手/发言清手广播 hands', () => {
    const sink = recordingSink()
    const session = RoomSession.restore('r1', sink, false)
    const c1 = new AbortController()
    const c2 = new AbortController()
    session.registerInvoke({ invokeId: 'i1', personaId: 'pA', controller: c1 })
    session.registerInvoke({ invokeId: 'i2', personaId: 'pB', controller: c2 })
    const q1 = sink.events.at(-1)
    expect(q1).toMatchObject({ event: 'queue', payload: { speak: ['pA', 'pB'], hands: [] } })

    session.raiseHand('m1')
    session.raiseHand('m1') // 重复举手不重复入队
    expect(sink.events.at(-1)).toMatchObject({
      event: 'queue',
      payload: { speak: ['pA', 'pB'], hands: ['m1'] },
    })

    session.unregisterInvoke('i1')
    expect(sink.events.at(-1)).toMatchObject({
      event: 'queue',
      payload: { speak: ['pB'], hands: ['m1'] },
    })

    // 真人发言后清手
    session.clearHand('m1')
    expect(sink.events.at(-1)).toMatchObject({ event: 'queue', payload: { speak: ['pB'], hands: [] } })
    expect(session.handRaised('m1')).toBe(false)
    session.unregisterInvoke('i2')
  })
})

describe('RoomSessionManager', () => {
  let opened: OpenedDatabase | null = null
  let dbPath = ''

  afterEach(() => {
    opened?.close()
    opened = null
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true })
      } catch {
        // Windows 句柄延迟：忽略
      }
    }
  })

  function setup() {
    dbPath = join(tmpdir(), `zebby-sess-${randomUUID()}.db`)
    opened = openDatabase({ path: dbPath })
    const repos = createRepositories(opened.db)
    const sinks = new Map<string, ReturnType<typeof recordingSink>>()
    const manager = new RoomSessionManager(repos, (roomId) => {
      const sink = recordingSink()
      sinks.set(roomId, sink)
      return sink
    })
    const ws = repos.workspaces.create({ name: '本地' })
    const room = repos.rooms.create({
      workspaceId: ws.id,
      title: '室',
      mode: 'free',
      createdBy: 'local',
    })
    return { repos, manager, sinks, roomId: room.id }
  }

  test('房间不存在 → null；会话缓存复用', () => {
    const { manager, roomId } = setup()
    expect(manager.getOrCreate('nope')).toBeNull()
    const a = manager.getOrCreate(roomId)
    const b = manager.getOrCreate(roomId)
    expect(a).not.toBeNull()
    expect(a).toBe(b)
  })

  test('closeRoom：持久状态流转且进行中 invoke 被真中止；二次关闭返回 null', () => {
    const { repos, manager, roomId } = setup()
    const session = manager.getOrCreate(roomId)!
    const controller = new AbortController()
    session.registerInvoke({
      invokeId: 'i1',
      personaId: 'p1',
      controller,
      messageIds: ['m1'],
    })

    const closed = manager.closeRoom(roomId)
    expect(closed).not.toBeNull()
    expect(controller.signal.aborted).toBe(true)
    expect(repos.rooms.get(roomId)?.status).toBe('closed')
    // 关闭后会话拒绝新生成
    expect(
      session.registerInvoke({ invokeId: 'i2', personaId: 'p1', controller: new AbortController() }),
    ).toBe(false)
    expect(manager.closeRoom(roomId)).toBeNull()
  })

  test('无缓存会话时关闭：无进行中生成，状态仍正确流转', () => {
    const { repos, manager, roomId } = setup()
    expect(manager.closeRoom(roomId)).not.toBeNull()
    expect(repos.rooms.get(roomId)?.status).toBe('closed')
  })
})

describe('RoomSession 席位进出与重连宽限', () => {
  let opened: OpenedDatabase | null = null
  let dbPath = ''

  afterEach(async () => {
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

  function setup(graceMs = 50) {
    dbPath = join(tmpdir(), `zebby-presence-${randomUUID()}.db`)
    opened = openDatabase({ path: dbPath })
    const repos = createRepositories(opened.db)
    const sink = recordingSink()
    const wsRow = repos.workspaces.create({ name: '本地' })
    const room = repos.rooms.create({
      workspaceId: wsRow.id,
      title: '会议室',
      mode: 'meeting',
      createdBy: 'local',
    })
    const memberRow = repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'human',
      userId: 'local',
      displayName: '栈上月明',
      costOwnerKind: 'config',
      costOwnerRef: 'cfg',
    })
    const session = RoomSession.restore(room.id, sink, false, { repos, graceMs })
    const member = {
      memberId: memberRow.id,
      memberKind: 'human' as const,
      displayName: '栈上月明',
    }
    return { repos, roomId: room.id, sink, session, member }
  }

  test('首个连接入会：presence(online) + 立即贴条 + event_logs 落 join', () => {
    const { repos, roomId, sink, session, member } = setup()
    session.attachConnection(member, 'c1')

    const presence = sink.events.filter((e) => e.event === 'presence')
    expect(presence).toHaveLength(1)
    expect(presence[0]).toMatchObject({ payload: { status: 'online', memberId: member.memberId } })

    const batches = sink.events.filter((e) => e.event === 'room.event.batch')
    expect(batches).toHaveLength(1)
    expect(batches[0]).toMatchObject({
      payload: { joins: [{ memberId: member.memberId, displayName: '栈上月明' }], leaves: [] },
    })

    const logs = repos.eventLogs.listByRoom(roomId).map((e) => e.kind)
    expect(logs).toEqual(['member.join'])
    expect(repos.roomMembers.get(member.memberId)?.online).toBe(true)
  })

  test('同席位多连接引用计数：第二连接无事件，只剩一连接时不离席', () => {
    const { sink, session, member } = setup()
    session.attachConnection(member, 'c1')
    const countAfterFirst = sink.events.length
    session.attachConnection(member, 'c2')
    expect(sink.events.length).toBe(countAfterFirst)

    session.detachConnection(member, 'c2', false)
    expect(sink.events.length).toBe(countAfterFirst)
    expect(session.isReconnecting(member.memberId)).toBe(false)
  })

  test('正常离席：最后连接断开 → offline + leave 贴条 + 审计落库', () => {
    const { repos, roomId, sink, session, member } = setup()
    session.attachConnection(member, 'c1')
    session.detachConnection(member, 'c1', false)

    const statuses = sink.events
      .filter((e) => e.event === 'presence')
      .map((e) => (e.payload as { status: string }).status)
    expect(statuses).toEqual(['online', 'offline'])
    const lastBatch = sink.events.filter((e) => e.event === 'room.event.batch').at(-1)
    expect(lastBatch).toMatchObject({
      payload: { joins: [], leaves: [{ memberId: member.memberId }] },
    })
    expect(repos.eventLogs.listByRoom(roomId).map((e) => e.kind)).toEqual([
      'member.join',
      'member.leave',
    ])
    expect(repos.roomMembers.get(member.memberId)?.online).toBe(false)
  })

  test('异常断线进宽限：先 reconnecting；期内回归记 reconnect 且不出退会贴条', async () => {
    const { repos, roomId, sink, session, member } = setup(10_000)
    session.attachConnection(member, 'c1')
    const baseline = sink.events.length
    session.detachConnection(member, 'c1', true)

    expect(session.isReconnecting(member.memberId)).toBe(true)
    expect(sink.events).toHaveLength(baseline + 1) // 仅一条 reconnecting，无贴条
    expect(sink.events.at(-1)).toMatchObject({ payload: { status: 'reconnecting' } })

    // 宽限内回归
    session.attachConnection(member, 'c2')
    expect(session.isReconnecting(member.memberId)).toBe(false)
    const statuses = sink.events
      .filter((e) => e.event === 'presence')
      .map((e) => (e.payload as { status: string }).status)
    expect(statuses).toEqual(['online', 'reconnecting', 'online'])
    // 抖动抵消：回归后不再产生任何贴条
    expect(
      sink.events.slice(baseline).some((e) => e.event === 'room.event.batch'),
    ).toBe(false)
    expect(repos.eventLogs.listByRoom(roomId).map((e) => e.kind)).toEqual([
      'member.join',
      'member.reconnect',
    ])
    expect(repos.roomMembers.get(member.memberId)?.online).toBe(true)
  })

  test('宽限期满未归：落 offline + leave', async () => {
    const { repos, roomId, sink, session, member } = setup(30)
    session.attachConnection(member, 'c1')
    session.detachConnection(member, 'c1', true)
    expect(session.isReconnecting(member.memberId)).toBe(true)

    await new Promise((r) => setTimeout(r, 90))
    expect(session.isReconnecting(member.memberId)).toBe(false)
    expect(sink.events.some((e) => e.event === 'room.event.batch' && (e.payload as { leaves: unknown[] }).leaves.length === 1)).toBe(true)
    expect(repos.eventLogs.listByRoom(roomId).map((e) => e.kind)).toEqual([
      'member.join',
      'member.leave',
    ])
  })

  test('发言边界批处理：发言期间入会又退会互相抵消，不打扰讨论', () => {
    const { sink, session, member } = setup()
    const controller = new AbortController()
    session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller })
    const baseline = sink.events.filter((e) => e.event === 'room.event.batch').length

    session.attachConnection(member, 'c1')
    session.detachConnection(member, 'c1', false)
    // 发言未结束：没有新贴条
    expect(sink.events.filter((e) => e.event === 'room.event.batch')).toHaveLength(baseline)

    session.unregisterInvoke('i1')
    // 净状态零变化：抵消后仍无贴条
    expect(sink.events.filter((e) => e.event === 'room.event.batch')).toHaveLength(baseline)
  })

  test('发言边界批处理：期间入会的净新成员在 invoke 收口时合并贴条', () => {
    const { sink, session, member } = setup()
    const controller = new AbortController()
    session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller })
    session.attachConnection(member, 'c1')
    expect(sink.events.some((e) => e.event === 'room.event.batch')).toBe(false)

    session.unregisterInvoke('i1')
    const batches = sink.events.filter((e) => e.event === 'room.event.batch')
    expect(batches).toHaveLength(1)
    expect(batches[0]).toMatchObject({ payload: { joins: [{ memberId: member.memberId }], leaves: [] } })
  })

  test('close：清理宽限计时器与待发贴条，不再广播进出', () => {
    const { sink, session, member } = setup(10_000)
    session.attachConnection(member, 'c1')
    const controller = new AbortController()
    session.registerInvoke({ invokeId: 'i1', personaId: 'p1', controller })
    // 异常断线进入宽限，计时器挂着
    session.detachConnection(member, 'c1', true)
    expect(session.isReconnecting(member.memberId)).toBe(true)
    session.close()
    const before = sink.events.length
    // 关闭后即使连接回来也不再广播
    session.attachConnection(member, 'c2')
    expect(sink.events.length).toBe(before)
  })

  test('看板挂账：退会自动挂起名下事项并发 board.updated；再入会恢复', () => {
    const { repos, roomId, sink, session, member } = setup()
    repos.boardItems.create({
      roomId,
      content: '待甲补数据',
      raisedBy: 'host',
      assigneeKind: 'account',
      assigneeRef: member.memberId,
    })

    session.attachConnection(member, 'c1')
    session.detachConnection(member, 'c1', false)

    const boardEvents = sink.events.filter((e) => e.event === 'board.updated')
    expect(boardEvents).toHaveLength(1)
    const item = (boardEvents[0]!.payload as { items: Array<{ status: string }> }).items[0]!
    expect(item.status).toBe('suspended')

    // 再入会：挂起恢复为 pending 并再次广播
    session.attachConnection(member, 'c2')
    const restored = sink.events
      .filter((e) => e.event === 'board.updated')
      .at(-1) as { payload: { items: Array<{ status: string }> } }
    expect(restored.payload.items[0]!.status).toBe('pending')
  })
})
