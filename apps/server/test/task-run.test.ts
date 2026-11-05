import { afterEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import type { RoomRow } from '@zebby/db'
import type { TaskInvokeResult } from '../src/speech/invoke.js'
import type { RoomHub } from '../src/ws/room-channel.js'
import {
  TaskRunService,
  validateTaskOutput,
  type TaskExecutor,
} from '../src/domain/task-run.js'
import { parsePlanDraft } from '../src/domain/plan.js'
import { taskRunNow, taskUpdate } from '../src/tools/task.js'
import { BuiltinTools } from '../src/tools/builtin.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟释放
    }
  }
})

/** 静默收集广播事件，专注验证落库与状态 */
const fakeHub = {
  sinkFor: () => ({ emit: () => undefined }),
} as unknown as RoomHub

function setup() {
  dbPath = join(tmpdir(), `zebby-task-run-${randomUUID()}.db`)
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
  const room = repos.rooms.create({
    workspaceId: ws.id,
    title: '任务房间',
    mode: 'free',
    createdBy: 'u1',
  })
  const executor = repos.personas.create({
    workspaceId: ws.id,
    modelConfigId: cfg.id,
    name: '执行人',
  })
  const reviewer = repos.personas.create({
    workspaceId: ws.id,
    modelConfigId: cfg.id,
    name: '审阅人',
  })
  const outOfRoom = repos.personas.create({
    workspaceId: ws.id,
    modelConfigId: cfg.id,
    name: '不在席',
  })
  for (const persona of [executor, reviewer]) {
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: persona.name,
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
  }

  function createTask(patch: {
    executorPersonaId?: string | null
    reviewMode?: 'none' | 'persona' | 'human'
    reviewerPersonaId?: string | null
    outputSpecJson?: string
    name?: string
    description?: string
  } = {}) {
    return repos.roomTasks.create({
      roomId: room.id,
      name: patch.name ?? '每日速递',
      description: patch.description ?? '搜集竞品动态',
      cronExpr: '30 9 * * *',
      timezone: 'Asia/Shanghai',
      executorPersonaId:
        patch.executorPersonaId === undefined ? executor.id : patch.executorPersonaId,
      reviewMode: patch.reviewMode ?? 'none',
      reviewerPersonaId: patch.reviewerPersonaId ?? null,
      catchUp: 'skip',
      outputSpecJson: patch.outputSpecJson ?? '{}',
      enabled: true,
      nextRunAt: new Date('2026-10-31T01:30:00Z'),
      createdByUserId: 'u1',
    })
  }

  return { repos, room, executor, reviewer, outOfRoom, createTask }
}

/** 假执行器：记录调用次数，按目标分身决定返回内容 */
function makeExecutor(options: {
  text?: (targetName: string, call: number) => TaskInvokeResult
  precheck?: () => string | null
}) {
  const calls: { name: string; silent: boolean }[] = []
  const executor: TaskExecutor & { calls: typeof calls } = {
    calls,
    precheck: () => options.precheck?.() ?? null,
    async runTask(_room, target, _context, opts) {
      calls.push({ name: target.persona.name, silent: Boolean(opts?.silent) })
      const call = calls.filter((c) => c.name === target.persona.name).length
      return (
        options.text?.(target.persona.name, call) ?? {
          messageId: null,
          outcome: 'spoken',
          text: '有效产出',
        }
      )
    },
  }
  return executor
}

function spoke(text: string): TaskInvokeResult {
  return { messageId: null, outcome: 'spoken', text }
}

const VALID_OUTPUT =
  '竞品 A 今天发布了新版本，价格调整为 99 元 https://example.com/a ，日期 2026-10-30。\n- 更新一\n- 更新二'

describe('确定性校验', () => {
  test('按 outputSpec 检出缺失项', () => {
    const result = validateTaskOutput('没有链接也没有日期的段落', {
      requireSources: true,
      requireDate: true,
    })
    expect(result.ok).toBe(false)
    expect(result.issues).toContain('sources')
    expect(result.issues).toContain('date')
  })

  test('满足要求时通过', () => {
    const result = validateTaskOutput(VALID_OUTPUT, {
      requireSummary: true,
      requireSources: true,
      requireDate: true,
      minItems: 2,
    })
    expect(result.ok).toBe(true)
  })
})

describe('执行链', () => {
  test('校验失败补跑一次后进入待审，不无限重试', async () => {
    const { repos, room, createTask } = setup()
    const task = createTask({ outputSpecJson: JSON.stringify({ requireSources: true }) })
    const executor = makeExecutor({ text: () => spoke('只有一段结论，没有来源链接。') })
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    expect(executor.calls).toHaveLength(2)
    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('needs_review')
    expect(JSON.parse(run?.validationJson ?? '{}').issues).toContain('sources')
    expect(run?.summaryText).toContain('只有一段结论')
  })

  test('补跑通过则完成并上墙任务卡', async () => {
    const { repos, room, createTask } = setup()
    const task = createTask({ outputSpecJson: JSON.stringify({ requireSources: true }) })
    const executor = makeExecutor({
      text: (_name, call) => spoke(call === 1 ? '第一版没有来源链接。' : VALID_OUTPUT),
    })
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    expect(executor.calls).toHaveLength(2)
    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('succeeded')
    const cards = repos.messages.listLatest(room.id, 10).filter((m) => m.type === 'task_run')
    expect(cards).toHaveLength(1)
    expect(JSON.parse(cards[0]!.payloadJson)).toMatchObject({
      type: 'task_run',
      taskId: task.id,
      status: 'succeeded',
    })
  })

  test('定时触发只调用执行人一次，不接龙', async () => {
    const { repos, createTask } = setup()
    const task = createTask()
    const executor = makeExecutor({})
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)
    expect(executor.calls).toEqual([{ name: '执行人', silent: false }])
    expect(repos.roomTaskRuns.latestByTask(task.id)?.status).toBe('succeeded')
  })

  test('执行人缺失时跳过，不换人执行', async () => {
    const { repos, createTask } = setup()
    const task = createTask({ executorPersonaId: null })
    const executor = makeExecutor({})
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    expect(executor.calls).toHaveLength(0)
    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('skipped')
    expect(run?.error).toBe('executor-missing')
  })

  test('预算触顶时跳过并记录原因', async () => {
    const { repos, createTask } = setup()
    const task = createTask()
    const executor = makeExecutor({ precheck: () => 'budget-exceeded' })
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    expect(executor.calls).toHaveLength(0)
    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('skipped')
    expect(run?.error).toBe('budget-exceeded')
  })

  test('审阅人不在席时降级为不审阅', async () => {
    const { repos, createTask, outOfRoom } = setup()
    const task = createTask({ reviewMode: 'persona', reviewerPersonaId: outOfRoom.id })
    const executor = makeExecutor({})
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    expect(executor.calls).toHaveLength(1)
    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('succeeded')
    expect(run?.degradedReason).toBe('reviewer-missing')
  })

  test('审阅意见只附在任务卡，不改变执行人正文', async () => {
    const { repos, room, createTask, reviewer } = setup()
    const task = createTask({ reviewMode: 'persona', reviewerPersonaId: reviewer.id })
    const executor = makeExecutor({
      text: (name) => spoke(name === '审阅人' ? '来源可以，建议补充价格对比。' : VALID_OUTPUT),
    })
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('succeeded')
    expect(run?.reviewNote).toBe('来源可以，建议补充价格对比。')
    const card = repos.messages
      .listLatest(room.id, 10)
      .find((m) => m.type === 'task_run')
    expect(JSON.parse(card!.payloadJson).reviewerName).toBe('审阅人')
  })
})

describe('计划与重规划', () => {
  /** 多步计划：先检索、再汇总 */
  const TWO_STEPS = JSON.stringify({
    steps: [
      { title: '检索竞品动态', instruction: '搜集近一周的版本与价格变化' },
      { title: '汇总成日报', instruction: '整理成条目，附来源与日期' },
    ],
  })
  /** 重规划只补一步 */
  const ONE_STEP = JSON.stringify({
    steps: [{ title: '补齐来源', instruction: '为已有结论补充可核验的来源链接' }],
  })
  /** 足够长且含多步线索，才触发规划门槛 */
  const COMPLEX_DESCRIPTION =
    '先检索竞品近一周的版本与价格变化，再核对发布时间是否准确，最后汇总成每日速递并附来源链接'

  /** 记录静默/隐藏调用的假执行器，用来验证规划、步骤与收口顺序 */
  function makePlannedExecutor(
    script: (call: { index: number; silent: boolean; quiet: boolean }) => TaskInvokeResult,
  ) {
    const calls: { name: string; silent: boolean; quiet: boolean }[] = []
    const executor: TaskExecutor & { calls: typeof calls } = {
      calls,
      precheck: () => null,
      async runTask(_room, target, _context, opts) {
        const call = {
          name: target.persona.name,
          silent: Boolean(opts?.silent),
          quiet: Boolean(opts?.quiet),
        }
        calls.push(call)
        return script({ index: calls.length, silent: call.silent, quiet: call.quiet })
      },
    }
    return executor
  }

  test('复杂任务先规划，再按步执行并落库', async () => {
    const { repos, room, createTask } = setup()
    const task = createTask({
      description: COMPLEX_DESCRIPTION,
      outputSpecJson: JSON.stringify({ requireSources: true }),
    })
    const executor = makePlannedExecutor((call) => {
      if (call.silent) return spoke(TWO_STEPS)
      // 中间步骤给可用产出，最后一步给完整交付物
      return spoke(call.quiet ? '竞品 A 发布了 v2.1，价格下调到 99 元' : VALID_OUTPUT)
    })
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    expect(executor.calls.map((call) => [call.silent, call.quiet])).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ])
    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('succeeded')

    const plan = repos.plans.latestByTask(task.id)
    expect(plan?.status).toBe('succeeded')
    expect(plan?.revision).toBe(0)
    expect(repos.plans.listSteps(plan!.id).map((step) => step.status)).toEqual([
      'succeeded',
      'succeeded',
    ])

    const card = repos.messages
      .listLatest(room.id, 10)
      .find((message) => message.type === 'task_run')
    const payload = JSON.parse(card!.payloadJson)
    expect(payload.plan.steps).toHaveLength(2)
    expect(payload.plan.status).toBe('succeeded')
  })

  test('步骤失败后带证据重规划一次并完成', async () => {
    const { repos, createTask } = setup()
    const task = createTask({
      description: COMPLEX_DESCRIPTION,
      outputSpecJson: JSON.stringify({ requireSources: true }),
    })
    const executor = makePlannedExecutor((call) => {
      if (call.silent) return spoke(call.index === 4 ? ONE_STEP : TWO_STEPS)
      if (call.quiet) return spoke('竞品 A 发布了 v2.1')
      // 首版最后一步缺少来源 → 触发重规划；重规划后的步骤给完整交付物
      return spoke(call.index === 3 ? '只有结论，没有来源链接。' : VALID_OUTPUT)
    })
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    // 规划 → 两步 → 重规划 → 补一步
    expect(executor.calls).toHaveLength(5)
    const run = repos.roomTaskRuns.latestByTask(task.id)
    expect(run?.status).toBe('succeeded')

    const plans = repos.plans.latestByTaskRun(run!.id)
    expect(plans?.revision).toBe(1)
    expect(plans?.status).toBe('succeeded')
    expect(repos.plans.listSteps(plans!.id).map((step) => step.status)).toEqual(['succeeded'])
  })

  test('规划只拆出一步时退回单次执行，不留下空计划', async () => {
    const { repos, createTask } = setup()
    const task = createTask({
      description: COMPLEX_DESCRIPTION,
      outputSpecJson: JSON.stringify({ requireSources: true }),
    })
    const executor = makePlannedExecutor((call) =>
      spoke(call.silent ? ONE_STEP : VALID_OUTPUT),
    )
    const service = new TaskRunService(repos, executor, fakeHub)
    await service.run(task, 'schedule', task.nextRunAt)

    expect(executor.calls).toHaveLength(2)
    expect(repos.roomTaskRuns.latestByTask(task.id)?.status).toBe('succeeded')
    expect(repos.plans.latestByTask(task.id)).toBeNull()
  })

  test('规划输出容忍代码围栏与非 JSON 前缀', () => {
    const wrapped = '计划如下：\n```json\n' + TWO_STEPS + '\n```'
    const draft = parsePlanDraft(wrapped)
    expect(draft?.steps.map((step) => step.title)).toEqual(['检索竞品动态', '汇总成日报'])
    expect(parsePlanDraft('这一步无法拆成 JSON')).toBeNull()
  })
})

describe('任务工具', () => {
  function toolContext(room: RoomRow, personaId: string, configAccess: boolean) {
    return {
      room,
      personaId,
      messageId: 'm1',
      configAccess,
    }
  }

  test('分身或普通成员调用被拒绝', async () => {
    const { repos, room, executor } = setup()
    const tools = new BuiltinTools(repos, join(tmpdir(), `zebby-tools-${randomUUID()}`))
    const denied = await tools.run(
      'task.create',
      { name: '任务', description: '说明', cronExpr: '30 9 * * *' },
      { ...toolContext(room, executor.id, false) },
    )
    expect(denied.isError).toBe(true)
    expect(denied.text).toContain('未获授权')
  })

  test('管理员可生成创建草案但不落库', async () => {
    const { repos, room, executor } = setup()
    const tools = new BuiltinTools(repos, join(tmpdir(), `zebby-tools-${randomUUID()}`))
    const result = await tools.run(
      'task.create',
      {
        name: '竞品日报',
        description: '搜集竞品动态',
        cronExpr: '30 9 * * *',
        executorPersonaId: executor.id,
      },
      toolContext(room, executor.id, true),
    )
    expect(result.isError).toBe(false)
    expect(repos.roomTasks.listByRoom(room.id, true)).toHaveLength(0)
  })

  test('修改只生成草案，确认前不写库', () => {
    const { repos, room, createTask } = setup()
    const task = createTask()
    const result = taskUpdate(repos, room, { taskId: task.id, name: '新名字' })
    expect(result.isError).toBe(false)
    expect(repos.roomTasks.get(task.id)?.name).toBe('每日速递')
  })

  test('runNow 立即执行一次且不改 cron 与下次排期', () => {
    const { repos, room, createTask } = setup()
    const task = createTask()
    const before = repos.roomTasks.get(task.id)!
    let ran: string | null = null
    const result = taskRunNow(repos, room, { taskId: task.id }, (t) => {
      ran = t.id
    })
    expect(result.isError).toBe(false)
    expect(ran ?? '').toBe(task.id)
    const after = repos.roomTasks.get(task.id)!
    expect(after.cronExpr).toBe(before.cronExpr)
    expect(after.nextRunAt?.getTime()).toBe(before.nextRunAt?.getTime())
  })
})
