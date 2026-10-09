import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCipher, type FetchLike } from '@zebby/model-gateway'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { RoomHub } from '../src/ws/room-channel.js'
import { DraftService } from '../src/speech/decision.js'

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
        controller.enqueue(encoder.encode(JSON.stringify({ message: { content: reply } }) + '\n'))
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

function setup(withDraftsperson = true) {
  dbPath = join(tmpdir(), `zebby-draft-${randomUUID()}.db`)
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
  const room = repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })
  let personaId: string | null = null
  if (withDraftsperson) {
    const persona = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '起草人席' })
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: '起草人席',
      seatRole: 'draftsperson',
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    personaId = persona.id
  }
  return { repos, cipher, hub, room, personaId }
}

describe('DraftService 决议起草', () => {
  test('起草人产出草案：落 draft 决议 + 上墙消息剥离元数据块 + 留痕元数据', async () => {
    const ctx = setup()
    const reply = [
      '# 决议草案',
      '',
      '1. 采用方案 A。',
      '2. 风险项纳入看板。',
      '',
      '```zebby-draft',
      '{"topic":"方案选型","decisions":1,"objections":1,"non_respondents":[]}',
      '```',
    ].join('\n')
    const captured: unknown[] = []
    const svc = new DraftService(ctx.repos, ctx.cipher, ctx.hub, ndjsonFetch(reply, captured))

    const decision = await svc.draft(ctx.room)

    expect(decision).not.toBeNull()
    expect(decision!.status).toBe('draft')
    expect(decision!.draftspersonPersonaId).toBe(ctx.personaId)
    expect(decision!.windowExpiresAt!.getTime()).toBeGreaterThan(Date.now())
    expect(decision!.body).toContain('采用方案 A')
    expect(decision!.body).not.toContain('zebby-draft')

    // 草案同时是一条终态分身消息，正文不裸奔元数据围栏
    const msgs = ctx.repos.messages.listLatest(ctx.room.id, 10)
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!.status).toBe('done')
    expect(msgs[0]!.personaId).toBe(ctx.personaId)
    expect(JSON.parse(msgs[0]!.payloadJson).text).not.toContain('zebby-draft')

    // 元数据校验通过后落事件流
    const events = ctx.repos.eventLogs.listByRoom(ctx.room.id, { limit: 50 })
    expect(events.some((e) => e.kind === 'draft_metadata')).toBe(true)
    expect(captured).toHaveLength(1)
  })

  test('元数据块损坏不影响草案正文落库', async () => {
    const ctx = setup()
    const reply = '# 决议草案\n采用方案 A。\n\n```zebby-draft\n{坏 json}\n```'
    const svc = new DraftService(ctx.repos, ctx.cipher, ctx.hub, ndjsonFetch(reply, []))
    const decision = await svc.draft(ctx.room)
    expect(decision).not.toBeNull()
    expect(decision!.body).toContain('采用方案 A')
    expect(ctx.repos.eventLogs.listByRoom(ctx.room.id, { limit: 50 }).some((e) => e.kind === 'draft_metadata')).toBe(
      false,
    )
  })

  test('无起草人席位：返回 null，不调模型', async () => {
    const ctx = setup(false)
    const calls: unknown[] = []
    const svc = new DraftService(ctx.repos, ctx.cipher, ctx.hub, ndjsonFetch('x', calls))
    const decision = await svc.draft(ctx.room)
    expect(decision).toBeNull()
    expect(calls).toHaveLength(0)
    expect(ctx.repos.decisions.listByRoom(ctx.room.id)).toHaveLength(0)
  })

  test('模型空输出：不产生决议', async () => {
    const ctx = setup()
    const svc = new DraftService(ctx.repos, ctx.cipher, ctx.hub, ndjsonFetch('   ', []))
    const decision = await svc.draft(ctx.room)
    expect(decision).toBeNull()
    expect(ctx.repos.decisions.listByRoom(ctx.room.id)).toHaveLength(0)
  })
})
