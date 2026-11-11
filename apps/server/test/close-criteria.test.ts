import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
  type RoomRow,
} from '@zebby/db'
import { evaluateCloseCriteria } from '../src/speech/close-criteria.js'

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

describe('收尾客观判定（确定性）', () => {
  test('空房间：无任何条件成立', () => {
    const { repos, room } = setup()
    const s = evaluateCloseCriteria(repos, room)
    expect(s.satisfied).toBe(false)
    expect(s.reasons).toEqual([])
    expect(s.rounds).toBe(0)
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
})
