import { z } from 'zod'
import { errorPayloadSchema } from './common.js'
import { messageDtoSchema } from './message.js'

/**
 * WebSocket 协议。
 * Client → Server：轻量实时指令；产生内容的动作仍走 REST。
 * Server → Client：全部事件带单调递增 eventId。
 */

// ---------- Client → Server ----------

export const clientOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('hello'), clientTs: z.number().int() }),
  z.object({ op: z.literal('typing'), state: z.boolean() }),
  z.object({ op: z.literal('raise_hand') }),
  z.object({ op: z.literal('abort'), invokeId: z.string().optional() }),
  z.object({ op: z.literal('ack'), lastEventId: z.number().int() }),
])
export type ClientOp = z.infer<typeof clientOpSchema>

// ---------- Server → Client ----------

/** 每个下行事件的公共信封 */
const envelope = <T extends string, P extends z.ZodTypeAny>(event: T, payload: P) =>
  z.object({
    eventId: z.number().int().nonnegative(),
    event: z.literal(event),
    payload: payload,
  })

const presenceStatusSchema = z.enum(['online', 'offline', 'typing'])

export const serverEventSchema = z.discriminatedUnion('event', [
  envelope('snapshot', z.object({ serverTs: z.number().int(), messages: z.array(messageDtoSchema) })),
  envelope('message.created', z.object({ message: messageDtoSchema })),
  envelope('message.delta', z.object({ messageId: z.string(), textDelta: z.string() })),
  envelope('message.done', z.object({ messageId: z.string(), tokensIn: z.number().int(), tokensOut: z.number().int(), cost: z.number() })),
  envelope('message.aborted', z.object({ messageId: z.string() })),
  envelope('message.failed', z.object({ messageId: z.string(), errorKey: z.string() })),
  envelope('presence', z.object({ memberId: z.string(), status: presenceStatusSchema })),
  envelope('queue', z.object({ speak: z.array(z.string()), hands: z.array(z.string()) })),
  envelope('event.batch', z.object({ messages: z.array(messageDtoSchema) })),
  // 看板 / 摘要 / 决议的完整 payload 待补
  envelope('board.updated', z.object({ items: z.array(z.unknown()) })),
  envelope('summary.updated', z.object({ version: z.number().int() })),
  envelope('decision.updated', z.object({ decisionId: z.string(), status: z.string() })),
  envelope('signal.updated', z.object({ personaId: z.string(), flowers: z.number().int(), tomatoes: z.number().int() })),
  envelope('budget', z.object({ usedTokens: z.number().int(), limitTokens: z.number().int().nullable(), hit: z.boolean() })),
  envelope('error', z.object({ error: errorPayloadSchema })),
])
export type ServerEvent = z.infer<typeof serverEventSchema>
