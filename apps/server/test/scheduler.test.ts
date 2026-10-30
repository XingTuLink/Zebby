import { afterEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { ensureDefaults } from '../src/domain.js'
import {
  TASK_DAILY_RUN_MAX,
  TASK_LATE_GRACE_MS,
  decideDue,
  nextRunAfter,
  TaskScheduler,
  validateSchedule,
} from '../src/domain/scheduler.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup() {
  dbPath = join(tmpdir(), `zebby-scheduler-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  ensureDefaults(repos)
  const workspaceId = repos.workspaces.list()[0]!.id
  const room = repos.rooms.create({
    workspaceId,
    title: '定时任务房间',
    mode: 'free',
    createdBy: 'u1',
  })
  return { repos, room }
}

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

function createTask(
  repos: ReturnType<typeof createRepositories>,
  roomId: string,
  patch: { nextRunAt: Date; catchUp?: 'skip' | 'once'; cronExpr?: string },
) {
  return repos.roomTasks.create({
    roomId,
    name: '每日速递',
    description: '搜集竞品动态',
    cronExpr: patch.cronExpr ?? '30 9 * * *',
    timezone: 'Asia/Shanghai',
    executorPersonaId: null,
    reviewMode: 'none',
    reviewerPersonaId: null,
    catchUp: patch.catchUp ?? 'skip',
    outputSpecJson: '{}',
    enabled: true,
    nextRunAt: patch.nextRunAt,
    createdByUserId: 'u1',
  })
}

describe('cron 下次运行时间', () => {
  test('按任务时区计算跨日', () => {
    const next = nextRunAfter('30 9 * * *', 'Asia/Shanghai', new Date('2026-10-30T01:30:00Z'))
    expect(next?.toISOString()).toBe('2026-10-31T01:30:00.000Z')
  })

  test('夏令时跳变：不存在的 2:30 落到切换时刻', () => {
    const next = nextRunAfter('30 2 * * *', 'America/New_York', new Date('2026-03-07T07:30:00Z'))
    expect(next?.toISOString()).toBe('2026-03-08T07:00:00.000Z')
    const after = nextRunAfter('30 2 * * *', 'America/New_York', next!)
    expect(after?.toISOString()).toBe('2026-03-09T06:30:00.000Z')
  })

  test('非法表达式返回 null', () => {
    expect(nextRunAfter('not a cron', 'Asia/Shanghai', new Date())).toBeNull()
  })
})

describe('调度校验', () => {
  test('cron 非法被拦截', () => {
    expect(validateSchedule('x * *', 'Asia/Shanghai')).toEqual({
      ok: false,
      reason: 'cron-invalid',
    })
  })

  test('间隔小于 15 分钟被拦截', () => {
    expect(validateSchedule('* * * * *', 'Asia/Shanghai')).toEqual({
      ok: false,
      reason: 'interval-too-short',
    })
  })

  test('正常表达式给出首次运行时刻', () => {
    const result = validateSchedule('30 9 * * *', 'Asia/Shanghai', new Date('2026-10-30T00:00:00Z'))
    expect(result.ok && result.nextRunAt.toISOString()).toBe('2026-10-30T01:30:00.000Z')
  })
})

describe('到期判定', () => {
  const base = {
    nextRunAt: new Date('2026-10-30T01:30:00Z'),
    catchUp: 'skip' as const,
  } as const

  test('抖动容忍内按 schedule 执行', () => {
    const task = base as never
    const decision = decideDue(task, new Date(base.nextRunAt.getTime() + 60_000))
    expect(decision).toEqual({
      kind: 'run',
      trigger: 'schedule',
      scheduledFor: base.nextRunAt,
    })
  })

  test('错过且 catchUp=skip 记录跳过', () => {
    const task = { ...base, catchUp: 'skip' } as never
    const decision = decideDue(
      task,
      new Date(base.nextRunAt.getTime() + TASK_LATE_GRACE_MS + 60_000),
    )
    expect(decision).toEqual({
      kind: 'skip',
      reason: 'missed-window',
      scheduledFor: base.nextRunAt,
    })
  })

  test('错过但 catchUp=once 在 2 小时内补跑，超窗跳过', () => {
    const task = { ...base, catchUp: 'once' } as never
    const inWindow = decideDue(task, new Date(base.nextRunAt.getTime() + 30 * 60_000))
    expect(inWindow).toEqual({
      kind: 'run',
      trigger: 'catchup',
      scheduledFor: base.nextRunAt,
    })
    const outWindow = decideDue(task, new Date(base.nextRunAt.getTime() + 3 * 60 * 60_000))
    expect(outWindow?.kind).toBe('skip')
  })
})

describe('DB claim 与 tick', () => {
  test('条件更新只成功一次', () => {
    const { repos, room } = setup()
    const scheduledFor = new Date()
    const task = createTask(repos, room.id, { nextRunAt: scheduledFor })
    const next = new Date(scheduledFor.getTime() + 24 * 60 * 60_000)
    expect(repos.roomTasks.claimNextRun(task.id, scheduledFor, next)).toBe(true)
    expect(repos.roomTasks.claimNextRun(task.id, scheduledFor, next)).toBe(false)
    expect(repos.roomTasks.get(task.id)?.nextRunAt?.getTime()).toBe(next.getTime())
  })

  test('错过排期落 skipped 并推进 nextRunAt', async () => {
    const { repos, room } = setup()
    const now = new Date('2026-10-30T06:00:00Z')
    const task = createTask(repos, room.id, {
      nextRunAt: new Date(now.getTime() - 3 * 60 * 60_000),
      catchUp: 'skip',
    })
    const scheduler = new TaskScheduler(repos, { now: () => now })
    await scheduler.tick()
    const runs = repos.roomTaskRuns.listByTask(task.id)
    expect(runs).toHaveLength(1)
    expect(runs[0]!.status).toBe('skipped')
    expect(runs[0]!.error).toBe('missed-window')
    expect(repos.roomTasks.get(task.id)?.nextRunAt?.getTime()).toBeGreaterThan(now.getTime())
  })

  test('并发 tick 只执行一次', async () => {
    const { repos, room } = setup()
    const now = new Date('2026-10-30T01:50:00Z')
    createTask(repos, room.id, {
      nextRunAt: new Date('2026-10-30T01:30:00Z'),
      catchUp: 'once',
    })
    let calls = 0
    let trigger = ''
    const runner = async () => {
      calls += 1
      trigger = 'catchup'
    }
    const a = new TaskScheduler(repos, { now: () => now, runner })
    const b = new TaskScheduler(repos, { now: () => now, runner })
    await Promise.all([a.tick(), b.tick()])
    expect(calls).toBe(1)
    expect(trigger).toBe('catchup')
  })

  test('超过每日上限记 skipped', async () => {
    const { repos, room } = setup()
    const now = new Date('2026-10-30T01:31:00Z')
    const task = createTask(repos, room.id, {
      nextRunAt: new Date('2026-10-30T01:30:00Z'),
    })
    for (let i = 0; i < TASK_DAILY_RUN_MAX; i += 1) {
      repos.roomTaskRuns.create({
        taskId: task.id,
        roomId: room.id,
        status: 'succeeded',
        trigger: 'manual',
        startedAt: now,
        finishedAt: now,
        createdAt: new Date(now.getTime() - 60_000),
      })
    }
    let calls = 0
    const scheduler = new TaskScheduler(repos, {
      now: () => now,
      runner: async () => {
        calls += 1
      },
    })
    await scheduler.tick()
    expect(calls).toBe(0)
    expect(repos.roomTaskRuns.latestByTask(task.id)?.error).toBe('daily-limit')
  })
})
