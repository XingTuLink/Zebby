import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ModelConfigRow, PersonaRow, RoomRow } from '@zebby/db'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@zebby/db'
import { RoomHub } from '../src/ws/room-channel.js'
import {
  MeetingActionService,
  type CallOnHandler,
  type SpeakerSeat,
} from '../src/speech/meeting-actions.js'
import type { DraftService } from '../src/speech/decision.js'
import { extractTrailingFunctionBlocks } from '../src/speech/function-blocks.js'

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

interface Seat {
  persona: PersonaRow
  memberId: string
}

function setup() {
  dbPath = join(tmpdir(), `zebby-func-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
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

  const addSeat = (name: string, seatRole: string | null): Seat => {
    const persona = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name })
    const m = repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: name,
      ...(seatRole ? { seatRole } : {}),
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    return { persona, memberId: m.id }
  }

  const fac = addSeat('主持席', 'facilitator')
  const clerk = addSeat('书记席', 'clerk')
  const drafter = addSeat('起草席', 'draftsperson')
  const plain = addSeat('普通分身', null)

  const calls: Array<{ persona: PersonaRow; config: ModelConfigRow; task?: string }> = []
  const callOn: CallOnHandler = (persona, config, task) => {
    calls.push({ persona, config, ...(task !== undefined ? { task } : {}) })
  }
  const inner = new MeetingActionService(repos, hub)
  // 点名现在只收集、不直接发起生成，测试里统一注入收集回调
  const svc = {
    apply: (room: RoomRow, messageId: string, seat: SpeakerSeat, raw: string) =>
      inner.apply(room, messageId, seat, raw, { onCallOn: callOn }),
  } as unknown as MeetingActionService
  return { repos, room, hub, fac, clerk, drafter, plain, cfg, svc, calls }
}

type Ctx = ReturnType<typeof setup>

function fence(tag: string, json: unknown): string {
  return `正文发言。\n\n\`\`\`${tag}\n${JSON.stringify(json)}\n\`\`\``
}

const events = (repos: Repositories, room: RoomRow) =>
  repos.eventLogs.listByRoom(room.id).map((e) => ({ kind: e.kind, payload: JSON.parse(e.payloadJson) }))

describe('extractTrailingFunctionBlocks', () => {
  test('末尾连续多块按序剥离；短横替代容忍；非末尾块不动', () => {
    const raw =
      '开头\n```zebby–fac\n{}\n```\n中间 ```zebby-board\n{}\n``` 结尾文字'
    const r = extractTrailingFunctionBlocks(raw)
    expect(r.blocks).toHaveLength(0)
    expect(r.text).toBe(raw.trimEnd())

    const two = '发言\n```zebby-fac\n{"actions":[]}\n```\n```zebby–board\n{"ops":[]}\n```'
    const r2 = extractTrailingFunctionBlocks(two)
    expect(r2.blocks.map((b) => b.tag)).toEqual(['zebby-fac', 'zebby-board'])
    expect(r2.text).toBe('发言')
  })

  test('末尾块漏掉闭合围栏时仍剥离，围栏原文不裸露', () => {
    const raw = '正文\n```zebby-write\n{"dir":"报告","file":"a.html"}'
    const r = extractTrailingFunctionBlocks(raw)
    expect(r.text).toBe('正文')
    expect(r.blocks).toEqual([{ tag: 'zebby-write', body: '{"dir":"报告","file":"a.html"}' }])
  })
})

describe('主持人动作白名单', () => {
  test('propose_board_item：建看板、owner 解析到具体席位、围栏剥离', async () => {
    const ctx = setup()
    const out = await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', {
        actions: [{ type: 'propose_board_item', title: '鉴权方案待评估', owner: '书记席' }],
      }),
    )
    expect(out).toBe('正文发言。')
    const items = ctx.repos.boardItems.listByRoom(ctx.room.id)
    expect(items).toHaveLength(1)
    expect(items[0]!.content).toBe('鉴权方案待评估')
    expect(items[0]!.assigneeKind).toBe('account')
    expect(items[0]!.assigneeRef).toBe(ctx.clerk.memberId)
  })

  test('白名单外动作（mute_user）整条拒绝；坏 JSON 剥离降级', async () => {
    const ctx = setup()
    await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', { actions: [{ type: 'mute_user', target: '普通分身' }] }),
    )
    expect(ctx.repos.boardItems.listByRoom(ctx.room.id)).toHaveLength(0)

    const out = await ctx.svc.apply(
      ctx.room,
      'msg-2',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      '纯文本。\n```zebby-fac\n不是JSON\n```',
    )
    expect(out).toBe('纯文本。')
    expect(events(ctx.repos, ctx.room)).toHaveLength(0)
  })

  test('correct_bias 落 facilitator_correct 留痕（不变量 13）', async () => {
    const ctx = setup()
    await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', {
        actions: [
          { type: 'correct_bias', target: '普通分身', violation: '因标签否定论点', instruction: '针对论据回应' },
        ],
      }),
    )
    const ev = events(ctx.repos, ctx.room)
    expect(ev.some((e) => e.kind === 'facilitator_correct')).toBe(true)
    const bias = ev.find((e) => e.kind === 'facilitator_correct')!
    expect(bias.payload.violation).toBe('因标签否定论点')
  })

  test('call_on：解析到在席分身则由代码发起；目标不存在/点自己均不执行', async () => {
    const ctx = setup()
    await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', { actions: [{ type: 'call_on', target: '普通分身' }] }),
    )
    expect(ctx.calls).toHaveLength(1)
    expect(ctx.calls[0]!.persona.id).toBe(ctx.plain.persona.id)

    ctx.calls.length = 0
    await ctx.svc.apply(
      ctx.room,
      'msg-2',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', { actions: [{ type: 'call_on', target: '路人甲' }, { type: 'call_on', target: '主持席' }] }),
    )
    expect(ctx.calls).toHaveLength(0)
  })

  test('call_on：task 透传给编排方并落事件日志；超长 task 整块拒绝', async () => {
    const ctx = setup()
    await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', {
        actions: [{ type: 'call_on', target: '普通分身', task: '先核对鉴权边界再给结论' }],
      }),
    )
    expect(ctx.calls).toHaveLength(1)
    expect(ctx.calls[0]!.task).toBe('先核对鉴权边界再给结论')
    const log = events(ctx.repos, ctx.room).find((e) => e.kind === 'facilitator_call_on')
    expect(log!.payload.task).toBe('先核对鉴权边界再给结论')

    // 201 字的 task 超出上限：整条动作块校验失败，不执行也不留痕
    const before = events(ctx.repos, ctx.room).length
    ctx.calls.length = 0
    await ctx.svc.apply(
      ctx.room,
      'msg-2',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', {
        actions: [{ type: 'call_on', target: '普通分身', task: 'x'.repeat(201) }],
      }),
    )
    expect(ctx.calls).toHaveLength(0)
    expect(events(ctx.repos, ctx.room)).toHaveLength(before)
  })

  test('议程类动作落事件流；客观条件不满足时收尾提议被拒', async () => {
    const ctx: Ctx = setup()
    const results = await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-fac', {
        actions: [
          { type: 'return_to_agenda', item: '鉴权方案' },
          { type: 'pivot_agenda', new_item: '部署问题', parked: '鉴权方案' },
          { type: 'queue_order', order: ['普通分身', '书记席'] },
          { type: 'propose_close', condition: 'converged' },
        ],
      }),
    )
    const kinds = events(ctx.repos, ctx.room).map((e) => e.kind)
    expect(kinds).toContain('facilitator_return_to_agenda')
    expect(kinds).toContain('facilitator_pivot_agenda')
    expect(kinds).toContain('facilitator_queue_order')
    expect(kinds).toContain('facilitator_propose_close_rejected')
    expect(kinds).not.toContain('facilitator_propose_close')
    expect(results).toBe('正文发言。')
  })
})

describe('主持人收尾客观闸门', () => {
  const closeFence = () =>
    fence('zebby-fac', { actions: [{ type: 'propose_close', condition: 'converged' }] })

  test('达到最大轮次：闸门通过，无起草服务时留痕但不起草案', async () => {
    const ctx = setup()
    const room = ctx.repos.rooms.patch(ctx.room.id, { maxRounds: 1 })!
    ctx.repos.eventLogs.append({ roomId: room.id, kind: 'round_started', payload: { round: 1 } })

    const text = await ctx.svc.apply(
      room,
      'msg-1',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      closeFence(),
    )
    expect(text).toBe('正文发言。')
    const ev = events(ctx.repos, room)
    const passed = ev.find((e) => e.kind === 'facilitator_propose_close')
    expect(passed).toBeTruthy()
    expect(passed!.payload.reasons).toContain('max_rounds')
    expect(passed!.payload.outcome).toBe('draft_unavailable')
    expect(ctx.repos.decisions.listByRoom(room.id)).toHaveLength(0)
  })

  test('条件成立且有起草服务：自动产出决议草案', async () => {
    const ctx = setup()
    let drafted = 0
    const svc = new MeetingActionService(ctx.repos, ctx.hub, {
      draft: async () => {
        drafted += 1
        return ctx.repos.decisions.create({
          roomId: ctx.room.id,
          body: '决议草案',
          status: 'draft',
          createdAt: new Date(),
        })
      },
    } as unknown as DraftService)
    const room = ctx.repos.rooms.patch(ctx.room.id, { maxRounds: 1 })!
    ctx.repos.eventLogs.append({ roomId: room.id, kind: 'round_started', payload: { round: 1 } })

    await svc.apply(room, 'msg-1', { personaId: ctx.fac.persona.id, seatRole: 'facilitator' }, closeFence())
    expect(drafted).toBe(1)
  })

  test('已有在途决议：闸门通过但不重复起草', async () => {
    const ctx = setup()
    let drafted = 0
    const svc = new MeetingActionService(ctx.repos, ctx.hub, {
      draft: async () => {
        drafted += 1
        return null
      },
    } as unknown as DraftService)
    const room = ctx.repos.rooms.patch(ctx.room.id, { maxRounds: 1 })!
    ctx.repos.eventLogs.append({ roomId: room.id, kind: 'round_started', payload: { round: 1 } })
    ctx.repos.decisions.create({ roomId: room.id, body: '旧草案', status: 'draft', createdAt: new Date() })

    await svc.apply(room, 'msg-1', { personaId: ctx.fac.persona.id, seatRole: 'facilitator' }, closeFence())
    expect(drafted).toBe(0)
    const passed = events(ctx.repos, room).find((e) => e.kind === 'facilitator_propose_close')
    expect(passed!.payload.outcome).toBe('decision_exists')
  })
})

describe('秘书看板操作', () => {
  test('create/suspend/transfer 经代码执行；模糊 owner 与不存在事项被拒', async () => {
    const ctx = setup()
    await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.clerk.persona.id, seatRole: 'clerk' },
      fence('zebby-board', {
        ops: [
          { op: 'create', title: '事项甲', owner: '秘书' },
          { op: 'create', title: '事项乙', owner: '某人' },
        ],
      }),
    )
    const items = ctx.repos.boardItems.listByRoom(ctx.room.id)
    expect(items).toHaveLength(2)
    const jia = items.find((i) => i.content === '事项甲')!
    const yi = items.find((i) => i.content === '事项乙')!
    expect(jia.assigneeKind).toBe('seat_role')
    expect(jia.assigneeRef).toBe('clerk')
    expect(yi.assigneeKind).toBeNull()

    await ctx.svc.apply(
      ctx.room,
      'msg-2',
      { personaId: ctx.clerk.persona.id, seatRole: 'clerk' },
      fence('zebby-board', {
        ops: [
          { op: 'transfer', item: '事项乙', to: '起草席' },
          { op: 'suspend', item: '事项甲' },
          { op: 'suspend', item: '不存在的事' },
        ],
      }),
    )
    const after = ctx.repos.boardItems.listByRoom(ctx.room.id)
    expect(after.find((i) => i.content === '事项乙')!.assigneeRef).toBe(ctx.drafter.memberId)
    expect(after.find((i) => i.content === '事项甲')!.status).toBe('suspended')
    const kinds = events(ctx.repos, ctx.room).map((e) => e.kind)
    expect(kinds).toContain('clerk_board_transfer')
    expect(kinds).toContain('clerk_board_suspend')
  })
})

describe('起草人元数据与职能隔离', () => {
  test('zebby-draft 合法落 draft_metadata；非法拒绝', async () => {
    const ctx = setup()
    await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.drafter.persona.id, seatRole: 'draftsperson' },
      fence('zebby-draft', { topic: '鉴权选型', decisions: 2, objections: 1, non_respondents: ['普通分身'] }),
    )
    const ev = events(ctx.repos, ctx.room)
    expect(ev.some((e) => e.kind === 'draft_metadata')).toBe(true)

    const before = ev.length
    await ctx.svc.apply(
      ctx.room,
      'msg-2',
      { personaId: ctx.drafter.persona.id, seatRole: 'draftsperson' },
      fence('zebby-draft', { topic: 'x', decisions: -1, objections: 0, non_respondents: [] }),
    )
    expect(events(ctx.repos, ctx.room)).toHaveLength(before)
  })

  test('非对应职能席的块只剥离不执行', async () => {
    const ctx = setup()
    const out = await ctx.svc.apply(
      ctx.room,
      'msg-1',
      { personaId: ctx.plain.persona.id, seatRole: null },
      fence('zebby-fac', { actions: [{ type: 'propose_close', condition: 'timeout' }] }),
    )
    expect(out).toBe('正文发言。')
    expect(events(ctx.repos, ctx.room)).toHaveLength(0)

    // 主持人发秘书块同样不执行
    await ctx.svc.apply(
      ctx.room,
      'msg-2',
      { personaId: ctx.fac.persona.id, seatRole: 'facilitator' },
      fence('zebby-board', { ops: [{ op: 'create', title: '越权事项' }] }),
    )
    expect(ctx.repos.boardItems.listByRoom(ctx.room.id)).toHaveLength(0)
  })
})
