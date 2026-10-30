import { Cron } from 'croner'
import type { RoomTaskRow, Repositories } from '@zebby/db'
import type { TaskRunTrigger } from '@zebby/shared'

/** 调度器 tick 间隔：每分钟检查一次到期任务 */
export const TASK_TICK_INTERVAL_MS = 60_000
/** 正常 tick 抖动容忍：超过该时长未运行视为错过排期 */
export const TASK_LATE_GRACE_MS = 5 * 60_000
/** 补跑窗口：错过超过 2 小时直接跳过，避免开机后集中执行堆积任务 */
export const TASK_CATCHUP_WINDOW_MS = 2 * 60 * 60_000
/** 单任务 24 小时内实际执行上限 */
export const TASK_DAILY_RUN_MAX = 24
/** 创建时允许的最小 cron 间隔 */
export const TASK_MIN_INTERVAL_MS = 15 * 60_000
/** 单次 tick 最多处理的任务数 */
const TASK_TICK_BATCH = 50

export type ScheduleValidation =
  | { ok: true; nextRunAt: Date }
  | { ok: false; reason: 'cron-invalid' | 'interval-too-short' }

/** 按任务时区计算 after 之后的下一次运行时刻；表达式非法返回 null */
export function nextRunAfter(cronExpr: string, timezone: string, after: Date): Date | null {
  try {
    const cron = new Cron(cronExpr, { timezone, paused: true })
    const next = cron.nextRun(after)
    return next ?? null
  } catch {
    return null
  }
}

/**
 * 创建/修改任务时的调度校验：
 * cron 必须能解析，且连续两次运行间隔不小于 15 分钟（护栏）。
 */
export function validateSchedule(
  cronExpr: string,
  timezone: string,
  now = new Date(),
): ScheduleValidation {
  const first = nextRunAfter(cronExpr, timezone, now)
  if (!first) return { ok: false, reason: 'cron-invalid' }
  const second = nextRunAfter(cronExpr, timezone, first)
  if (second && second.getTime() - first.getTime() < TASK_MIN_INTERVAL_MS) {
    return { ok: false, reason: 'interval-too-short' }
  }
  return { ok: true, nextRunAt: first }
}

export type DueDecision =
  | { kind: 'run'; trigger: Extract<TaskRunTrigger, 'schedule' | 'catchup'>; scheduledFor: Date }
  | { kind: 'skip'; reason: 'missed-window'; scheduledFor: Date }

/**
 * 单次到期判定：正常抖动按 schedule 执行；错过在补跑窗口内按 catchup 执行，
 * 超出窗口或任务配置 skip 时记录跳过。
 */
export function decideDue(task: RoomTaskRow, now: Date): DueDecision | null {
  if (!task.nextRunAt) return null
  const scheduledFor = task.nextRunAt
  const lateBy = now.getTime() - scheduledFor.getTime()
  if (lateBy <= TASK_LATE_GRACE_MS) return { kind: 'run', trigger: 'schedule', scheduledFor }
  if (task.catchUp === 'once' && lateBy <= TASK_CATCHUP_WINDOW_MS) {
    return { kind: 'run', trigger: 'catchup', scheduledFor }
  }
  return { kind: 'skip', reason: 'missed-window', scheduledFor }
}

export interface TaskSchedulerOptions {
  /** 测试注入时钟 */
  now?: () => Date
  /** 到期执行入口（T4 注入执行链）；未注入时只推进排期 */
  runner?: (
    task: RoomTaskRow,
    trigger: Extract<TaskRunTrigger, 'schedule' | 'catchup'>,
    scheduledFor: Date,
  ) => Promise<void>
  /** 跳过记录落库后的通知（面板据此刷新） */
  onSkipped?: (runId: string, task: RoomTaskRow) => void
  tickIntervalMs?: number
  onError?: (err: unknown, task?: RoomTaskRow) => void
  logger?: (message: string) => void
}

/**
 * 房间定时任务调度器：进程内每分钟 tick，按 nextRunAt 取到期任务。
 * 单进程假设下靠 DB claim 防重复：条件更新 nextRunAt 成功者才执行。
 */
export class TaskScheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false

  constructor(
    private readonly repos: Repositories,
    private readonly options: TaskSchedulerOptions = {},
  ) {}

  start(): void {
    if (this.timer) return
    void this.tick()
    this.timer = setInterval(() => {
      void this.tick()
    }, this.options.tickIntervalMs ?? TASK_TICK_INTERVAL_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  /** 一次完整扫描；重入时直接返回（DB claim 仍作为跨进程兜底） */
  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const now = this.now()
      const due = this.repos.roomTasks.listDue(now, TASK_TICK_BATCH)
      for (const task of due) {
        try {
          await this.processTask(task, now)
        } catch (err) {
          this.options.onError?.(err, task)
        }
      }
    } finally {
      this.ticking = false
    }
  }

  private now(): Date {
    return this.options.now?.() ?? new Date()
  }

  private async processTask(task: RoomTaskRow, now: Date): Promise<void> {
    const next = nextRunAfter(task.cronExpr, task.timezone, now)
    if (!next) {
      // 表达式损坏：停排期并保留任务行，等待房主修正；不删除
      this.repos.roomTasks.patch(task.id, { nextRunAt: null })
      this.options.logger?.(`[zebby-server] 任务 ${task.id} cron 无法解析，已暂停排期`)
      return
    }

    const decision = decideDue(task, now)
    if (!decision) return

    // 每日上限：只计实际执行，跳过的运行不占用配额
    if (decision.kind === 'run') {
      const executed = this.repos.roomTasks.countRunsSince(
        task.id,
        new Date(now.getTime() - 24 * 60 * 60_000),
      )
      if (executed >= TASK_DAILY_RUN_MAX) {
        this.claimAndSkip(task, decision.scheduledFor, next, 'daily-limit', now)
        return
      }
    }

    if (decision.kind === 'skip') {
      this.claimAndSkip(task, decision.scheduledFor, next, decision.reason, now)
      return
    }

    // 抢排期：抢不到说明另一 tick/实例已推进 nextRunAt，放弃本次
    if (!this.repos.roomTasks.claimNextRun(task.id, decision.scheduledFor, next)) return
    if (!this.options.runner) {
      this.options.logger?.(
        `[zebby-server] 任务 ${task.id} 到期（${decision.trigger}），未接入执行链`,
      )
      return
    }
    await this.options.runner(task, decision.trigger, decision.scheduledFor)
  }

  /** 先抢占排期再落跳过记录，保证并发 tick 只写一条 */
  private claimAndSkip(
    task: RoomTaskRow,
    scheduledFor: Date,
    next: Date,
    reason: string,
    now: Date,
  ): void {
    if (!this.repos.roomTasks.claimNextRun(task.id, scheduledFor, next)) return
    const run = this.repos.roomTaskRuns.create({
      taskId: task.id,
      roomId: task.roomId,
      status: 'skipped',
      trigger: 'schedule',
      scheduledFor,
      finishedAt: now,
      error: reason,
      createdAt: now,
    })
    this.repos.roomTasks.recordLastRun(task.id, 'skipped', now)
    this.options.onSkipped?.(run.id, task)
  }
}
