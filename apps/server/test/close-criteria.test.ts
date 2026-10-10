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
  type RoomRow,
} from '@zebby/db'
import { evaluateCloseCriteria } from '../src/speech/close-criteria.js'
import { RoundCloseTagger } from '../src/speech/close-tag.js'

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

function setup() {
  dbPath = join(tmpdir(), `zebby-close-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const ws = repos.workspaces.create({ name: '本地' })
  const cfg = repos.modelConfigs.create({
    workspaceId: ws.id,
    name: 'cfg',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'm',
  })
  const room = repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })

  const fac = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '主持席' })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'persona',
    personaId: fac.id,
    displayName: '主持席',
    seatRole: 'facilitator',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })
  const other = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '点点' })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'persona',
    personaId: other.id,
    displayName: '点点',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })

  const personaSay = (text: string) =>
    repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: other.id,
      personaId: other.id,
      modelConfigId: cfg.id,
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text }),
      status: 'done',
      searchText: text,
    })

  return { repos, room, fac, other, cfg, personaSay }
}

const startRound = (repos: Repositories, room: RoomRow, round: number) =>
  repos.eventLogs.append({ roomId: room.id, kind: 'round_started', payload: { round } })

const tagRoundEvent = (
  repos: Repositories,
  room: RoomRow,
  round: number,
  ok: boolean,
  noNew: boolean,
) =>
  repos.eventLogs.append({
    roomId: room.id,
    kind: 'round_tagged',
    payload: { round, ok, evaluated: 1, newArgumentCount: noNew ? 0 : 1, noNewArguments: noNew },
  })

describe('收尾客观判定（确定性）', () => {
  test('空房间：无任何条件成立', () => {
    const { repos, room } = setup()
    const s = evaluateCloseCriteria(repos, room)
    expect(s.satisfied).toBe(false)
    expect(s.reasons).toEqual([])
    expect(s.rounds).toBe(0)
    expect(s.taggingIncomplete).toBe(false)
  })

  test('达到最大轮次：轮次数到点即成立', () => {
    const { repos, room } = setup()
    const r = repos.rooms.patch(room.id, { maxRounds: 2 })!
    startRound(repos, r, 1)
    expect(evaluateCloseCriteria(repos, r).satisfied).toBe(false)
    startRound(repos, r, 2)
    const s = evaluateCloseCriteria(repos, r)
    expect(s.satisfied).toBe(true)
    expect(s.reasons).toEqual(['max_rounds'])
  })

  test('达到 token / 费用预算：只统计 done 用量', () => {
    const { repos, room, personaSay } = setup()
    const r = repos.rooms.patch(room.id, { budgetTokens: 100, budgetCost: 0.01 })!
    const m1 = personaSay('第一轮发言')
    repos.messages.finish(m1.id, { tokensIn: 50, tokensOut: 20, cost: 0.004 })
    expect(evaluateCloseCriteria(repos, r).reasons).toEqual([])

    const m2 = personaSay('第二轮发言')
    repos.messages.finish(m2.id, { tokensIn: 20, tokensOut: 20, cost: 0.008 })
    const s = evaluateCloseCriteria(repos, r)
    expect(s.tokensUsed).toBe(110)
    expect(s.costUsed).toBeCloseTo(0.012)
    expect(s.reasons).toContain('token_budget')
    expect(s.reasons).toContain('cost_budget')
  })

  test('会议超时：到达设置的总时长即成立', () => {
    const { repos, room } = setup()
    const r = repos.rooms.patch(room.id, {
      settingsJson: JSON.stringify({ maxDurationMinutes: 60 }),
    })!
    const created = r.createdAt.getTime()
    expect(evaluateCloseCriteria(repos, r, created + 59 * 60_000).satisfied).toBe(false)
    const s = evaluateCloseCriteria(repos, r, created + 61 * 60_000)
    expect(s.reasons).toEqual(['timeout'])
    expect(s.maxDurationMs).toBe(60 * 60_000)
  })

  test('连续两轮无新论点：必须两轮都打标成功且无新论点', () => {
    const { repos, room } = setup()
    startRound(repos, room, 1)
    tagRoundEvent(repos, room, 1, true, false)
    startRound(repos, room, 2)
    tagRoundEvent(repos, room, 2, true, true)
    // 只有一轮无新论点
    expect(evaluateCloseCriteria(repos, room).reasons).toEqual([])

    // 第一轮也无新论点 → 连续两轮
    tagRoundEvent(repos, room, 1, true, true)
    expect(evaluateCloseCriteria(repos, room).reasons).toEqual(['no_new_arguments'])
  })

  test('打标失败/缺失：中断连续计数且不误触', () => {
    const { repos, room } = setup()
    startRound(repos, room, 1)
    tagRoundEvent(repos, room, 1, true, true)
    startRound(repos, room, 2)
    tagRoundEvent(repos, room, 2, false, true) // 打标失败：noNew 字段即使为 true 也不算
    const s1 = evaluateCloseCriteria(repos, room)
    expect(s1.noNewArgumentStreak).toBe(0)
    expect(s1.satisfied).toBe(false)

    // 新一轮尚未打标：同样不算，且标记 incomplete
    startRound(repos, room, 3)
    const s2 = evaluateCloseCriteria(repos, room)
    expect(s2.taggingIncomplete).toBe(true)
    expect(s2.satisfied).toBe(false)

    // 第三轮打标无新论点：连续计数从第二轮失败处断掉，只有一轮
    tagRoundEvent(repos, room, 3, true, true)
    const s3 = evaluateCloseCriteria(repos, room)
    expect(s3.noNewArgumentStreak).toBe(1)
    expect(s3.satisfied).toBe(false)
  })
})

function mockFetch(reply: string, fail = false): FetchLike {
  return () => {
    if (fail) return Promise.reject(new Error('network down'))
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(JSON.stringify({ message: { content: reply } }) + '\n'))
        controller.enqueue(encoder.encode(JSON.stringify({ done: true }) + '\n'))
        controller.close()
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
  }
}

describe('无新论点打标器（便宜模型 + 代码计数双判）', () => {
  test('全员无新论点：ok 且 noNewArguments=true', async () => {
    const ctx = setup()
    const m = ctx.personaSay('我同意，没什么补充')
    const tagger = new RoundCloseTagger(ctx.repos, createCipher(Buffer.from('k'.repeat(32))), mockFetch(
      JSON.stringify({ items: [{ personaId: ctx.other.id, hasNewArgument: false }] }),
    ))
    await tagger.tagRound(ctx.room, 1, [m.id])
    const ev = ctx.repos.eventLogs.listByRoom(ctx.room.id).find((e) => e.kind === 'round_tagged')
    const payload = JSON.parse(ev!.payloadJson)
    expect(payload.ok).toBe(true)
    expect(payload.evaluated).toBe(1)
    expect(payload.newArgumentCount).toBe(0)
    expect(payload.noNewArguments).toBe(true)
  })

  test('任一人有新论点：代码计数裁决 noNewArguments=false', async () => {
    const ctx = setup()
    const m = ctx.personaSay('我补充一个新证据：压测显示瓶颈在锁')
    const tagger = new RoundCloseTagger(ctx.repos, createCipher(Buffer.from('k'.repeat(32))), mockFetch(
      JSON.stringify({ items: [{ personaId: ctx.other.id, hasNewArgument: true }] }),
    ))
    await tagger.tagRound(ctx.room, 1, [m.id])
    const payload = JSON.parse(
      ctx.repos.eventLogs.listByRoom(ctx.room.id).find((e) => e.kind === 'round_tagged')!.payloadJson,
    )
    expect(payload.ok).toBe(true)
    expect(payload.newArgumentCount).toBe(1)
    expect(payload.noNewArguments).toBe(false)
  })

  test('模型输出非法 JSON：落 ok=false（tag_invalid），不抛出', async () => {
    const ctx = setup()
    const m = ctx.personaSay('随便说点')
    const tagger = new RoundCloseTagger(ctx.repos, createCipher(Buffer.from('k'.repeat(32))), mockFetch(
      '我认为大家都说得很好',
    ))
    await tagger.tagRound(ctx.room, 1, [m.id])
    const payload = JSON.parse(
      ctx.repos.eventLogs.listByRoom(ctx.room.id).find((e) => e.kind === 'round_tagged')!.payloadJson,
    )
    expect(payload.ok).toBe(false)
    expect(payload.reason).toBe('tag_invalid')
  })

  test('条目与本轮成员不齐（未知 id）：落 ok=false（tag_mismatch）', async () => {
    const ctx = setup()
    const m = ctx.personaSay('随便说点')
    const tagger = new RoundCloseTagger(ctx.repos, createCipher(Buffer.from('k'.repeat(32))), mockFetch(
      JSON.stringify({ items: [{ personaId: 'not-in-room', hasNewArgument: false }] }),
    ))
    await tagger.tagRound(ctx.room, 1, [m.id])
    const payload = JSON.parse(
      ctx.repos.eventLogs.listByRoom(ctx.room.id).find((e) => e.kind === 'round_tagged')!.payloadJson,
    )
    expect(payload.ok).toBe(false)
    expect(payload.reason).toBe('tag_mismatch')
  })

  test('调用失败：落 ok=false（按 tag_invalid 处理），不抛出', async () => {
    const ctx = setup()
    const m = ctx.personaSay('随便说点')
    const tagger = new RoundCloseTagger(ctx.repos, createCipher(Buffer.from('k'.repeat(32))), mockFetch('', true))
    await tagger.tagRound(ctx.room, 1, [m.id])
    const payload = JSON.parse(
      ctx.repos.eventLogs.listByRoom(ctx.room.id).find((e) => e.kind === 'round_tagged')!.payloadJson,
    )
    expect(payload.ok).toBe(false)
    expect(payload.reason).toBe('tag_invalid')
  })

  test('本轮无有效正文：ok=false（empty_round）', async () => {
    const ctx = setup()
    const tagger = new RoundCloseTagger(ctx.repos, createCipher(Buffer.from('k'.repeat(32))))
    await tagger.tagRound(ctx.room, 1, ['missing-message-id'])
    const payload = JSON.parse(
      ctx.repos.eventLogs.listByRoom(ctx.room.id).find((e) => e.kind === 'round_tagged')!.payloadJson,
    )
    expect(payload.ok).toBe(false)
    expect(payload.reason).toBe('empty_round')
  })

  test('主持席无可用模型配置：ok=false（tagger_unavailable）', async () => {
    const ctx = setup()
    const m = ctx.personaSay('随便说点')
    ctx.repos.modelConfigs.update(ctx.cfg.id, { enabled: false })
    const tagger = new RoundCloseTagger(ctx.repos, createCipher(Buffer.from('k'.repeat(32))))
    await tagger.tagRound(ctx.room, 1, [m.id])
    const payload = JSON.parse(
      ctx.repos.eventLogs.listByRoom(ctx.room.id).find((e) => e.kind === 'round_tagged')!.payloadJson,
    )
    expect(payload.ok).toBe(false)
    expect(payload.reason).toBe('tagger_unavailable')
  })
})
