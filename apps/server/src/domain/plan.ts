import {
  PLAN_GOAL_MAX,
  PLAN_MAX_STEPS,
  PLAN_REASON_MAX,
  planDraftSchema,
  type PlanStatus,
  type PlanStepStatus,
} from '@zebby/shared'
import type { PlanStepRow, Repositories, RoomPlanRow } from '@zebby/db'
import type { PlanStepSummary, TaskPlanOptions } from '../speech/context.js'

/** 一版计划及其步骤：执行循环按本版推进，重规划后整体替换 */
export interface PlanBundle {
  plan: RoomPlanRow
  steps: PlanStepRow[]
}

/** 规划调用：由调用方决定用任务上下文还是群聊上下文，只负责发一次静默请求并回传文本 */
export type PlanInvoker = (
  plan: TaskPlanOptions,
) => Promise<{ outcome: string; text: string } | null>

/** 计划归属：定时任务带 taskId/taskRunId，群聊请求两者都为空 */
export interface PlanSource {
  roomId: string
  goal: string
  taskId?: string | null
  taskRunId?: string | null
  /** 可在席执行的分身：规划里的 assignee 按显示名匹配，找不到则回退触发人 */
  roster?: Array<{ personaId: string; name: string }>
}

/** 解析步骤依赖：null 表示沿用「依赖上一步」的串行默认，[] 表示无依赖可并行 */
export function parseStepDependsOn(raw: string | null): number[] | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    const ordinals = parsed.filter(
      (value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0,
    )
    return [...new Set(ordinals)]
  } catch {
    // 旧数据或坏值：按串行默认处理，不影响执行
    return null
  }
}

/** 规划请求：首版 revision=0；重规划带上一版失败证据 */
export interface PlanRequest {
  revision: number
  /** 已完成步骤的产出，重规划时必须提供，避免重复劳动 */
  priorSteps: PlanStepSummary[]
  /** 重规划原因或失败证据 */
  failure?: string | null
  /** 这版计划至少要有几步才落库：首版要求 2 步，重规划补 1 步也算有效 */
  minSteps: number
}

/**
 * 计划服务：把目标交给规划模型拆成步骤并落库。
 * 规划调用是静默的（不产出正文、不调工具），解析失败或只拆出一步时返回 null，
 * 调用方退回原有的单次执行，不把规划失败当成执行失败。
 */
export class PlanService {
  constructor(private readonly repos: Repositories) {}

  /** 首版计划：至少两步才值得按步执行 */
  async start(source: PlanSource, invoke: PlanInvoker): Promise<PlanBundle | null> {
    return this.request(source, { revision: 0, priorSteps: [], minSteps: 2 }, invoke)
  }

  /**
   * 重规划：向规划人提供已完成步骤与失败证据，只产出剩余步骤。
   * 旧版本标记为 abandoned，未执行步骤标记 skipped，保证界面只看到当前版本。
   */
  async replan(
    source: PlanSource,
    previous: PlanBundle,
    priorSteps: PlanStepSummary[],
    failure: string,
    invoke: PlanInvoker,
  ): Promise<PlanBundle | null> {
    const next = await this.request(
      { ...source, taskRunId: previous.plan.taskRunId ?? source.taskRunId },
      {
        revision: previous.plan.revision + 1,
        priorSteps,
        failure,
        minSteps: 1,
      },
      invoke,
    )
    if (!next) return null
    this.abandon(previous, 'replanned')
    return next
  }

  /** 计划收口：执行成功/失败时落终态，界面据此展示 */
  finish(bundle: PlanBundle, status: PlanStatus, reason?: string | null): void {
    this.repos.plans.patch(bundle.plan.id, {
      status,
      reason: reason ? reason.slice(0, PLAN_REASON_MAX) : null,
      finishedAt: new Date(),
    })
  }

  /** 标记步骤终态：执行循环在每个步骤开始与结束时调用 */
  markStep(
    step: PlanStepRow,
    status: PlanStepStatus,
    patch: {
      outputSummary?: string | null
      error?: string | null
      startedAt?: Date
      finishedAt?: Date
    } = {},
  ): PlanStepRow | null {
    return this.repos.plans.patchStep(step.id, {
      status,
      ...(patch.outputSummary !== undefined ? { outputSummary: patch.outputSummary } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.startedAt ? { startedAt: patch.startedAt } : {}),
      ...(patch.finishedAt ? { finishedAt: patch.finishedAt } : {}),
    })
  }

  /** 旧版本收口：未执行步骤全部跳过，避免界面出现悬空的 pending 步骤 */
  private abandon(bundle: PlanBundle, reason: string): void {
    for (const step of bundle.steps) {
      if (step.status === 'pending' || step.status === 'running') {
        this.repos.plans.patchStep(step.id, {
          status: 'skipped',
          error: reason,
          finishedAt: new Date(),
        })
      }
    }
    this.repos.plans.patch(bundle.plan.id, {
      status: 'abandoned',
      reason,
      finishedAt: new Date(),
    })
  }

  /** 调一次静默规划，解析并按结果落库 */
  private async request(
    source: PlanSource,
    request: PlanRequest,
    invoke: PlanInvoker,
  ): Promise<PlanBundle | null> {
    const goal = source.goal.slice(0, PLAN_GOAL_MAX)
    let text = ''
    try {
      const result = await invoke({
        goal,
        revision: request.revision,
        priorSteps: request.priorSteps,
        failure: request.failure ?? null,
        maxSteps: PLAN_MAX_STEPS,
      })
      if (!result || result.outcome !== 'spoken') return null
      text = result.text
    } catch (err) {
      console.error('[zebby-server] 规划调用异常:', err)
      return null
    }

    const draft = parsePlanDraft(text)
    // 少于门槛不值得按步执行：让调用方走原来的单次路径，也不留下空计划
    if (!draft || draft.steps.length < request.minSteps) return null

    const plan = this.repos.plans.create({
      roomId: source.roomId,
      taskId: source.taskId ?? null,
      taskRunId: source.taskRunId ?? null,
      goal,
      status: 'running',
      revision: request.revision,
      reason: draft.reason ? draft.reason.slice(0, PLAN_REASON_MAX) : null,
    })
    const roster = source.roster ?? []
    const steps = draft.steps.map((step, index) => {
      // 执行人按显示名匹配在席分身；匹配不到保留原名并标记回退
      const wanted = step.assignee?.trim()
      const matched = wanted ? roster.find((member) => member.name === wanted) : undefined
      return this.repos.plans.createStep({
        planId: plan.id,
        ordinal: index + 1,
        title: step.title,
        instruction: step.instruction,
        status: 'pending',
        ...(wanted ? { assigneeName: wanted } : {}),
        ...(matched ? { assigneePersonaId: matched.personaId } : {}),
        ...(wanted && !matched ? { assigneeFallback: true } : {}),
        ...(step.dependsOn !== undefined
          ? { dependsOn: JSON.stringify([...new Set(step.dependsOn)]) }
          : {}),
      })
    })
    return { plan, steps }
  }
}

/**
 * 解析规划输出：容忍代码围栏与前后缀说明，只取第一个 JSON 对象。
 * 标题去重（弱模型常把同一步重复两遍），并截断到步骤上限。
 */
export function parsePlanDraft(text: string) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced?.[1] ?? text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
  const result = planDraftSchema.safeParse(parsed)
  if (!result.success) return null
  const seen = new Set<string>()
  const steps = result.data.steps
    .filter((step) => {
      if (seen.has(step.title)) return false
      seen.add(step.title)
      return true
    })
    .slice(0, PLAN_MAX_STEPS)
    .map((step, index) => {
      // 依赖只允许指向前序步骤：越界、自指与未来步骤一律丢弃
      const dependsOn =
        step.dependsOn !== undefined
          ? [...new Set(step.dependsOn)].filter((n) => n >= 1 && n <= index)
          : undefined
      return {
        title: step.title,
        instruction: step.instruction,
        ...(step.assignee ? { assignee: step.assignee } : {}),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
      }
    })
  return { steps, reason: result.data.reason }
}
