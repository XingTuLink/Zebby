import { z } from 'zod'

/**
 * 客观收尾条件（F13）：主持人只能"提议"收尾，
 * 是否成立由确定性判定函数给出，模型不参与闸门裁决。
 * 停滞后是否收口由会议状态机在讨论循环内判定，不在这里重复。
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
  })
  .strict()
export type CloseCriteriaState = z.infer<typeof closeCriteriaStateSchema>
