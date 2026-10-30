import type { Repositories, RoomRow, RoomTaskRow } from '@zebby/db'
import {
  TASK_CRON_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_NAME_MAX,
  TASK_TIMEZONE_MAX,
  taskCatchUpSchema,
  taskDraftSchema,
  taskOutputSpecSchema,
  taskReviewModeSchema,
  type TaskCatchUp,
  type TaskDraft,
  type TaskOutputSpec,
  type TaskReviewMode,
} from '@zebby/shared'
import { validateSchedule } from '../domain/scheduler.js'
import { builtinError, type BuiltinToolResult } from './common.js'

/** 草案标记：前端/弹窗按这个 tag 解析工具结果里的结构化草案 */
const DRAFT_TAG = 'zebby-task-draft'
/** 列出任务时的展示上限，避免一次把上下文撑爆 */
const LIST_MAX = 12

type Resolved<T> = { ok: true; value: T } | { ok: false; error: string }

function fail<T>(error: string): Resolved<T> {
  return { ok: false, error }
}

function done<T>(value: T): Resolved<T> {
  return { ok: true, value }
}

/** 取服务器本地 IANA 时区；探测失败退回 UTC */
function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** 按任务时区把时刻格式化成便于人读的预览；时区非法时退回 ISO */
function formatAt(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hour12: false,
    }).format(at)
  } catch {
    return at.toISOString()
  }
}

/** 在房间在席分身里按 id 或名字定位执行人/审阅人 */
function resolvePersona(
  repos: Repositories,
  roomId: string,
  raw: string,
): Resolved<{ id: string; name: string }> {
  const key = raw.trim()
  if (!key) return fail('缺少分身 id 或名字')
  const seated = repos.roomMembers
    .listByRoom(roomId)
    .filter((member) => member.memberKind === 'persona' && member.personaId)
    .flatMap((member) => {
      const persona = repos.personas.get(member.personaId!)
      return persona && !persona.archivedAt ? [persona] : []
    })
  const byId = seated.find((persona) => persona.id === key)
  if (byId) return done({ id: byId.id, name: byId.name })
  const matches = seated.filter((persona) => persona.name.trim() === key)
  const only = matches.length === 1 ? matches[0] : undefined
  if (only) return done({ id: only.id, name: only.name })
  if (matches.length > 1) return fail(`名字「${key}」匹配到多个在席分身，请改用 id`)
  return fail(`房间里没有名为「${key}」的在席分身`)
}

/** 按 id 或任务名定位本房间的任务 */
function resolveTask(repos: Repositories, roomId: string, raw: string): Resolved<RoomTaskRow> {
  const key = raw.trim()
  if (!key) return fail('缺少任务 id 或名称')
  const byId = repos.roomTasks.get(key)
  if (byId && byId.roomId === roomId) return done(byId)
  const matches = repos.roomTasks
    .listByRoom(roomId, true)
    .filter((task) => task.name.trim() === key)
  const only = matches.length === 1 ? matches[0] : undefined
  if (only) return done(only)
  if (matches.length > 1) return fail(`名称「${key}」匹配到多个任务，请改用任务 id`)
  return fail(`本房间没有名为「${key}」的定时任务`)
}

/** 产出要求参数：缺省为空要求，结构不合法时给出可读原因 */
function parseOutputSpec(raw: unknown): Resolved<TaskOutputSpec> {
  if (raw === undefined) return done({})
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return fail('outputSpec 必须是对象')
  }
  const parsed = taskOutputSpecSchema.safeParse(raw)
  if (!parsed.success) {
    return fail(
      `产出要求不合法：${parsed.error.issues.map((issue) => issue.message).join('；')}`,
    )
  }
  return done(parsed.data)
}

/** 调度校验统一收口：把护栏原因翻成模型能照做的一句提示 */
function checkSchedule(cronExpr: string, timezone: string, now = new Date()): Resolved<Date> {
  if (cronExpr.length > TASK_CRON_MAX) return fail(`cron 表达式最长 ${TASK_CRON_MAX} 字符`)
  if (timezone.length > TASK_TIMEZONE_MAX) return fail(`时区名最长 ${TASK_TIMEZONE_MAX} 字符`)
  const result = validateSchedule(cronExpr, timezone, now)
  if (result.ok) return done(result.nextRunAt)
  if (result.reason === 'interval-too-short') {
    return fail('连续两次运行间隔至少 15 分钟，请调整 cron 表达式')
  }
  return fail('cron 表达式无法解析（需标准 5 段，如 0 9 * * *）')
}

/** 审阅方式的中文预览 */
function describeReview(mode: TaskReviewMode, reviewerName: string | null): string {
  if (mode === 'persona') return reviewerName ? `由 ${reviewerName} 审阅` : '指定分身审阅'
  if (mode === 'human') return '人类确认'
  return '不审阅（仅确定性校验）'
}

/** 产出要求的中文预览 */
function describeSpec(spec: TaskOutputSpec): string {
  const parts: string[] = []
  if (spec.requireSummary) parts.push('需摘要')
  if (spec.requireSources) parts.push('需来源链接')
  if (spec.requireDate) parts.push('需日期')
  if (spec.minItems) parts.push(`至少 ${spec.minItems} 条`)
  if (spec.windowDays) parts.push(`日期在 ${spec.windowDays} 天内`)
  return parts.length > 0 ? parts.join('、') : '无额外要求'
}

/** 把草案 JSON 以带标记的围栏块附在文本末尾，供弹窗解析 */
function wrapDraft(text: string, draft: Record<string, unknown>): BuiltinToolResult {
  return {
    text: `${text}\n\n\`\`\`${DRAFT_TAG}\n${JSON.stringify(draft, null, 2)}\n\`\`\``,
    isError: false,
  }
}

/** 从工具结果里取出结构化草案；没有标记或结构不符时返回 null，不抛错 */
export function parseTaskDraft(text: string): TaskDraft | null {
  const match = new RegExp('```' + DRAFT_TAG + '\\s*([\\s\\S]*?)```').exec(text)
  if (!match) return null
  try {
    const parsed = taskDraftSchema.safeParse(JSON.parse(match[1] ?? ''))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * task.create：生成创建草案，不落库。
 * 执行人缺省取发起本次调用的分身；审阅人必须是本房间在席分身。
 */
export function taskCreate(
  repos: Repositories,
  room: RoomRow,
  callerPersonaId: string,
  args: Record<string, unknown>,
): BuiltinToolResult {
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  if (!name) return builtinError('缺少任务名称')
  if (name.length > TASK_NAME_MAX) return builtinError(`任务名称最长 ${TASK_NAME_MAX} 字`)

  const description = typeof args.description === 'string' ? args.description.trim() : ''
  if (!description) return builtinError('缺少执行说明')
  if (description.length > TASK_DESCRIPTION_MAX) {
    return builtinError(`执行说明最长 ${TASK_DESCRIPTION_MAX} 字`)
  }

  const cronExpr = typeof args.cronExpr === 'string' ? args.cronExpr.trim() : ''
  if (!cronExpr) return builtinError('缺少 cron 表达式')
  const timezone =
    typeof args.timezone === 'string' && args.timezone.trim()
      ? args.timezone.trim()
      : defaultTimezone()

  const schedule = checkSchedule(cronExpr, timezone)
  if (!schedule.ok) return builtinError(schedule.error)

  const reviewModeParsed = taskReviewModeSchema.safeParse(args.reviewMode ?? 'none')
  if (!reviewModeParsed.success) {
    return builtinError('reviewMode 只能是 none / persona / human')
  }
  const reviewMode = reviewModeParsed.data

  const catchUpParsed = taskCatchUpSchema.safeParse(args.catchUp ?? 'skip')
  if (!catchUpParsed.success) return builtinError('catchUp 只能是 skip / once')
  const catchUp: TaskCatchUp = catchUpParsed.data

  const specParsed = parseOutputSpec(args.outputSpec)
  if (!specParsed.ok) return builtinError(specParsed.error)

  const executorParsed =
    typeof args.executorPersonaId === 'string' && args.executorPersonaId.trim()
      ? resolvePersona(repos, room.id, args.executorPersonaId)
      : (() => {
          const caller = repos.personas.get(callerPersonaId)
          return caller
            ? done({ id: caller.id, name: caller.name })
            : fail<{ id: string; name: string }>('发起调用的分身不存在')
        })()
  if (!executorParsed.ok) return builtinError(executorParsed.error)
  const executor = executorParsed.value

  let reviewer: { id: string; name: string } | null = null
  if (reviewMode === 'persona') {
    if (typeof args.reviewerPersonaId !== 'string' || !args.reviewerPersonaId.trim()) {
      return builtinError('reviewMode=persona 时必须给出 reviewerPersonaId')
    }
    const parsed = resolvePersona(repos, room.id, args.reviewerPersonaId)
    if (!parsed.ok) return builtinError(parsed.error)
    reviewer = parsed.value
  }

  const draft = {
    kind: DRAFT_TAG,
    op: 'create',
    roomId: room.id,
    name,
    description,
    cronExpr,
    timezone,
    executorPersonaId: executor.id,
    executorName: executor.name,
    reviewMode,
    reviewerPersonaId: reviewer?.id ?? null,
    reviewerName: reviewer?.name ?? null,
    catchUp,
    outputSpec: specParsed.value,
    nextRunAt: schedule.value.getTime(),
  }

  const lines = [
    '已生成定时任务草案（未落库，需真人确认后才会创建）：',
    `- 任务：${name}`,
    `- 执行人：${executor.name}`,
    `- 计划：${cronExpr}（${timezone}），下次运行 ${formatAt(schedule.value, timezone)}`,
    `- 审阅：${describeReview(reviewMode, reviewer?.name ?? null)}`,
    `- 补跑：${catchUp === 'once' ? '错过时补跑一次' : '错过不补跑'}`,
    `- 产出要求：${describeSpec(specParsed.value)}`,
    '把草案展示给用户并等待确认；确认前不要声称任务已创建。',
  ]
  return wrapDraft(lines.join('\n'), draft)
}

/**
 * task.update：生成修改草案，不落库；只校验最终合并后的配置。
 * 未传的字段沿用原任务值。
 */
export function taskUpdate(
  repos: Repositories,
  room: RoomRow,
  args: Record<string, unknown>,
): BuiltinToolResult {
  const found = resolveTask(repos, room.id, typeof args.taskId === 'string' ? args.taskId : '')
  if (!found.ok) return builtinError(found.error)
  const task = found.value

  const changes: Record<string, unknown> = {}
  const labels: string[] = []

  if (args.name !== undefined) {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    if (!name) return builtinError('任务名称不能为空')
    if (name.length > TASK_NAME_MAX) return builtinError(`任务名称最长 ${TASK_NAME_MAX} 字`)
    changes.name = name
    labels.push('名称')
  }

  if (args.description !== undefined) {
    const description = typeof args.description === 'string' ? args.description.trim() : ''
    if (!description) return builtinError('执行说明不能为空')
    if (description.length > TASK_DESCRIPTION_MAX) {
      return builtinError(`执行说明最长 ${TASK_DESCRIPTION_MAX} 字`)
    }
    changes.description = description
    labels.push('执行说明')
  }

  const cronExpr =
    typeof args.cronExpr === 'string' && args.cronExpr.trim()
      ? args.cronExpr.trim()
      : task.cronExpr
  const timezone =
    typeof args.timezone === 'string' && args.timezone.trim()
      ? args.timezone.trim()
      : task.timezone
  const enabled = typeof args.enabled === 'boolean' ? args.enabled : task.enabled
  let nextRunAt: number | null = task.nextRunAt?.getTime() ?? null

  if (args.cronExpr !== undefined || args.timezone !== undefined || args.enabled !== undefined) {
    const schedule = checkSchedule(cronExpr, timezone)
    if (!schedule.ok) return builtinError(schedule.error)
    if (args.cronExpr !== undefined) {
      changes.cronExpr = cronExpr
      labels.push('运行计划')
    }
    if (args.timezone !== undefined) {
      changes.timezone = timezone
      labels.push('时区')
    }
    if (args.enabled !== undefined) {
      changes.enabled = enabled
      labels.push(enabled ? '启用' : '停用')
    }
    nextRunAt = enabled ? schedule.value.getTime() : null
  }

  const reviewModeParsed =
    args.reviewMode !== undefined ? taskReviewModeSchema.safeParse(args.reviewMode) : null
  if (reviewModeParsed && !reviewModeParsed.success) {
    return builtinError('reviewMode 只能是 none / persona / human')
  }
  const reviewMode: TaskReviewMode = reviewModeParsed ? reviewModeParsed.data : task.reviewMode

  let reviewerId: string | null =
    task.reviewMode === 'persona' ? task.reviewerPersonaId : null
  let reviewerName: string | null =
    reviewerId !== null ? (repos.personas.get(reviewerId)?.name ?? null) : null

  if (reviewMode === 'persona') {
    const raw =
      typeof args.reviewerPersonaId === 'string' && args.reviewerPersonaId.trim()
        ? args.reviewerPersonaId
        : task.reviewMode === 'persona'
          ? (task.reviewerPersonaId ?? '')
          : ''
    if (!raw) return builtinError('reviewMode=persona 时必须给出 reviewerPersonaId')
    const parsed = resolvePersona(repos, room.id, raw)
    if (!parsed.ok) return builtinError(parsed.error)
    reviewerId = parsed.value.id
    reviewerName = parsed.value.name
  } else {
    reviewerId = null
    reviewerName = null
  }

  if (reviewModeParsed) {
    changes.reviewMode = reviewMode
    labels.push('审阅方式')
  }
  if (reviewModeParsed || args.reviewerPersonaId !== undefined) {
    changes.reviewerPersonaId = reviewerId
    if (args.reviewerPersonaId !== undefined) labels.push('审阅人')
  }

  if (args.executorPersonaId !== undefined) {
    const raw = typeof args.executorPersonaId === 'string' ? args.executorPersonaId.trim() : ''
    if (!raw) return builtinError('执行人不能为空')
    const parsed = resolvePersona(repos, room.id, raw)
    if (!parsed.ok) return builtinError(parsed.error)
    changes.executorPersonaId = parsed.value.id
    labels.push('执行人')
  }

  if (args.catchUp !== undefined) {
    const parsed = taskCatchUpSchema.safeParse(args.catchUp)
    if (!parsed.success) return builtinError('catchUp 只能是 skip / once')
    changes.catchUp = parsed.data
    labels.push('补跑策略')
  }

  if (args.outputSpec !== undefined) {
    const parsed = parseOutputSpec(args.outputSpec)
    if (!parsed.ok) return builtinError(parsed.error)
    changes.outputSpec = parsed.value
    labels.push('产出要求')
  }

  if (labels.length === 0) return builtinError('没有要修改的字段')

  // 弹窗改执行人/审阅方式时需要一个可回退的当前值
  const finalExecutorId =
    typeof changes.executorPersonaId === 'string' ? changes.executorPersonaId : task.executorPersonaId
  const finalExecutorName = finalExecutorId
    ? (repos.personas.get(finalExecutorId)?.name ?? null)
    : null
  const draft = {
    kind: DRAFT_TAG,
    op: 'update',
    roomId: room.id,
    taskId: task.id,
    taskName: task.name,
    changes,
    nextRunAt,
    timezone,
    executorPersonaId: finalExecutorId,
    executorName: finalExecutorName,
    reviewMode,
    reviewerPersonaId: reviewMode === 'persona' ? reviewerId : null,
    reviewerName: reviewMode === 'persona' ? reviewerName : null,
  }

  const lines = [
    '已生成任务修改草案（未落库，需真人确认后才会生效）：',
    `- 任务：${task.name}（${task.id}）`,
    `- 变更项：${labels.join('、')}`,
    `- 调整后计划：${cronExpr}（${timezone}）`,
    `- 下次运行：${enabled ? (nextRunAt ? formatAt(new Date(nextRunAt), timezone) : '待排期') : '已停用'}`,
    `- 审阅：${describeReview(reviewMode, reviewerName)}`,
    '把变更回显给用户并等待确认；确认前不要声称已修改。',
  ]
  return wrapDraft(lines.join('\n'), draft)
}

/** task.runNow：立即执行一次，不改 cron 与下次排期 */
export function taskRunNow(
  repos: Repositories,
  room: RoomRow,
  args: Record<string, unknown>,
  runner?: (task: RoomTaskRow) => void,
): BuiltinToolResult {
  const found = resolveTask(repos, room.id, typeof args.taskId === 'string' ? args.taskId : '')
  if (!found.ok) return builtinError(found.error)
  const task = found.value
  if (!task.enabled) return builtinError(`任务「${task.name}」已停用，请先启用再运行`)
  if (!runner) return builtinError('运行链路未就绪，无法手动运行')
  runner(task)
  return {
    text: `已触发任务「${task.name}」立即运行一次（不修改 cron 与下次排期）；结果会以任务卡出现在时间线。`,
    isError: false,
  }
}

/** task.list：列出本房间任务与最近运行结果 */
export function taskList(
  repos: Repositories,
  room: RoomRow,
  args: Record<string, unknown>,
): BuiltinToolResult {
  const includeDisabled = typeof args.includeDisabled === 'boolean' ? args.includeDisabled : true
  const tasks = repos.roomTasks.listByRoom(room.id, includeDisabled)
  if (tasks.length === 0) {
    return { text: '本房间还没有定时任务。', isError: false }
  }

  const statusLabels: Record<string, string> = {
    queued: '排队中',
    running: '运行中',
    succeeded: '成功',
    failed: '失败',
    skipped: '跳过',
    needs_review: '待审',
  }
  const lines = [`本房间共 ${tasks.length} 个定时任务：`]
  for (const task of tasks.slice(0, LIST_MAX)) {
    const executor = task.executorPersonaId
      ? (repos.personas.get(task.executorPersonaId)?.name ?? '已失效')
      : '未指定'
    const next = task.enabled
      ? task.nextRunAt
        ? formatAt(task.nextRunAt, task.timezone)
        : '待排期'
      : '已停用'
    const last = task.lastRunAt
      ? `${formatAt(task.lastRunAt, task.timezone)} ${statusLabels[task.lastRunStatus ?? ''] ?? ''}`.trim()
      : '未运行'
    lines.push(
      `${lines.length - 1}. ${task.name}（${task.id}）｜执行人 ${executor}｜${task.cronExpr}（${task.timezone}）｜下次 ${next}｜最近 ${last}`,
    )
  }
  if (tasks.length > LIST_MAX) {
    lines.push(`（另有 ${tasks.length - LIST_MAX} 个任务未列出）`)
  }
  return { text: lines.join('\n'), isError: false }
}
