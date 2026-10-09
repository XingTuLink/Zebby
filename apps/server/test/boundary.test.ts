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
} from '@zebby/db'
import { RoomHub } from '../src/ws/room-channel.js'
import { BoundaryAnnouncer } from '../src/speech/boundary.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟
    }
  }
})

function ndjsonFetch(reply: string, captured: unknown[]): FetchLike {
  return (_input, init) => {
    captured.push(JSON.parse(String(init?.body ?? '{}')))
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (reply) {
          controller.enqueue(encoder.encode(JSON.stringify({ message: { content: reply } }) + '\n'))
        }
        controller.enqueue(
          encoder.encode(JSON.stringify({ done: true, prompt_eval_count: 10, eval_count: 5 }) + '\n'),
        )
        controller.close()
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } }),
    )
  }
}

function setup(mode: 'free' | 'meeting' = 'meeting', withClerk = true) {
  dbPath = join(tmpdir(), `zebby-bnd-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const ws = repos.workspaces.create({ name: '本地' })
  const cfg = repos.modelConfigs.create({
    workspaceId: ws.id,
    name: 'cfg',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'm',
  })
  const room = repos.rooms.create({ workspaceId: ws.id, title: '室', mode, createdBy: 'local' })
  const human = repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'human',
    userId: 'local',
    displayName: '栈上月明',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })
  let clerkId: string | null = null
  if (withClerk) {
    const persona = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '书记席' })
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: '书记席',
      seatRole: 'clerk',
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    clerkId = persona.id
  }
  return { repos, cipher, hub, room, human, clerkId }
}

const joinBatch = (memberId: string, name: string) => ({
  joins: [{ memberId, memberKind: 'human' as const, displayName: name }],
  leaves: [],
})

describe('BoundaryAnnouncer 发言边界秘书', () => {
  test('会议模式有进出事件：书记席出合并播报并上墙，组包带挂账结论', async () => {
    const ctx = setup('meeting')
    // 入会者名下有一条进行中事项
    ctx.repos.boardItems.create({
      roomId: ctx.room.id,
      content: '压测报告待补',
      raisedBy: 'local',
      assigneeKind: 'account',
      assigneeRef: ctx.human.id,
      status: 'in_progress',
    })
    const captured: unknown[] = []
    const svc = new BoundaryAnnouncer(
      ctx.repos,
      ctx.cipher,
      ctx.hub,
      ndjsonFetch('栈上月明 加入了会议。其名下有进行中事项：压测报告待补。', captured),
    )

    await svc.announce(ctx.room.id, joinBatch(ctx.human.id, '栈上月明'))

    expect(captured).toHaveLength(1)
    const reqContent = JSON.stringify(captured[0])
    expect(reqContent).toContain('栈上月明')
    expect(reqContent).toContain('压测报告待补')

    const msgs = ctx.repos.messages.listLatest(ctx.room.id, 10)
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!.status).toBe('done')
    expect(msgs[0]!.personaId).toBe(ctx.clerkId)
    expect(JSON.parse(msgs[0]!.payloadJson).text).toContain('加入了会议')
  })

  test('自由模式 / 无书记席：不调模型', async () => {
    const free = setup('free')
    const freeCalls: unknown[] = []
    const freeSvc = new BoundaryAnnouncer(
      free.repos,
      free.cipher,
      free.hub,
      ndjsonFetch('不应出现', freeCalls),
    )
    await freeSvc.announce(free.room.id, joinBatch(free.human.id, '栈上月明'))
    expect(freeCalls).toHaveLength(0)

    const noClerk = setup('meeting', false)
    const calls2: unknown[] = []
    const svc2 = new BoundaryAnnouncer(
      noClerk.repos,
      noClerk.cipher,
      noClerk.hub,
      ndjsonFetch('不应出现', calls2),
    )
    await svc2.announce(noClerk.room.id, joinBatch(noClerk.human.id, '栈上月明'))
    expect(calls2).toHaveLength(0)
    expect(noClerk.repos.messages.listLatest(noClerk.room.id, 10)).toHaveLength(0)
  })

  test('模型空输出：不上墙任何消息', async () => {
    const ctx = setup('meeting')
    const svc = new BoundaryAnnouncer(
      ctx.repos,
      ctx.cipher,
      ctx.hub,
      ndjsonFetch('   ', []),
    )
    await svc.announce(ctx.room.id, joinBatch(ctx.human.id, '栈上月明'))
    expect(ctx.repos.messages.listLatest(ctx.room.id, 10)).toHaveLength(0)
  })

  test('无挂账时组包不含任何事项（不变量 4：提醒只可能由挂账触发）', async () => {
    const ctx = setup('meeting')
    const captured: unknown[] = []
    const svc = new BoundaryAnnouncer(
      ctx.repos,
      ctx.cipher,
      ctx.hub,
      ndjsonFetch('栈上月明 加入了会议。', captured),
    )
    await svc.announce(ctx.room.id, joinBatch(ctx.human.id, '栈上月明'))
    expect(captured).toHaveLength(1)
    const data = captured[0] as {
      messages: unknown[]
      joins: Array<{ name: string; ownedItems: unknown[] }>
    }
    // 请求体即 ollama messages 数组，user 段是组包 JSON
    const userMsg = (data.messages as Array<{ role: string; content: string }>).find(
      (m) => m.role === 'user',
    )
    const payload = JSON.parse(userMsg!.content) as {
      joins: Array<{ name: string; ownedItems: unknown[] }>
    }
    expect(payload.joins[0]!.ownedItems).toEqual([])
  })
})
