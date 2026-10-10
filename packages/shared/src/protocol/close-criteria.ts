import { z } from 'zod'

/**
 * 客观收尾条件（F13）：主持人只能"提议"收尾，
 * 是否成立由确定性判定函数给出，模型不参与闸门裁决。
 */
export const closeReasonSchema = z.enum([
  /** 达到最大轮次 */
  'max_rounds',
  /** 达到 token 预算 */
  'token_budget',
  /** 达到费用预算 */
  'cost_budget',
  /** 会议超时 */
  'timeout',
  /** 连续两轮无新论点（模型打标 + 代码计数双判） */
  'no_new_arguments',
])
export type CloseReason = z.infer<typeof closeReasonSchema>

/** GET /api/rooms/:id/close-criteria 响应体 */
export const closeCriteriaStateSchema = z
  .object({
    /** 至少一条客观条件成立 */
    satisfied: z.boolean(),
    reasons: z.array(closeReasonSchema),
    /** 已完成轮次（人工触发的发言批次） */
    rounds: z.number().int().nonnegative(),
    maxRounds: z.number().int().positive().nullable(),
    /** 已完成发言的 token 用量（流式中不计） */
    tokensUsed: z.number().int().nonnegative(),
    budgetTokens: z.number().int().positive().nullable(),
    costUsed: z.number().nonnegative(),
    budgetCost: z.number().positive().nullable(),
    /** 会议已进行毫秒数 */
    elapsedMs: z.number().int().nonnegative(),
    maxDurationMs: z.number().int().positive().nullable(),
    /** 末尾连续"无新论点"轮数；打标失败或缺失的轮中断计数 */
    noNewArgumentStreak: z.number().int().nonnegative(),
    /** 存在已开始但尚未完成打标的轮（该轮不参与通过判定） */
    taggingIncomplete: z.boolean(),
  })
  .strict()
export type CloseCriteriaState = z.infer<typeof closeCriteriaStateSchema>
