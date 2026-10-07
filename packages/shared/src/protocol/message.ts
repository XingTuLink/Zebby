import { z } from 'zod'
import { messageStatusSchema, messageTypeSchema, senderKindSchema } from './enums.js'

/**
 * 消息 DTO。
 * payload 形状由 type 决定，后续按消息类型细化为判别联合。
 */
export const messageDtoSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  senderKind: senderKindSchema,
  senderId: z.string().nullable(),
  type: messageTypeSchema,
  payload: z.unknown(),
  status: messageStatusSchema,
  /** ISO 时间字符串 */
  ts: z.string(),
  personaId: z.string().optional(),
})
export type MessageDto = z.infer<typeof messageDtoSchema>
