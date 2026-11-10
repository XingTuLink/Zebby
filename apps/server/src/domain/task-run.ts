import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  MessageRow,
  Repositories,
  RoomRow,
  RoomTaskRow,
  RoomTaskRunRow,
} from '@zebby/db'
import {
  PLAN_STEP_SUMMARY_MAX,
  TASK_REVIEW_NOTE_MAX,
  TASK_SUMMARY_MAX,
  taskOutputSpecSchema,
  type PlanBrief,
  type TaskOutputSpec,
  type TaskRunStatus,
  type TaskRunTrigger,
  type TaskValidation,
} from '@zebby/shared'
import type { RoomHub } from '../ws/room-channel.js'
import type { InvokeTarget, TaskInvokeOptions, TaskInvokeResult } from '../speech/invoke.js'
import type { PlanStepSummary, TaskContextOptions, TaskPlanOptions } from '../speech/context.js'
import { PlanService, type PlanBundle } from './plan.js'
import { toMessageDto, toTaskDto, toTaskRunDto } from '../serializers.js'
import {
  ensureWorkspaceDirs,
  resolveRoomWorkspace,
  toDisplayPath,
} from '../tools/workspace.js'

/** 执行链依赖的最小接口：便于用例替换为假实现 */
export interface TaskExecutor {
  /** 受理前预算预检；触顶返回维度键 */
  precheck(room: RoomRow): string | null
  /** 单次可等待执行，返回最终消息与正文 */
  runTask(
    room: RoomRow,
    target: InvokeTarget,
    context: TaskContextOptions,
    options?: TaskInvokeOptions,
  ): Promise<TaskInvokeResult>
}

/** 步骤产出注入后续步骤的上限：够用又不撑爆上下文 */
const PLAN_STEP_OUTPUT_MAX = 2_400
/** 一次运行最多重规划次数：防止失败循环无限烧预算 */
const MAX_PLAN_REPLANS = 1

/** 跳过原因键：与面板/卡片的状态展示共用 */
export type TaskSkipReason =
  | 'task-disabled'
  | 'room-closed'
  | 'executor-missing'
  | 'budget-exceeded'

/**
 * 定时任务执行服务：调度器只负责到期与抢占，这里负责校验、执行与运行记录。
 * 单次执行只调用一次执行人，不进入接龙，也不触发其他分身；
 * 复杂任务先由规划人拆成步骤，再按步串行执行，失败时带证据重规划一次。
 */
export class TaskRunService {
  /** 计划层：复杂任务的拆分、落库与重规划 */
  private readonly plans: PlanService

  constructor(
    private readonly repos: Repositories,
    private readonly executor: TaskExecutor,
    private readonly hub: RoomHub,
    /** 房间文件根目录；提供时完整报告落房间产物目录 */
    private readonly filesDir?: string,
  ) {
    this.plans = new PlanService(repos)
  }

  /** 计划归属：定时任务挂在运行记录下，界面按运行 id 取当前版本 */
  private planSource(task: RoomTaskRow, taskRunId: string) {
    return {
      roomId: task.roomId,
      taskId: task.id,
      taskRunId,
      goal: `${task.name}\n${task.description}`,
    }
  }

  /** 规划调用：静默执行，不产出时间线消息 */
  private planInvoker(
    room: RoomRow,
    target: InvokeTarget,
    task: RoomTaskRow,
    spec: TaskOutputSpec,
  ) {
    return (plan: TaskPlanOptions) =>
      this.executor.runTask(
        room,
        target,
        { name: task.name, description: task.description, outputSpec: spec, plan },
        { silent: true },
      )
  }

  async run(
    task: RoomTaskRow,
    trigger: TaskRunTrigger,
    scheduledFor: Date | null,
  ): Promise<void> {
    if (!task.enabled) {
      this.skip(task, trigger, scheduledFor, 'task-disabled')
      return
    }

    const room = this.repos.rooms.get(task.roomId)
    if (!room || room.status !== 'open') {
      this.skip(task, trigger, scheduledFor, 'room-closed')
      return
    }

    const target = this.resolveExecutor(room, task)
    if (!target) {
      this.skip(task, trigger, scheduledFor, 'executor-missing')
      return
    }

    if (this.executor.precheck(room) !== null) {
      this.skip(task, trigger, scheduledFor, 'budget-exceeded')
      return
    }

    const now = new Date()
    const previous = this.repos.roomTaskRuns.latestByTask(task.id)
    const run = this.repos.roomTaskRuns.create({
      taskId: task.id,
      roomId: task.roomId,
      status: 'running',
      trigger,
      scheduledFor,
      startedAt: now,
      createdAt: now,
    })
    this.repos.roomTasks.recordLastRun(task.id, 'running', now)
    this.broadcast(task.roomId, run, task.id)

    const spec = parseOutputSpec(task.outputSpecJson)
    const context: TaskContextOptions = {
      name: task.name,
      description: task.description,
      outputSpec: spec,
      lastSummary: previous?.summaryText ?? null,
    }

    // 明显的多步任务先规划：计划拆出两步以上才按步执行，否则退回单次执行
    if (shouldPlan(task, spec)) {
      const bundle = await this.plans.start(
        this.planSource(task, run.id),
        this.planInvoker(room, target, task, spec),
      )
      if (bundle) {
        await this.runPlan(task, room, run, target, spec, context, bundle)
        return
      }
    }

    await this.runSingleShot(task, room, run, target, context, spec)
  }

  /** 单次执行：一次调用 + 校验不过时补跑一次；计划不可用时的兜底路径 */
  private async runSingleShot(
    task: RoomTaskRow,
    room: RoomRow,
    run: RoomTaskRunRow,
    target: InvokeTarget,
    context: TaskContextOptions,
    spec: TaskOutputSpec,
  ): Promise<void> {
    const first = await this.execute(task, room, run, target, context)
    if (!first) return
    if (first.outcome !== 'spoken' || first.text.trim().length === 0) {
      this.settleNonSpoken(task, run, first)
      return
    }

    const firstValidation = validateTaskOutput(first.text, spec)
    if (firstValidation.ok) {
      await this.complete(task, room, run, target, first, firstValidation, spec)
      return
    }

    // 校验失败：把缺失项作为反馈补跑一次，仍不通过则进入待审，不无限重试
    const retry = await this.execute(task, room, run, target, {
      ...context,
      retryFeedback: describeValidationIssues(firstValidation.issues, spec),
    })
    if (!retry) return
    if (retry.outcome !== 'spoken' || retry.text.trim().length === 0) {
      this.finalize(task, run, 'needs_review', {
        summaryText: extractSummary(first.text),
        messageId: first.messageId,
        validation: firstValidation,
        error: `retry-${retry.outcome}`,
        productText: first.text,
        finishedAt: new Date(),
      })
      return
    }

    const retryValidation = validateTaskOutput(retry.text, spec)
    await this.complete(task, room, run, target, retry, retryValidation, spec)
  }

  /**
   * 按计划执行：步骤串行，后一步直接使用前序产出。
   * 中间步骤用 quiet 调用（保留工具、不上墙），只有最后一步产出可见；
   * 某步失败或最终校验不过时，带证据重规划一次，仍不行就按现有产出收口。
   */
  private async runPlan(
    task: RoomTaskRow,
    room: RoomRow,
    run: RoomTaskRunRow,
    target: InvokeTarget,
    spec: TaskOutputSpec,
    baseContext: TaskContextOptions,
    initial: PlanBundle,
  ): Promise<void> {
    let bundle = initial
    let priorSteps: PlanStepSummary[] = []
    let replans = 0
    // 只有最后一步的产出才是交付物；中间步骤成功不改变它
    let product: TaskInvokeResult | null = null

    for (;;) {
      let failure: string | null = null
      for (const step of bundle.steps) {
        if (step.status !== 'pending') continue
        const isFinal = step.ordinal === bundle.steps.length
        this.plans.markStep(step, 'running', { startedAt: new Date() })
        const result = await this.runStep(room, target, {
          ...baseContext,
          planStep: {
            index: step.ordinal,
            total: bundle.steps.length,
            title: step.title,
            instruction: step.instruction,
            priorSteps,
            isFinal,
          },
        }, !isFinal)

        const text = result && result.outcome === 'spoken' ? result.text.trim() : ''
        if (!result || text.length === 0) {
          failure = `step-${step.ordinal}-${result?.outcome ?? 'executor-error'}`
          this.plans.markStep(step, 'failed', { error: failure, finishedAt: new Date() })
          break
        }
        const summary = extractSummary(text)?.slice(0, PLAN_STEP_SUMMARY_MAX) ?? null
        this.plans.markStep(step, 'succeeded', { outputSummary: summary, finishedAt: new Date() })
        priorSteps.push({
          title: step.title,
          status: 'succeeded',
          outputSummary: summary,
          outputText: text.slice(0, PLAN_STEP_OUTPUT_MAX),
        })
        if (isFinal) product = result
      }

      // 全部步骤走完：最后一步产出就是交付物，按产出要求做确定性校验
      if (failure === null && product) {
        const validation = validateTaskOutput(product.text, spec)
        if (validation.ok) {
          this.plans.finish(bundle, 'succeeded')
          await this.complete(task, room, run, target, product, validation, spec)
          return
        }
        failure = `validation:${validation.issues.join(',')}`
      }

      // 重规划：把已完成步骤与失败证据交给规划人，只补剩余步骤
      const failureKey = failure ?? 'plan-incomplete'
      if (replans < MAX_PLAN_REPLANS) {
        const next = await this.plans.replan(
          this.planSource(task, run.id),
          bundle,
          priorSteps,
          failureKey.startsWith('validation:')
            ? `产出未通过校验：${describeValidationIssues(
                failureKey.slice('validation:'.length).split(','),
                spec,
              )}`
            : `步骤执行失败：${failureKey}`,
          this.planInvoker(room, target, task, spec),
        )
        if (next) {
          bundle = next
          replans += 1
          product = null
          continue
        }
      }

      // 重规划不可用：已有交付物就按校验结论收口，否则进入待审并保留失败原因
      const validation = product ? validateTaskOutput(product.text, spec) : null
      this.plans.finish(
        bundle,
        failureKey.startsWith('validation:') ? 'succeeded' : 'failed',
        failureKey,
      )
      if (product && validation) {
        await this.complete(task, room, run, target, product, validation, spec)
        return
      }
      this.finalize(task, run, 'needs_review', {
        summaryText: priorSteps[priorSteps.length - 1]?.outputSummary ?? null,
        messageId: null,
        error: failureKey,
        finishedAt: new Date(),
      })
      return
    }
  }

  /** 执行计划中的一步：静默失败不影响其他分支，异常只记日志并返回 null */
  private async runStep(
    room: RoomRow,
    target: InvokeTarget,
    context: TaskContextOptions,
    quiet: boolean,
  ): Promise<TaskInvokeResult | null> {
    try {
      return await this.executor.runTask(room, target, context, quiet ? { quiet: true } : undefined)
    } catch (err) {
      console.error('[zebby-server] 计划步骤执行异常:', err)
      return null
    }
  }

  /** 执行一次并吞掉异常：异常时直接落 failed，调用方据此终止 */
  private async execute(
    task: RoomTaskRow,
    room: RoomRow,
    run: RoomTaskRunRow,
    target: InvokeTarget,
    context: TaskContextOptions,
  ): Promise<TaskInvokeResult | null> {
    try {
      return await this.executor.runTask(room, target, context)
    } catch (err) {
      console.error('[zebby-server] 定时任务执行异常:', err)
      this.finalize(task, run, 'failed', {
        error: 'executor-error',
        finishedAt: new Date(),
      })
      return null
    }
  }

  /**
   * 产出收口：先定基础状态，再按审阅方式补一次审阅。
   * 审阅只产出意见卡，不改执行人正文与状态；审阅人缺失时降级为不审阅并记录原因。
   */
  private async complete(
    task: RoomTaskRow,
    room: RoomRow,
    run: RoomTaskRunRow,
    executor: InvokeTarget,
    product: TaskInvokeResult,
    validation: TaskValidation,
    spec: TaskOutputSpec,
  ): Promise<void> {
    let status: TaskRunStatus = validation.ok ? 'succeeded' : 'needs_review'
    let degradedReason: string | null = null
    let reviewNote: string | null = null

    if (task.reviewMode === 'human') {
      // 人类确认：产出可用也先停在待审，等房主拍板
      status = 'needs_review'
    } else if (task.reviewMode === 'persona') {
      const reviewer = this.resolveReviewer(room, task)
      if (!reviewer) {
        degradedReason = 'reviewer-missing'
      } else if (this.executor.precheck(room) !== null) {
        degradedReason = 'budget-exceeded'
      } else {
        const note = await this.review(task, room, reviewer, executor, product.text, validation, spec)
        if (note === null) degradedReason = 'reviewer-error'
        else reviewNote = note
      }
    }

    this.finalize(task, run, status, {
      summaryText: extractSummary(product.text),
      messageId: product.messageId,
      validation,
      productText: product.text,
      ...(reviewNote ? { reviewNote } : {}),
      ...(degradedReason ? { degradedReason } : {}),
      finishedAt: new Date(),
    })
  }

  /** 一次静默审阅调用：只喂草稿与校验结论，返回意见文本；失败或无输出返回 null */
  private async review(
    task: RoomTaskRow,
    room: RoomRow,
    reviewer: InvokeTarget,
    executor: InvokeTarget,
    draftText: string,
    validation: TaskValidation,
    spec: TaskOutputSpec,
  ): Promise<string | null> {
    const context: TaskContextOptions = {
      name: task.name,
      description: task.description,
      outputSpec: spec,
      review: {
        executorName: executor.persona.name,
        draftText,
        issueSummary: validation.ok
          ? '已通过确定性校验。'
          : describeValidationIssues(validation.issues, spec),
      },
    }
    try {
      const result = await this.executor.runTask(room, reviewer, context, { silent: true })
      if (result.outcome !== 'spoken') return null
      const note = result.text.trim().slice(0, TASK_REVIEW_NOTE_MAX)
      return note.length > 0 ? note : null
    } catch (err) {
      console.error('[zebby-server] 定时任务审阅异常:', err)
      return null
    }
  }

  /** 没有可展示产出时的收口：静默/中止/失败/预检拒绝各自落对应状态 */
  private settleNonSpoken(
    task: RoomTaskRow,
    run: RoomTaskRunRow,
    result: TaskInvokeResult,
  ): void {
    const mapping: Record<string, { status: TaskRunStatus; error: string }> = {
      silenced: { status: 'skipped', error: 'empty-output' },
      aborted: { status: 'failed', error: 'aborted' },
      failed: { status: 'failed', error: 'model-error' },
      'budget-exceeded': { status: 'skipped', error: 'budget-exceeded' },
      'room-closed': { status: 'skipped', error: 'room-closed' },
      spoken: { status: 'skipped', error: 'empty-output' },
    }
    const settled = mapping[result.outcome] ?? { status: 'failed', error: 'unknown' }
    this.finalize(task, run, settled.status, {
      error: settled.error,
      messageId: result.messageId,
      finishedAt: new Date(),
    })
  }

  /** 执行人必须在席、未归档，且绑定的模型配置存在并启用 */
  private resolveExecutor(room: RoomRow, task: RoomTaskRow): InvokeTarget | null {
    if (!task.executorPersonaId) return null
    const persona = this.repos.personas.get(task.executorPersonaId)
    if (!persona || persona.archivedAt) return null
    const config = this.repos.modelConfigs.get(persona.modelConfigId)
    if (!config || !config.enabled) return null
    const seated = this.repos.roomMembers
      .listByRoom(room.id)
      .some((m) => m.memberKind === 'persona' && m.personaId === persona.id)
    return seated ? { persona, config } : null
  }

  /** 审阅人：与执行人同样的在席与配置检查；未配置或不可用时返回 null 交由调用方降级 */
  private resolveReviewer(room: RoomRow, task: RoomTaskRow): InvokeTarget | null {
    if (!task.reviewerPersonaId) return null
    const persona = this.repos.personas.get(task.reviewerPersonaId)
    if (!persona || persona.archivedAt) return null
    const config = this.repos.modelConfigs.get(persona.modelConfigId)
    if (!config || !config.enabled) return null
    const seated = this.repos.roomMembers
      .listByRoom(room.id)
      .some((m) => m.memberKind === 'persona' && m.personaId === persona.id)
    return seated ? { persona, config } : null
  }

  /** 跳过：落一条 skipped 运行记录并刷新任务最近状态 */
  private skip(
    task: RoomTaskRow,
    trigger: TaskRunTrigger,
    scheduledFor: Date | null,
    reason: TaskSkipReason,
  ): void {
    const now = new Date()
    const run = this.repos.roomTaskRuns.create({
      taskId: task.id,
      roomId: task.roomId,
      status: 'skipped',
      trigger,
      scheduledFor,
      finishedAt: now,
      error: reason,
      createdAt: now,
    })
    this.repos.roomTasks.recordLastRun(task.id, 'skipped', now)
    this.broadcast(task.roomId, run, task.id)
  }

  /** 运行收口：写报告与任务卡、更新记录与任务最近状态，并广播变更 */
  private finalize(
    task: RoomTaskRow,
    run: RoomTaskRunRow,
    status: TaskRunStatus,
    patch: {
      summaryText?: string | null
      messageId?: string | null
      validation?: TaskValidation
      error?: string
      degradedReason?: string
      reviewNote?: string
      /** 执行人正文：提供时完整报告落产物目录，并上墙一条任务卡 */
      productText?: string
      finishedAt: Date
    },
  ): void {
    const reportPath = patch.productText
      ? this.writeReport(task, run, patch.productText)
      : null
    const updated = this.repos.roomTaskRuns.patch(run.id, {
      status,
      ...(patch.summaryText !== undefined ? { summaryText: patch.summaryText } : {}),
      ...(patch.messageId ? { messageId: patch.messageId } : {}),
      ...(reportPath ? { reportPath } : {}),
      ...(patch.validation ? { validationJson: JSON.stringify(patch.validation) } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.degradedReason ? { degradedReason: patch.degradedReason } : {}),
      ...(patch.reviewNote ? { reviewNote: patch.reviewNote } : {}),
      finishedAt: patch.finishedAt,
    })
    this.repos.roomTasks.recordLastRun(task.id, status, patch.finishedAt)
    if (!updated) return

    // 任务卡只放摘要、状态与审阅意见，完整报告走产物目录
    const card = this.postCard(task, updated)
    const linked = card
      ? (this.repos.roomTaskRuns.patch(run.id, { messageId: card.id }) ?? updated)
      : updated
    if (card) this.hub.sinkFor(task.roomId).emit('message.created', { message: toMessageDto(card) })
    this.broadcast(task.roomId, linked, task.id)
  }

  /** 完整报告写入房间产物目录；未配置文件目录或工作区不可用时返回 null */
  private writeReport(
    task: RoomTaskRow,
    run: RoomTaskRunRow,
    text: string,
  ): string | null {
    if (!this.filesDir) return null
    const room = this.repos.rooms.get(task.roomId)
    if (!room) return null
    const resolved = resolveRoomWorkspace(this.filesDir, room)
    if (!resolved.ok) return null
    try {
      ensureWorkspaceDirs(resolved.workspace)
      const dir = join(resolved.workspace.artifactDir, 'tasks', task.id)
      mkdirSync(dir, { recursive: true })
      const stamp = run.createdAt.toISOString().replace(/[:.]/g, '-')
      const file = join(dir, `${stamp}.md`)
      writeFileSync(file, `# ${task.name}\n\n${text}\n`, 'utf8')
      return toDisplayPath(resolved.workspace.root, file)
    } catch (err) {
      console.error('[zebby-server] 定时任务报告落盘失败:', err)
      return null
    }
  }

  /** 时间线任务卡：状态、摘要、审阅意见、计划步骤与报告跳转；不承载正文 */
  private postCard(task: RoomTaskRow, run: RoomTaskRunRow): MessageRow | null {
    const reviewer = task.reviewerPersonaId
      ? this.repos.personas.get(task.reviewerPersonaId)
      : null
    const plan = this.buildPlanBrief(run.id)
    const payload = {
      type: 'task_run' as const,
      taskId: task.id,
      runId: run.id,
      taskName: task.name,
      status: run.status,
      trigger: run.trigger,
      ...(run.summaryText ? { summaryText: run.summaryText } : {}),
      ...(run.reportPath ? { reportPath: run.reportPath } : {}),
      ...(run.reviewNote ? { reviewNote: run.reviewNote } : {}),
      ...(run.reviewNote && reviewer ? { reviewerName: reviewer.name } : {}),
      ...(plan ? { plan } : {}),
    }
    try {
      return this.repos.messages.create({
        roomId: task.roomId,
        senderKind: 'system',
        senderId: null,
        personaId: null,
        modelConfigId: null,
        type: 'task_run',
        status: 'done',
        payloadJson: JSON.stringify(payload),
        searchText: null,
      })
    } catch (err) {
      console.error('[zebby-server] 任务卡落库失败:', err)
      return null
    }
  }

  /** 计划简报：只展示当前生效版本的步骤，重规划淘汰的版本不出现 */
  private buildPlanBrief(taskRunId: string): PlanBrief | null {
    const plan = this.repos.plans.latestByTaskRun(taskRunId)
    if (!plan) return null
    const steps = this.repos.plans
      .listSteps(plan.id)
      .filter((step) => step.status !== 'skipped')
      .map((step) => ({
        ordinal: step.ordinal,
        title: step.title,
        status: step.status,
        ...(step.outputSummary ? { outputSummary: step.outputSummary } : {}),
      }))
    if (steps.length === 0) return null
    return { id: plan.id, revision: plan.revision, status: plan.status, steps }
  }

  /** 运行记录与任务状态同时推给房间，面板与时间线据此刷新 */
  private broadcast(roomId: string, run: RoomTaskRunRow, taskId: string): void {
    const sink = this.hub.sinkFor(roomId)
    sink.emit('task-run:changed', { run: toTaskRunDto(run) })
    const task = this.repos.roomTasks.get(taskId)
    if (task) sink.emit('task:changed', { task: toTaskDto(task) })
  }
}

/** 产出要求解析：损坏的 JSON 退回空要求，不影响执行 */
function parseOutputSpec(json: string): TaskOutputSpec {
  try {
    const parsed = taskOutputSpecSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

/**
 * 规划门槛：明显的多步任务才多花一次规划调用。
 * 短说明 + 单条产出直接走单次执行，避免为"计划"而计划。
 */
function shouldPlan(task: RoomTaskRow, spec: TaskOutputSpec): boolean {
  const text = `${task.name}\n${task.description}`.trim()
  if (text.length >= 180) return true
  if ((spec.minItems ?? 0) >= 4) return true
  return /先.{0,30}再|第一步|第二步|步骤|依次|分别|然后|最后(?:汇总|整理|输出)/.test(text)
}

/** 摘要取正文第一个非空段落，去掉标题与围栏行后截断到协议上限 */
function extractSummary(text: string): string | null {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith('```'))
  if (lines.length === 0) return null
  return lines.join(' ').slice(0, TASK_SUMMARY_MAX)
}

/** 确定性校验：只按 outputSpec 检查可数事实，不花模型调用 */
export function validateTaskOutput(
  text: string,
  spec: TaskOutputSpec,
  now = new Date(),
): TaskValidation {
  const issues: string[] = []
  const summary = extractSummary(text)
  if (spec.requireSummary && (!summary || summary.length < 10)) issues.push('summary')

  const urls = text.match(/https?:\/\/[^\s)）]+/g) ?? []
  if (spec.requireSources && urls.length === 0) issues.push('sources')

  const dates = extractDates(text)
  if (spec.requireDate && dates.length === 0) issues.push('date')

  if (spec.minItems && spec.minItems > 0 && countListItems(text) < spec.minItems) {
    issues.push('minItems')
  }

  if (spec.windowDays && spec.windowDays > 0 && dates.length > 0) {
    const windowStart = now.getTime() - spec.windowDays * 24 * 60 * 60_000
    const windowEnd = now.getTime() + 24 * 60 * 60_000
    if (!dates.some((d) => d >= windowStart && d <= windowEnd)) issues.push('date-window')
  }

  return { ok: issues.length === 0, issues, checkedAt: now.getTime() }
}

/** 把校验缺失项转成给执行人的补跑反馈 */
export function describeValidationIssues(
  issues: readonly string[],
  spec: TaskOutputSpec,
): string {
  const labels = issues.map((issue) => {
    if (issue === 'minItems') return `条目数不足（至少 ${spec.minItems ?? 0} 条）`
    const fixed: Record<string, string> = {
      summary: '缺少摘要',
      sources: '缺少来源链接',
      date: '缺少日期',
      'date-window': '日期不在要求的时间窗内',
    }
    return fixed[issue] ?? issue
  })
  return labels.length > 0 ? `未通过项：${labels.join('、')}。` : '未通过产出校验。'
}

/** 抽正文里的日期（YYYY-MM-DD / YYYY/MM/DD / YYYY年M月D日），返回本地零点毫秒 */
function extractDates(text: string): number[] {
  const result: number[] = []
  const re = /(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/g
  for (const match of text.matchAll(re)) {
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const date = new Date(year, month - 1, day)
    if (
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day
    ) {
      result.push(date.getTime())
    }
  }
  return result
}

/** 数列表条目：以 -、*、+ 或数字/中文序号开头的行 */
function countListItems(text: string): number {
  return text.split('\n').filter((line) =>
    /^\s*(?:[-*+]|(?:\d+|[一二三四五六七八九十]+)[、.．)])\s+/.test(line),
  ).length
}
