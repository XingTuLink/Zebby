import { z } from 'zod'

/** 看板默认时间窗（天） */
export const ROOM_USAGE_WINDOW_DEFAULT = 30
export const ROOM_USAGE_WINDOW_MIN = 1
export const ROOM_USAGE_WINDOW_MAX = 365

/* ------------------------------ 查询参数 ------------------------------ */

/** GET /api/rooms/:id/usage 查询参数；缺省 days=30 */
export const roomUsageQuerySchema = z
  .object({
    days: z.coerce
      .number()
      .int()
      .min(ROOM_USAGE_WINDOW_MIN)
      .max(ROOM_USAGE_WINDOW_MAX)
      .optional(),
  })
  .strict()
export type RoomUsageQuery = z.infer<typeof roomUsageQuerySchema>

/* ------------------------------ 响应体 ------------------------------ */

/** 计费口径：status in ('done','aborted') 且 tokensIn+tokensOut>0 或 cost>0 */
const usageAmountSchema = z.object({
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  cost: z.number().nonnegative(),
  /** 计入统计的发言条数 */
  messages: z.number().int().nonnegative(),
})

export const roomUsageTotalsSchema = usageAmountSchema
  .extend({
    /** 厂商未返回 usage、按 chunk 估算费用的条数 */
    estimatedMessages: z.number().int().nonnegative(),
  })
  .strict()
export type RoomUsageTotals = z.infer<typeof roomUsageTotalsSchema>

export const roomUsageGroupSchema = usageAmountSchema
  .extend({
    /** 分组键：personaId / modelConfigId；未知归组为 null */
    key: z.string().nullable(),
    /** 展示名；记录已被删除时回退 null，由前端显示「未知」 */
    name: z.string().nullable(),
  })
  .strict()
export type RoomUsageGroup = z.infer<typeof roomUsageGroupSchema>

export const roomUsageDaySchema = usageAmountSchema
  .extend({
    /** 本地时区 YYYY-MM-DD */
    date: z.string(),
  })
  .strict()
export type RoomUsageDay = z.infer<typeof roomUsageDaySchema>

export const roomUsageResponseSchema = z
  .object({
    /** 本次时间窗天数 */
    windowDays: z.number().int().positive(),
    /** 时间窗起止（毫秒时间戳）；起为本地零点对齐 */
    range: z.object({ from: z.number().int(), to: z.number().int() }).strict(),
    /** 全房累计（与预算口径一致，不受时间窗影响） */
    overall: roomUsageTotalsSchema,
    /** 时间窗内累计 */
    window: roomUsageTotalsSchema,
    budget: z
      .object({
        budgetTokens: z.number().int().positive().nullable(),
        budgetCost: z.number().positive().nullable(),
        /** 余量；未设预算为 null，触顶后取 0 不为负 */
        tokensRemaining: z.number().int().nonnegative().nullable(),
        costRemaining: z.number().nonnegative().nullable(),
      })
      .strict(),
    /** 按分身，按 cost 降序；零用量发言不计入 */
    byPersona: z.array(roomUsageGroupSchema),
    /** 按模型配置，按 cost 降序 */
    byModel: z.array(roomUsageGroupSchema),
    /** 按天升序，只含窗口内有计费用的日期 */
    byDay: z.array(roomUsageDaySchema),
  })
  .strict()
export type RoomUsageResponse = z.infer<typeof roomUsageResponseSchema>
