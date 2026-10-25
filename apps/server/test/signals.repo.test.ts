import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
} from '@zebby/db'
import { selectTopTags, tagKeyOf } from '../src/domain/signal-rules.js'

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
  dbPath = join(tmpdir(), `zebby-signals-${randomUUID()}.db`)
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
  const room = repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'free', createdBy: 'local' })
  const persona = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '点点' })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'persona',
    personaId: persona.id,
    displayName: '点点',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })

  const personaSay = () =>
    repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: persona.id,
      personaId: persona.id,
      modelConfigId: cfg.id,
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text: '一条发言' }),
      status: 'done',
      searchText: '一条发言',
    })
  const humanSay = () =>
    repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: 'local',
      personaId: null,
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text: '真人发言' }),
      status: 'done',
      searchText: '真人发言',
    })

  return { repos, room, persona, personaSay, humanSay }
}

const VOTER = 'local'

describe('花/番茄双写', () => {
  test('投花：消息计数与分身累计事务内一致；连投两朵都累加', () => {
    const { repos, personaSay } = setup()
    const m = personaSay()
    const r1 = repos.signals.addReaction(m.id, 'flower', VOTER)!
    expect(r1.flower).toBe(1)
    expect(r1.totalFlowers).toBe(1)

    const r2 = repos.signals.addReaction(m.id, 'flower', VOTER)!
    expect(r2.flower).toBe(2)
    expect(r2.totalFlowers).toBe(2)

    const totals = repos.signals.totalsForPersonas([m.personaId!])
    expect(totals[m.personaId!]).toEqual({ flowers: 2, tomatoes: 0 })
  })

  test('撤花：每次只撤销最近一次，计数逐个回落', () => {
    const { repos, personaSay } = setup()
    const m = personaSay()
    repos.signals.addReaction(m.id, 'tomato', VOTER)
    repos.signals.addReaction(m.id, 'tomato', VOTER)
    expect(repos.signals.removeReaction(m.id, 'tomato', VOTER)!.tomato).toBe(1)
    expect(repos.signals.removeReaction(m.id, 'tomato', VOTER)!.tomato).toBe(0)
    const again = repos.signals.removeReaction(m.id, 'tomato', VOTER)!
    expect(again.changed).toBe(false)
    expect(again.totalTomatoes).toBe(0)
  })

  test('只能投给分身发言：真人消息返回 null', () => {
    const { repos, humanSay } = setup()
    expect(repos.signals.addReaction(humanSay().id, 'flower', VOTER)).toBeNull()
  })

  test('房间计数基线只含本房间', () => {
    const { repos, room, personaSay } = setup()
    const m = personaSay()
    repos.signals.addReaction(m.id, 'flower', VOTER)
    const counts = repos.signals.countsForRoom(room.id)
    expect(counts[m.id]).toEqual({ flower: 1, tomato: 0 })
  })

  test('单次衰减：反馈只在下一条 done 之前待决，发言后自然滑出', async () => {
    const { repos, room, persona, personaSay } = setup()
    const first = personaSay()
    // 等过一个毫秒刻度，确保反馈时间戳晚于这条 done（同毫秒会被窗口排除）
    await new Promise((r) => setTimeout(r, 2))
    repos.signals.addReaction(first.id, 'tomato', VOTER)
    // 第一条之后收到的番茄：对下一次发言生效
    expect(repos.signals.pendingReactionCounts(room.id, persona.id, Date.now())).toEqual({
      flower: 0,
      tomato: 1,
    })
    await new Promise((r) => setTimeout(r, 2))
    // 第二条 done 落账：反馈窗口滑过
    personaSay()
    expect(repos.signals.pendingReactionCounts(room.id, persona.id, Date.now())).toEqual({
      flower: 0,
      tomato: 0,
    })
  })
})

describe('标签投票', () => {
  test('同归一化键重复投只计一票（单用户）；撤票后零票软撤销，同名可再建', () => {
    const { repos, persona } = setup()
    const first = repos.signals.createOrVoteTag(persona.id, '死板', tagKeyOf('死板'), VOTER)
    repos.signals.createOrVoteTag(persona.id, '死板', tagKeyOf('死板'), VOTER)
    expect(first.votes).toBe(1)
    const listed = repos.signals.listActiveTags(persona.id, VOTER)
    expect(listed).toHaveLength(1)
    expect(listed[0]!.mine).toBe(true)

    const removed = repos.signals.removeVote(persona.id, first.tag.id, VOTER)
    expect(removed).not.toBe('tag_not_found')
    expect(repos.signals.listActiveTags(persona.id, VOTER)).toHaveLength(0)

    // 软撤销后同名再建：新行，投票历史不影响新计数
    const again = repos.signals.createOrVoteTag(persona.id, '死板', tagKeyOf('死板'), VOTER)
    expect(again.votes).toBe(1)
    expect(again.tag.id).not.toBe(first.tag.id)
  })

  test('房主撤下：软删除并从展示列表消失，但不同名的其他标签不受影响', () => {
    const { repos, persona } = setup()
    const a = repos.signals.createOrVoteTag(persona.id, '话密', tagKeyOf('话密'), VOTER)
    repos.signals.createOrVoteTag(persona.id, '死板', tagKeyOf('死板'), VOTER)
    const revoked = repos.signals.revokeTag(persona.id, a.tag.id, VOTER)
    expect(revoked?.revokedAt).not.toBeNull()
    const tags = repos.signals.listActiveTags(persona.id, VOTER)
    expect(tags.map((t) => t.tag.tagText)).toEqual(['死板'])
  })

  test('Top5：票数 desc、createdAt asc（仓储行适配排序口径）', () => {
    const { repos, persona } = setup()
    const texts = ['a', 'b', 'c', 'd', 'e', 'f']
    for (const t of texts) {
      repos.signals.createOrVoteTag(persona.id, t, t, VOTER)
    }
    const all = repos.signals.listActiveTags(persona.id, VOTER)
    const top = selectTopTags(all, (t) => ({
      votes: t.votes,
      createdAt: t.tag.createdAt.getTime(),
    }))
    expect(top).toHaveLength(5)
  })

  test('撤下不属于该分身的标签返回 null', () => {
    const { repos, persona } = setup()
    expect(repos.signals.revokeTag(persona.id, 'nonexistent', VOTER)).toBeNull()
  })
})
