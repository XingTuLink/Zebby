import { z } from 'zod'

/** 规划失败/放弃原因上限；与任务失败原因同一量级，独立声明避免协议文件互相引用 */
export const PLAN_REASON_MAX = 200
/** 计划的上下文目标描述上限（任务名 + 执行说明） */
export const PLAN_GOAL_MAX = 2_200
/** 单个步骤标题上限 */
export const PLAN_STEP_TITLE_MAX = 60
/** 单个步骤指令上限 */
export const PLAN_STEP_INSTRUCTION_MAX = 400
/** 步骤产出摘要上限（卡片只展示摘要，完整产出留在运行记录里） */
export const PLAN_STEP_SUMMARY_MAX = 600
/** 计划步骤数上限：规划提示词要求 2-6 步，这里留出重规划后的余量 */
export const PLAN_MAX_STEPS = 8
/** 步骤执行人名称上限：按名字匹配在席分身 */
export const PLAN_ASSIGNEE_MAX = 60

/**
 * 计划状态机：执行中 → 成功 / 失败 / 预算耗尽 / 被用户中止。
 * exhausted 表示未全部完成但按已完成部分收口，与执行失败区分。
 */
export const planStatusSchema = z.enum([
  'running',
  'succeeded',
  'failed',
  'exhausted',
  'abandoned',
])
export type PlanStatus = z.infer<typeof planStatusSchema>

/** 步骤状态机：待执行 → 执行中 → 成功 / 失败 / 跳过 */
export const planStepStatusSchema = z.enum([
  'pending',
  'running',
  'succeeded',
  'failed',
  'skipped',
])
export type PlanStepStatus = z.infer<typeof planStepStatusSchema>

/**
 * 任务卡里的计划简报：只放标题与状态，完整产出不进时间线。
 * steps 只含当前生效版本，重规划前的旧步骤以 skipped 留在库里但不展示。
 */
export const planBriefStepSchema = z
  .object({
    ordinal: z.number().int().positive().max(PLAN_MAX_STEPS),
    title: z.string().min(1).max(PLAN_STEP_TITLE_MAX),
    status: planStepStatusSchema,
    /** 已完成步骤的一句话产出；未完成时缺省 */
    outputSummary: z.string().max(PLAN_STEP_SUMMARY_MAX).optional(),
  })
  .strict()
export type PlanBriefStep = z.infer<typeof planBriefStepSchema>

export const planBriefSchema = z
  .object({
    id: z.string().min(1),
    /** 重规划版本号：首次为 0，每次重规划 +1 */
    revision: z.number().int().nonnegative(),
    status: planStatusSchema,
    steps: z.array(planBriefStepSchema).max(PLAN_MAX_STEPS),
  })
  .strict()
export type PlanBrief = z.infer<typeof planBriefSchema>

/**
 * 计划卡步骤：在简报之上补失败原因，供时间线卡片展示当前进度。
 * 字段全部可缺省，旧卡片（只有简报字段）也能通过校验。
 */
export const planCardStepSchema = z
  .object({
    ordinal: z.number().int().positive().max(PLAN_MAX_STEPS),
    title: z.string().min(1).max(PLAN_STEP_TITLE_MAX),
    status: planStepStatusSchema,
    outputSummary: z.string().max(PLAN_STEP_SUMMARY_MAX).optional(),
    /** 失败/跳过原因键，前端按 i18n 渲染 */
    error: z.string().max(PLAN_REASON_MAX).optional(),
    /** 执行人显示名：缺省表示由触发人本人执行 */
    assignee: z.string().max(PLAN_ASSIGNEE_MAX).optional(),
    /** 规划指定的人不可用，已回退给触发人 */
    assigneeFallback: z.boolean().optional(),
  })
  .strict()
export type PlanCardStep = z.infer<typeof planCardStepSchema>

/** 计划查询接口的单步：带完整指令与时间戳，供面板和排查使用 */
export const planSnapshotStepSchema = z
  .object({
    ordinal: z.number().int().positive().max(PLAN_MAX_STEPS),
    title: z.string().min(1).max(PLAN_STEP_TITLE_MAX),
    instruction: z.string().max(PLAN_STEP_INSTRUCTION_MAX),
    status: planStepStatusSchema,
    outputSummary: z.string().max(PLAN_STEP_SUMMARY_MAX).optional(),
    error: z.string().max(PLAN_REASON_MAX).optional(),
    /** 执行人显示名：缺省表示由触发人本人执行 */
    assignee: z.string().max(PLAN_ASSIGNEE_MAX).optional(),
    /** 规划指定的人不可用，已回退给触发人 */
    assigneeFallback: z.boolean().optional(),
    /** 依赖的前序步骤序号；缺省表示默认依赖上一步，空数组表示无依赖可并行 */
    dependsOn: z.array(z.number().int().positive().max(PLAN_MAX_STEPS)).max(PLAN_MAX_STEPS).optional(),
    /** epoch ms */
    startedAt: z.number().int().optional(),
    finishedAt: z.number().int().optional(),
  })
  .strict()
export type PlanSnapshotStep = z.infer<typeof planSnapshotStepSchema>

/** 当前计划快照：GET /api/rooms/:id/plans/latest 的返回体 */
export const planSnapshotSchema = z
  .object({
    planId: z.string().min(1),
    roomId: z.string().min(1),
    goal: z.string().max(PLAN_GOAL_MAX),
    revision: z.number().int().nonnegative(),
    status: planStatusSchema,
    reason: z.string().max(PLAN_REASON_MAX).optional(),
    createdAt: z.number().int(),
    finishedAt: z.number().int().optional(),
    steps: z.array(planSnapshotStepSchema).max(PLAN_MAX_STEPS),
  })
  .strict()
export type PlanSnapshot = z.infer<typeof planSnapshotSchema>

/**
 * 规划模型的结构化产出：只认 steps 与可选 reason。
 * steps 为空表示目标无法拆分（或信息不足），调用方退回单次执行。
 */
export const planDraftSchema = z
  .object({
    steps: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(PLAN_STEP_TITLE_MAX),
            instruction: z.string().trim().min(1).max(PLAN_STEP_INSTRUCTION_MAX),
            /** 分派给在席分身（按显示名匹配）；缺省由触发人本人执行 */
            assignee: z.string().trim().min(1).max(PLAN_ASSIGNEE_MAX).optional(),
            /**
             * 依赖的前序步骤序号（1 起）。缺省表示依赖上一步（串行）；
             * 空数组表示无依赖，可与其他无依赖步骤并行。
             */
            dependsOn: z
              .array(z.number().int().positive().max(PLAN_MAX_STEPS))
              .max(PLAN_MAX_STEPS)
              .optional(),
          })
          .strict(),
      )
      .max(PLAN_MAX_STEPS),
    reason: z.string().trim().max(PLAN_REASON_MAX).optional(),
  })
  .strict()
export type PlanDraft = z.infer<typeof planDraftSchema>
