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
