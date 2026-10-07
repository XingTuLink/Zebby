import { z } from 'zod'
import { messageStatusSchema, messageTypeSchema, senderKindSchema } from './enums.js'

/** 房间域长度约束（前后端共用） */
export const MESSAGE_TEXT_MAX = 20_000
const EXCERPT_MAX = 500
export const HISTORY_LIMIT_DEFAULT = 50
export const HISTORY_LIMIT_MAX = 100

/* --------------------------------- 载荷 --------------------------------- */

/** 消息引用：人言引用与 AI 结构化引用同形，AI 引用由服务端校验归属 */
export const messageRefSchema = z
  .object({
    messageId: z.string().min(1),
    /** 引用片段逐字摘录，由服务端从原文截取/兜底 */
    excerpt: z.string().max(EXCERPT_MAX),
  })
  .strict()
export type MessageRef = z.infer<typeof messageRefSchema>

/**
 * 载荷形状随 type 判别，渲染管线据此分发。
 * reasoning 为推理模型的思考过程全文（可空）；只用于展示，不进入模型上下文。
 */
export const messagePayloadSchema = z.discriminatedUnion('type', [
  z
    .object({ type: z.literal('text'), text: z.string(), reasoning: z.string().optional() })
    .strict(),
  z
    .object({
      type: z.literal('quote'),
      text: z.string(),
      reasoning: z.string().optional(),
      refs: z.array(messageRefSchema),
    })
    .strict(),
  z
    .object({ type: z.literal('system'), text: z.string(), kind: z.string().max(80).optional() })
    .strict(),
  z
    .object({ type: z.literal('status'), text: z.string(), kind: z.string().max(80).optional() })
    .strict(),
])
export type MessagePayload = z.infer<typeof messagePayloadSchema>

/* --------------------------------- DTO --------------------------------- */

/**
 * 消息 DTO。流式期间 status='streaming'，正文随 delta 增长；
 * aborted 消息保留半截（灰色草稿，不计入 AI 上下文）。
 */
export const messageDtoSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  senderKind: senderKindSchema,
  /** 真人无账号阶段为 null；persona 消息同时给 personaId */
  senderId: z.string().nullable(),
  personaId: z.string().nullable(),
  type: messageTypeSchema,
  payload: messagePayloadSchema,
  status: messageStatusSchema,
  threadRootId: z.string().nullable(),
  replyToId: z.string().nullable(),
  /** 用量与费用（done 时结算；估算记账 costEstimated=true） */
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  cost: z.number().nonnegative(),
  costEstimated: z.boolean(),
  modelConfigId: z.string().nullable(),
  /** 毫秒时间戳 */
  createdAt: z.number().int(),
})
export type MessageDto = z.infer<typeof messageDtoSchema>

/* ------------------------------ 真人发言请求 ------------------------------ */

/**
 * POST /api/rooms/:id/messages 入参。
 * 真人消息成功落库即为让路确认（R-02），并可按 @ 触发分身。
 */
export const messageCreateSchema = z
  .object({
    text: z.string().trim().min(1).max(MESSAGE_TEXT_MAX),
    refs: z.array(messageRefSchema).max(20).optional(),
    threadRootId: z.string().min(1).nullable().optional(),
    replyToId: z.string().min(1).nullable().optional(),
    /** 消息内 @ 的分身 id；空/缺省=不触发，'all' 语义走 invoke 接口 */
    mentionPersonaIds: z.array(z.string().min(1)).max(20).optional(),
  })
  .strict()
export type MessageCreate = z.infer<typeof messageCreateSchema>

/* ------------------------------ 历史游标分页 ------------------------------ */

export const historyQuerySchema = z
  .object({
    /** 传消息 id：返回该消息之前（更旧）的一页 */
    before: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(HISTORY_LIMIT_MAX).optional(),
  })
  .strict()
export type HistoryQuery = z.infer<typeof historyQuerySchema>

export const messagePageSchema = z.object({
  messages: z.array(messageDtoSchema),
  /** 更早一页的游标；无更多为 null */
  nextBefore: z.string().nullable(),
})
export type MessagePage = z.infer<typeof messagePageSchema>
