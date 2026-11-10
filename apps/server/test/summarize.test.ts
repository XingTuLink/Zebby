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
} from '@zebby/db'
import { RoomHub } from '../src/ws/room-channel.js'
import { SummaryService } from '../src/speech/summarize.js'
import { buildPersonaContext } from '../src/speech/context.js'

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

function mockFetch(replies: string[], captured: unknown[]): FetchLike {
  let i = 0
  return (_input, init) => {
    captured.push(JSON.parse(String(init?.body ?? '{}')))
    const reply = replies[Math.min(i++, replies.length - 1)]!
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // ollama 协议为 NDJSON：每行一个 JSON 对象
        controller.enqueue(
          encoder.encode(JSON.stringify({ message: { content: reply } }) + '\n'),
        )
        controller.enqueue(
          encoder.encode(JSON.stringify({ done: true, prompt_eval_count: 10, eval_count: 5 }) + '\n'),
        )
        controller.close()
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
  }
}

function setup(mode: 'free' | 'meeting' = 'meeting') {
  dbPath = join(tmpdir(), `zebby-sum-${randomUUID()}.db`)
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
  const persona = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '书书' })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'persona',
    personaId: persona.id,
    displayName: '书书',
    seatRole: 'clerk',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })
  return { repos, room, persona, cipher, hub }
}

function say(
  repos: Repositories,
  roomId: string,
  text: string,
  who: 'human' | 'persona' = 'human',
  personaId?: string,
  opts: { pinned?: boolean } = {},
) {
  const row = repos.messages.create({
    roomId,
    senderKind: who,
    senderId: who === 'human' ? 'local' : (personaId ?? 'p'),
    personaId: who === 'persona' ? (personaId ?? null) : null,
    type: 'text',
    payloadJson: JSON.stringify({ type: 'text', text }),
    status: 'done',
    searchText: text,
  })
  if (opts.pinned) repos.messages.setPinned(row.id, true)
  return row
}

const GOOD_JSON =
  '```json\n' +
  JSON.stringify({
    facts: ['QPS 上限 800 已确认'],
    disagreements: [{ party: '甲', claim: '该上缓存' }, { party: '乙', claim: '先优化 SQL' }],
    openQuestions: ['缓存一致性怎么保证'],
  }) +
  '\n```'

describe('SummaryService 压缩', () => {
  test('成功压缩：三段式落版本、指针切换、钉住原文不进压缩器', async () => {
    const { repos, room, hub, cipher } = setup()
    say(repos, room.id, 'QPS 上限 800，这是钉住的底线数字', 'human', undefined, { pinned: true })
    say(repos, room.id, '普通讨论：今天天气不错')

    const captured: unknown[] = []
    const svc = new SummaryService(repos, cipher, hub, mockFetch([GOOD_JSON], captured))
    const row = await svc.compress(room)
    expect(row).not.toBeNull()
    expect(row!.source).toBe('auto')
    expect(row!.version).toBe(1)
    expect(repos.rooms.get(room.id)?.currentSummaryVersionId).toBe(row!.id)

    const body = JSON.parse(row!.bodyJson)
    expect(body.facts).toEqual(['QPS 上限 800 已确认'])
    expect(body.disagreements).toHaveLength(2)
    expect(body.openQuestions).toEqual(['缓存一致性怎么保证'])
    // pinnedIds 快照随版本保存
    expect(JSON.parse(row!.pinnedIdsJson)).toHaveLength(1)

    // 钉住原文被硬过滤：压缩请求里看不到
    const reqContent = JSON.stringify(captured[0])
    expect(reqContent).not.toContain('钉住的底线数字')
    expect(reqContent).toContain('今天天气不错')

    // 不变量 3：压缩不删原文，历史消息逐字可查、引用仍可达
    const kept = repos.messages
      .listLatest(room.id, 50)
      .map((m) => JSON.parse(m.payloadJson).text as string)
    expect(kept).toContain('QPS 上限 800，这是钉住的底线数字')
    expect(kept).toContain('普通讨论：今天天气不错')

    // 不变量 10：分歧按立场分别保留，不被写成"各方一致"
    expect(body.disagreements.map((d: { party: string }) => d.party)).toEqual(['甲', '乙'])
  })

  test('两次产出都不合法 → 返回 null、不落版本', async () => {
    const { repos, room, hub, cipher } = setup()
    say(repos, room.id, '讨论')
    const retryCalls: unknown[] = []
    const svc = new SummaryService(
      repos,
      cipher,
      hub,
      mockFetch(['不是 JSON', '{"facts":[123]}'], retryCalls),
    )
    const row = await svc.compress(room)
    expect(row).toBeNull()
    expect(retryCalls).toHaveLength(2)
    expect(repos.summaryVersions.listByRoom(room.id)).toHaveLength(0)
    expect(repos.rooms.get(room.id)?.currentSummaryVersionId).toBeNull()
  })

  test('自动阈值：自由模式不压缩；内容不足不压缩；有新内容且超阈值才压缩', async () => {
    const free = setup('free')
    const freeCalls: unknown[] = []
    const freeSvc = new SummaryService(free.repos, free.cipher, free.hub, mockFetch([GOOD_JSON], freeCalls))
    say(free.repos, free.room.id, 'x'.repeat(12_000))
    await freeSvc.maybeAutoCompress(free.room)
    expect(freeCalls).toHaveLength(0)

    const { repos, room, hub, cipher } = setup()
    const calls: unknown[] = []
    const svc = new SummaryService(repos, cipher, hub, mockFetch([GOOD_JSON], calls))

    // 内容不足
    say(repos, room.id, '短讨论')
    await svc.maybeAutoCompress(room)
    expect(calls).toHaveLength(0)

    // 超阈值（钉住+窗口的粗估字符数）
    for (let i = 0; i < 25; i++) say(repos, room.id, '压'.repeat(500))
    await svc.maybeAutoCompress(room)
    expect(calls.length).toBeGreaterThan(0)

    // 摘要后无新发言：不再压缩
    calls.length = 0
    await svc.maybeAutoCompress(room)
    expect(calls).toHaveLength(0)
  })

  test('摘要后只追加一两句不重压，新发言滑出逐字保留区且攒够积压才再压', async () => {
    const { repos, room, hub, cipher } = setup()
    const calls: unknown[] = []
    const svc = new SummaryService(repos, cipher, hub, mockFetch([GOOD_JSON], calls))

    say(repos, room.id, '压'.repeat(12_000))
    await svc.maybeAutoCompress(room)
    expect(calls).toHaveLength(1)

    // 摘要时间与后续消息要能区分先后：同毫秒写入会被当成"摘要之前"
    await new Promise((resolve) => setTimeout(resolve, 5))
    say(repos, room.id, '再补一句：把第 3 页换成架构图')
    say(repos, room.id, '好的，已调整。', 'persona')
    await svc.maybeAutoCompress(room)
    expect(calls).toHaveLength(1)

    // 再攒 6 条共 2400 字：全在逐字保留区里，不触发压缩
    for (let i = 0; i < 6; i++) say(repos, room.id, '新'.repeat(400))
    await svc.maybeAutoCompress(room)
    expect(calls).toHaveLength(1)

    // 再攒 10 条共 4000 字，超出积压阈值才触发第二轮
    for (let i = 0; i < 10; i++) say(repos, room.id, '新'.repeat(400))
    await svc.maybeAutoCompress(room)
    expect(calls).toHaveLength(2)
  })

  test('压缩失败后不逐回合重试，等新发言攒够再试', async () => {
    const { repos, room, hub, cipher } = setup()
    const calls: unknown[] = []
    const svc = new SummaryService(repos, cipher, hub, mockFetch(['不是 JSON'], calls))

    say(repos, room.id, '压'.repeat(12_000))
    await svc.maybeAutoCompress(room)
    // 当场重试一次后放弃
    expect(calls).toHaveLength(2)

    await new Promise((resolve) => setTimeout(resolve, 5))
    calls.length = 0
    say(repos, room.id, '再补一句')
    await svc.maybeAutoCompress(room)
    expect(calls).toHaveLength(0)
  })

  test('房主手动编辑：source=manual、createdBy=local、版本立即为当前', () => {
    const { repos, room, persona, hub, cipher } = setup()
    say(repos, room.id, '讨论')
    const svc = new SummaryService(repos, cipher, hub, mockFetch([], []))
    const row = svc.saveManualEdit(room, {
      facts: ['人工写的事实'],
      disagreements: [{ party: '甲', claim: '甲的不同意见' }],
      openQuestions: [],
    })
    expect(row.source).toBe('manual')
    expect(row.createdBy).toBe('local')
    expect(repos.summaryVersions.getCurrent(room.id)?.id).toBe(row.id)

    // 不变量 2：保存即生效——后续分身上下文立即带上新版正文（含分歧段）
    const ctxText = JSON.stringify(buildPersonaContext(repos, room, persona, Date.now()))
    expect(ctxText).toContain('人工写的事实')
    expect(ctxText).toContain('甲的不同意见')

    // 再次编辑：旧版被 supersede，上下文只认新版
    const row2 = svc.saveManualEdit(room, {
      facts: ['第二版事实'],
      disagreements: [],
      openQuestions: [],
    })
    expect(repos.summaryVersions.getCurrent(room.id)?.id).toBe(row2.id)
    expect(repos.summaryVersions.get(row.id)?.supersededAt).toBeInstanceOf(Date)
    const ctxText2 = JSON.stringify(buildPersonaContext(repos, room, persona, Date.now()))
    expect(ctxText2).toContain('第二版事实')
    expect(ctxText2).not.toContain('人工写的事实')
  })
})
