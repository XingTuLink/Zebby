import { z } from 'zod'
import { planBriefSchema } from './plan.js'

/** 任务展示名上限 */
export const TASK_NAME_MAX = 80
/** 任务说明（自然语言原文）上限 */
export const TASK_DESCRIPTION_MAX = 2_000
/** cron 表达式上限：标准 5 段，含通配/区间/步长 */
export const TASK_CRON_MAX = 120
/** IANA 时区名上限 */
export const TASK_TIMEZONE_MAX = 60
/** 单次运行摘要上限（任务卡只放摘要） */
export const TASK_SUMMARY_MAX = 1_000
/** 审阅意见上限 */
export const TASK_REVIEW_NOTE_MAX = 1_000
/** 失败/降级原因键上限 */
export const TASK_REASON_MAX = 80
/** 校验问题条目上限 */
export const TASK_VALIDATION_ISSUES_MAX = 20
/** 条目数下限上限（防止把产出要求写成不可能完成的任务） */
export const TASK_OUTPUT_MIN_ITEMS_MAX = 50

/** 审阅方式：不审 / 指定分身审 / 真人确认 */
export const taskReviewModeSchema = z.enum(['none', 'persona', 'human'])
export type TaskReviewMode = z.infer<typeof taskReviewModeSchema>

/** 错过排期时的补跑策略 */
export const taskCatchUpSchema = z.enum(['skip', 'once'])
export type TaskCatchUp = z.infer<typeof taskCatchUpSchema>

/** 运行状态机：排队 → 运行中 → 成功/失败/跳过/待审 */
export const taskRunStatusSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'skipped',
  'needs_review',
])
export type TaskRunStatus = z.infer<typeof taskRunStatusSchema>

/** 触发来源：定时 / 手动 / 补跑 */
export const taskRunTriggerSchema = z.enum(['schedule', 'manual', 'catchup'])
export type TaskRunTrigger = z.infer<typeof taskRunTriggerSchema>

/**
 * 产出结构要求：确定性校验只认这里的字段，不解读自然语言要求。
 * 缺省值由服务端写入时补齐，读取方按解析结果使用。
 */
export const taskOutputSpecSchema = z
  .object({
    /** 必须给出摘要 */
    requireSummary: z.boolean().optional(),
    /** 必须给出可点击来源链接 */
    requireSources: z.boolean().optional(),
    /** 必须给出日期（宜落在时间窗内） */
    requireDate: z.boolean().optional(),
    /** 条目数下限；0 表示不限 */
    minItems: z.number().int().nonnegative().max(TASK_OUTPUT_MIN_ITEMS_MAX).optional(),
    /** 来源日期允许回溯的天数；缺省不校验时间窗 */
    windowDays: z.number().int().positive().max(365).optional(),
  })
  .strict()
export type TaskOutputSpec = z.infer<typeof taskOutputSpecSchema>

/** 确定性校验结果（落 validationJson，供面板与补跑反馈使用） */
export const taskValidationSchema = z
  .object({
    ok: z.boolean(),
    /** 缺失项键名（如 summary/sources/date/minItems），由前端按 i18n 渲染 */
    issues: z.array(z.string().min(1).max(TASK_REASON_MAX)).max(TASK_VALIDATION_ISSUES_MAX),
    /** 校验时刻（epoch ms） */
    checkedAt: z.number().int().optional(),
  })
  .strict()
export type TaskValidation = z.infer<typeof taskValidationSchema>

/** 任务 DTO：调度配置与最近一次结果，面板与创建确认弹窗共用 */
export const taskDtoSchema = z
  .object({
    id: z.string().min(1),
    roomId: z.string().min(1),
    name: z.string().min(1).max(TASK_NAME_MAX),
    description: z.string().max(TASK_DESCRIPTION_MAX),
    cronExpr: z.string().min(1).max(TASK_CRON_MAX),
    timezone: z.string().min(1).max(TASK_TIMEZONE_MAX),
    /** 执行人；被删除后为 null，任务跳过并提示房主处理 */
    executorPersonaId: z.string().nullable(),
    reviewMode: taskReviewModeSchema,
    /** reviewMode='persona' 时的审阅人；其余情况为 null */
    reviewerPersonaId: z.string().nullable(),
    catchUp: taskCatchUpSchema,
    outputSpec: taskOutputSpecSchema,
    enabled: z.boolean(),
    /** 下次运行时刻（epoch ms）；停用或未排期为 null */
    nextRunAt: z.number().int().nullable(),
    lastRunAt: z.number().int().nullable(),
    lastRunStatus: taskRunStatusSchema.nullable(),
    createdByUserId: z.string().min(1),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .strict()
export type TaskDto = z.infer<typeof taskDtoSchema>

/** 运行记录 DTO：历史列表与任务卡详情共用 */
export const taskRunDtoSchema = z
  .object({
    id: z.string().min(1),
    taskId: z.string().min(1),
    roomId: z.string().min(1),
    status: taskRunStatusSchema,
    trigger: taskRunTriggerSchema,
    /** 本次对应的排期时刻；手动运行为 null */
    scheduledFor: z.number().int().nullable(),
    startedAt: z.number().int().nullable(),
    finishedAt: z.number().int().nullable(),
    summaryText: z.string().max(TASK_SUMMARY_MAX).nullable(),
    /** 完整报告的房间相对路径；未产出为 null */
    reportPath: z.string().max(500).nullable(),
    /** 时间线任务卡消息 id；未上墙为 null */
    messageId: z.string().nullable(),
    validation: taskValidationSchema.nullable(),
    error: z.string().max(TASK_REASON_MAX).nullable(),
    degradedReason: z.string().max(TASK_REASON_MAX).nullable(),
    /** 审阅意见（只展示，不替代执行人正文）；不审阅或降级时为 null */
    reviewNote: z.string().max(TASK_REVIEW_NOTE_MAX).nullable(),
    createdAt: z.number().int(),
  })
  .strict()
export type TaskRunDto = z.infer<typeof taskRunDtoSchema>

/**
 * 时间线任务卡载荷：只承载摘要与状态，完整报告走产物目录。
 * 与闲聊正文隔离，旧客户端不认识该类型时整条消息忽略即可。
 */
export const taskRunPayloadSchema = z
  .object({
    type: z.literal('task_run'),
    taskId: z.string().min(1),
    runId: z.string().min(1),
    taskName: z.string().min(1).max(TASK_NAME_MAX),
    status: taskRunStatusSchema,
    trigger: taskRunTriggerSchema,
    /** 卡片摘要；失败/跳过时可缺省 */
    summaryText: z.string().max(TASK_SUMMARY_MAX).optional(),
    /** 完整报告的房间相对路径 */
    reportPath: z.string().max(500).optional(),
    /** 审阅意见（折叠展示）；不审阅时缺省 */
    reviewNote: z.string().max(TASK_REVIEW_NOTE_MAX).optional(),
    /** 审阅人展示名，由服务端按席位补齐 */
    reviewerName: z.string().max(TASK_NAME_MAX).optional(),
    /** 本次运行的计划与步骤状态；未启用规划时缺省 */
    plan: planBriefSchema.optional(),
  })
  .strict()
export type TaskRunPayload = z.infer<typeof taskRunPayloadSchema>

/** 任务列表查询：GET /api/rooms/:id/tasks */
export const taskListQuerySchema = z
  .object({ includeDisabled: z.coerce.boolean().optional() })
  .strict()
export type TaskListQuery = z.infer<typeof taskListQuerySchema>

/** 运行历史查询：分页游标为 createdAfter（更早）或直接 limit */
export const taskRunHistoryQuerySchema = z
  .object({
    before: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict()
export type TaskRunHistoryQuery = z.infer<typeof taskRunHistoryQuerySchema>

export const taskRunPageSchema = z
  .object({ runs: z.array(taskRunDtoSchema), nextBefore: z.string().nullable() })
  .strict()
export type TaskRunPage = z.infer<typeof taskRunPageSchema>

/** 房主结算待审运行：通过 → succeeded，驳回 → failed */
export const taskRunReviewSchema = z
  .object({ decision: z.enum(['approve', 'reject']) })
  .strict()
export type TaskRunReview = z.infer<typeof taskRunReviewSchema>

/** 创建确认时提交的最终配置：弹窗里改过的执行人/审阅方式也走这里 */
export const taskCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(TASK_NAME_MAX),
    description: z.string().trim().min(1).max(TASK_DESCRIPTION_MAX),
    cronExpr: z.string().trim().min(1).max(TASK_CRON_MAX),
    timezone: z.string().trim().min(1).max(TASK_TIMEZONE_MAX),
    executorPersonaId: z.string().min(1),
    reviewMode: taskReviewModeSchema,
    /** reviewMode='persona' 时必填，其余情况忽略并存 null */
    reviewerPersonaId: z.string().min(1).nullable(),
    catchUp: taskCatchUpSchema,
    outputSpec: taskOutputSpecSchema,
  })
  .strict()
export type TaskCreateInput = z.infer<typeof taskCreateInputSchema>

/** 修改确认时提交的变更集；未出现的字段沿用原任务值 */
export const taskUpdateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(TASK_NAME_MAX).optional(),
    description: z.string().trim().min(1).max(TASK_DESCRIPTION_MAX).optional(),
    cronExpr: z.string().trim().min(1).max(TASK_CRON_MAX).optional(),
    timezone: z.string().trim().min(1).max(TASK_TIMEZONE_MAX).optional(),
    executorPersonaId: z.string().min(1).optional(),
    reviewMode: taskReviewModeSchema.optional(),
    reviewerPersonaId: z.string().min(1).nullable().optional(),
    catchUp: taskCatchUpSchema.optional(),
    outputSpec: taskOutputSpecSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
export type TaskUpdateInput = z.infer<typeof taskUpdateInputSchema>

/** 工具结果里的创建草案：只供确认弹窗解析，不代表已落库 */
export const taskCreateDraftSchema = z
  .object({
    kind: z.literal('zebby-task-draft'),
    op: z.literal('create'),
    roomId: z.string().min(1),
    name: z.string().trim().min(1).max(TASK_NAME_MAX),
    description: z.string().trim().min(1).max(TASK_DESCRIPTION_MAX),
    cronExpr: z.string().trim().min(1).max(TASK_CRON_MAX),
    timezone: z.string().trim().min(1).max(TASK_TIMEZONE_MAX),
    executorPersonaId: z.string().min(1),
    executorName: z.string().trim().min(1).max(TASK_NAME_MAX),
    reviewMode: taskReviewModeSchema,
    reviewerPersonaId: z.string().min(1).nullable(),
    reviewerName: z.string().trim().min(1).max(TASK_NAME_MAX).nullable(),
    catchUp: taskCatchUpSchema,
    outputSpec: taskOutputSpecSchema,
    /** 下次运行时刻（epoch ms），用于弹窗预览 */
    nextRunAt: z.number().int(),
  })
  .strict()
export type TaskCreateDraft = z.infer<typeof taskCreateDraftSchema>

/** 工具结果里的修改草案：changes 只含要改的字段 */
export const taskUpdateDraftSchema = z
  .object({
    kind: z.literal('zebby-task-draft'),
    op: z.literal('update'),
    roomId: z.string().min(1),
    taskId: z.string().min(1),
    taskName: z.string().trim().min(1).max(TASK_NAME_MAX),
    changes: taskUpdateInputSchema,
    /** 调整后的下次运行时刻；停用或未排期为 null */
    nextRunAt: z.number().int().nullable(),
    /** 调整后的时区，用于弹窗预览下次运行时刻 */
    timezone: z.string().trim().min(1).max(TASK_TIMEZONE_MAX),
    /** 调整后的执行人；弹窗改执行人需要当前值做初值 */
    executorPersonaId: z.string().min(1).nullable(),
    executorName: z.string().trim().min(1).max(TASK_NAME_MAX).nullable(),
    /** 调整后的审阅方式与审阅人 */
    reviewMode: taskReviewModeSchema,
    reviewerPersonaId: z.string().min(1).nullable(),
    reviewerName: z.string().trim().min(1).max(TASK_NAME_MAX).nullable(),
  })
  .strict()
export type TaskUpdateDraft = z.infer<typeof taskUpdateDraftSchema>

export const taskDraftSchema = z.discriminatedUnion('op', [
  taskCreateDraftSchema,
  taskUpdateDraftSchema,
])
export type TaskDraft = z.infer<typeof taskDraftSchema>

/** 待真人确认的任务提案：确认前不产生任务记录 */
export const taskProposalDtoSchema = z
  .object({
    id: z.string().min(1),
    roomId: z.string().min(1),
    createdAt: z.number().int(),
    draft: taskDraftSchema,
  })
  .strict()
export type TaskProposalDto = z.infer<typeof taskProposalDtoSchema>

/** 确认提案时提交的最终值：create 带完整配置，update 带变更集 */
export const taskProposalConfirmSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), config: taskCreateInputSchema }).strict(),
  z.object({ op: z.literal('update'), changes: taskUpdateInputSchema }).strict(),
])
export type TaskProposalConfirm = z.infer<typeof taskProposalConfirmSchema>

/** 让分身提议审阅人的结果：suggestedPersonaId 由服务端按候选名回填 */
export const taskReviewerSuggestionSchema = z
  .object({
    suggestion: z.string().max(300),
    suggestedPersonaId: z.string().min(1).nullable(),
  })
  .strict()
export type TaskReviewerSuggestion = z.infer<typeof taskReviewerSuggestionSchema>
