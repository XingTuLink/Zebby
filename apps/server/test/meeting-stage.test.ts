import { describe, expect, test, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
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
import { RoomHub } from '../src/ws/room-channel.js'
import {
  MeetingStageService,
  evaluateStagePoint,
} from '../src/speech/meeting-stage.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
let filesDir = ''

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
  if (filesDir) {
    rmSync(filesDir, { recursive: true, force: true })
    filesDir = ''
  }
})

/** 单帧返回指定正文的最小 SSE mock */
function replyFetch(content: string): FetchLike {
  return () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (frame: unknown) =>
          controller.enqueue(
            encoder.encode(`data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`),
          )
        send({ choices: [{ delta: { content } }] })
        send({ usage: { prompt_tokens: 100, completion_tokens: 20 } })
        send('[DONE]')
        controller.close()
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
  }
}

function setup(
  options: {
    reply?: string
    seat?: boolean
    withFiles?: boolean
    /** 捕获发给模型端的请求体，用于断言假设是否注入 */
    captured?: string[]
  } = {},
) {
  dbPath = join(tmpdir(), `zebby-stage-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const hub = new RoomHub(repos)
  const ws = repos.workspaces.create({ name: '本地' })
  const cfg = repos.modelConfigs.create({
    workspaceId: ws.id,
    name: 'cfg',
    protocol: 'openai_compatible',
    baseUrl: 'http://mock.local/v1',
    modelName: 'm',
  })
  const room = repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })

  const addSeat = (name: string, seatRole: string) => {
    const persona = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name })
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: name,
      seatRole,
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    return persona
  }

  const draftsperson = options.seat === false ? null : addSeat('起草席', 'draftsperson')
  if (options.withFiles) filesDir = mkdtempSync(join(tmpdir(), 'zebby-stage-files-'))

  const baseFetch = replyFetch(options.reply ?? '{}')
  const fetchImpl: FetchLike = options.captured
    ? (input, init) => {
        options.captured!.push(String(init?.body ?? ''))
        return baseFetch(input, init)
      }
    : baseFetch
  const svc = new MeetingStageService(
    repos,
    createCipher(Buffer.from('k'.repeat(32))),
    hub,
    fetchImpl,
    filesDir || undefined,
  )
  return { repos, room, hub, cfg, draftsperson, svc }
}

const events = (repos: Repositories, room: RoomRow) =>
  repos.eventLogs
    .listByRoom(room.id)
    .map((e) => ({ kind: e.kind, payload: JSON.parse(e.payloadJson) }))

const validResult = {
  decisions: [{ title: '采用方案 A', detail: '成本更低' }],
  todos: [{ title: '补充压测', detail: '覆盖高并发', owner: '运维' }],
  openItems: [{ title: '回滚策略未定', detail: '待评估' }],
  assumptions: [{ text: '默认单区域部署', basis: '讨论中未提出多区域需求' }],
}

describe('evaluateStagePoint（代码侧状态机）', () => {
  test('优先级：轮次上限 > 超时 > 停滞 > 主持人建议', () => {
    expect(
      evaluateStagePoint({
        round: 8,
        maxRounds: 8,
        elapsedMs: 1_000_000,
        stageTimeoutMs: 600_000,
        queueEmpty: true,
        roundSpokenCount: 0,
        facilitatorSuggestedClose: true,
      }),
    ).toBe('round_limit')
    expect(
      evaluateStagePoint({
        round: 1,
        maxRounds: 8,
        elapsedMs: 600_000,
        stageTimeoutMs: 600_000,
        queueEmpty: true,
        roundSpokenCount: 0,
        facilitatorSuggestedClose: true,
      }),
    ).toBe('timeout')
    expect(
      evaluateStagePoint({
        round: 1,
        maxRounds: 8,
        elapsedMs: 1,
        stageTimeoutMs: 600_000,
        queueEmpty: true,
        roundSpokenCount: 1,
        facilitatorSuggestedClose: true,
      }),
    ).toBe('stalled')
    expect(
      evaluateStagePoint({
        round: 1,
        maxRounds: 8,
        elapsedMs: 1,
        stageTimeoutMs: 600_000,
        queueEmpty: false,
        roundSpokenCount: 1,
        facilitatorSuggestedClose: true,
      }),
    ).toBe('facilitator_suggested')
    expect(
      evaluateStagePoint({
        round: 1,
        maxRounds: 8,
        elapsedMs: 1,
        stageTimeoutMs: 600_000,
        queueEmpty: false,
        roundSpokenCount: 1,
        facilitatorSuggestedClose: false,
      }),
    ).toBeNull()
  })
})

describe('MeetingStageService', () => {
  test('合法 JSON：消息、决议、看板三项落库并留痕', async () => {
    const ctx = setup({ reply: JSON.stringify(validResult) })
    await ctx.svc.produce(ctx.room, 'round_limit', { round: 2 })

    const msgs = ctx.repos.messages.listLatest(ctx.room.id, 10)
    expect(msgs).toHaveLength(1)
    const payload = JSON.parse(msgs[0]!.payloadJson) as { type: string; text: string }
    expect(payload.text).toContain('### 决议')
    expect(payload.text).toContain('采用方案 A')
    expect(payload.text).toContain('### 待办')
    expect(payload.text).toContain('补充压测')
    expect(payload.text).toContain('### 未决项')
    expect(payload.text).toContain('### 假设')
    expect(msgs[0]!.tokensIn).toBe(100)
    expect(msgs[0]!.tokensOut).toBe(20)

    const decisions = ctx.repos.decisions.listByRoom(ctx.room.id)
    expect(decisions).toHaveLength(1)
    expect(decisions[0]!.body).toContain('采用方案 A')

    expect(ctx.repos.boardItems.listByRoom(ctx.room.id)).toHaveLength(1)

    const record = events(ctx.repos, ctx.room).find((e) => e.kind === 'meeting_stage_result')
    expect(record?.payload.ok).toBe(true)
    expect(record?.payload.trigger).toBe('round_limit')
    expect(record?.payload.counts).toEqual({
      decisions: 1,
      todos: 1,
      openItems: 1,
      assumptions: 1,
    })
  })

  test('空数组：每段写"无"并带原因，不创建决议与看板', async () => {
    const ctx = setup({
      reply: JSON.stringify({
        decisions: [],
        todos: [],
        openItems: [],
        assumptions: [],
        emptyReasons: { decisions: '没有达成任何结论' },
      }),
    })
    await ctx.svc.produce(ctx.room, 'stalled', { round: 1 })

    const text = (JSON.parse(
      ctx.repos.messages.listLatest(ctx.room.id, 10)[0]!.payloadJson,
    ) as { text: string }).text
    expect(text).toContain('无（没有达成任何结论）')
    expect(text).toContain('无（本阶段没有形成该类内容）')
    expect(ctx.repos.decisions.listByRoom(ctx.room.id)).toHaveLength(0)
    expect(ctx.repos.boardItems.listByRoom(ctx.room.id)).toHaveLength(0)

    const record = events(ctx.repos, ctx.room).find((e) => e.kind === 'meeting_stage_result')
    expect(record?.payload.ok).toBe(true)
  })

  test('非法 JSON：记失败事件并投可见提示，不静默', async () => {
    const ctx = setup({ reply: '这不是 JSON' })
    await ctx.svc.produce(ctx.room, 'timeout', { round: 3 })

    const text = (JSON.parse(
      ctx.repos.messages.listLatest(ctx.room.id, 10)[0]!.payloadJson,
    ) as { text: string }).text
    expect(text).toContain('本阶段未能整理出结构化结果')
    const record = events(ctx.repos, ctx.room).find((e) => e.kind === 'meeting_stage_result')
    expect(record?.payload.ok).toBe(false)
  })

  test('无起草/书记/主持人席位：记 skipped，不调用模型', async () => {
    const ctx = setup({ seat: false })
    await ctx.svc.produce(ctx.room, 'round_limit', { round: 1 })
    expect(ctx.repos.messages.listLatest(ctx.room.id, 10)).toHaveLength(0)
    const skipped = events(ctx.repos, ctx.room).find((e) => e.kind === 'meeting_stage_result')
    expect(skipped?.payload.reason).toBe('no_seat')
  })

  test('配置了落盘目录：阶段结果写成房间文档', async () => {
    const ctx = setup({ reply: JSON.stringify(validResult), withFiles: true })
    await ctx.svc.produce(ctx.room, 'round_limit', { round: 4 })
    const docs = ctx.repos.roomDocs.listByRoom(ctx.room.id)
    expect(docs).toHaveLength(1)
    expect(docs[0]!.title).toContain('会议阶段结果')
    expect(docs[0]!.title).toContain('第 4 轮')
  })

  test('主持人记录的假设：注入请求并统一请真人确认，起草人漏写也不丢', async () => {
    const captured: string[] = []
    const ctx = setup({
      reply: JSON.stringify({ decisions: [], todos: [], openItems: [], assumptions: [] }),
      captured,
    })
    await ctx.svc.produce(ctx.room, 'stalled', {
      round: 2,
      assumptions: [{ text: '预算按 5 万元估', basis: '历史项目惯例' }],
    })

    expect(captured[0]).toContain('预算按 5 万元估')
    const text = (JSON.parse(
      ctx.repos.messages.listLatest(ctx.room.id, 10)[0]!.payloadJson,
    ) as { text: string }).text
    expect(text).toContain('我假设了什么，请确认')
    expect(text).toContain('预算按 5 万元估')
    const record = events(ctx.repos, ctx.room).find((e) => e.kind === 'meeting_stage_result')
    expect(record?.payload.counts.assumptions).toBe(1)
  })
})
