import { z } from 'zod'
import { errorPayloadSchema } from './common.js'
import { messageDtoSchema, messageRefSchema } from './message.js'
import { roomDtoSchema, roomMemberDtoSchema } from './room.js'

/**
 * WebSocket 协议（/ws/room/:roomId）。
 * Client → Server：轻量实时指令；产生内容的动作仍走 REST。
 * Server → Client：全部事件带房间频道内单调递增 eventId。
 */

// ---------- Client → Server ----------

export const clientOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('hello'),
      clientTs: z.number().int(),
      /** 重连时携带最后收到的 eventId；命中事件窗则只收增量，否则重下快照 */
      lastEventId: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ op: z.literal('typing'), state: z.boolean() }).strict(),
  z.object({ op: z.literal('raise_hand') }).strict(),
  z.object({ op: z.literal('abort'), invokeId: z.string().min(1).nullable().optional() }).strict(),
  z.object({ op: z.literal('ack'), lastEventId: z.number().int() }).strict(),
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

export const presenceStatusSchema = z.enum(['online', 'offline', 'typing'])

/** 快照基线：房间元信息、席位、最近一页消息 */
const snapshotPayloadSchema = z
  .object({
    serverTs: z.number().int(),
    room: roomDtoSchema,
    members: z.array(roomMemberDtoSchema),
    messages: z.array(messageDtoSchema),
    /** 房间内各线程根消息的回复总数（含不在本页消息窗口内的回复） */
    threadCounts: z.record(z.string(), z.number().int().nonnegative()),
  })
  .strict()

/**
 * 频道内可回放事件（重放窗口中持久化的事件）。
 * snapshot/replay 只是连接基线动作，本身不可回放，避免类型自引用。
 */
const broadcastEventSchema = z.discriminatedUnion('event', [
  envelope('room.updated', z.object({ room: roomDtoSchema }).strict()),
  envelope('message.created', z.object({ message: messageDtoSchema }).strict()),
  envelope(
    'message.delta',
    z.object({ messageId: z.string(), textDelta: z.string() }).strict(),
  ),
  envelope(
    'message.reasoning',
    z.object({ messageId: z.string(), textDelta: z.string() }).strict(),
  ),
  envelope(
    'message.done',
    z
      .object({
        messageId: z.string(),
        tokensIn: z.number().int(),
        tokensOut: z.number().int(),
        cost: z.number(),
        costEstimated: z.boolean(),
        /** 终态规范文本（AI 引用标记块剥离后的正文）；缺省表示沿用流式文本 */
        text: z.string().optional(),
        /** 终态引用；存在时消息落为 quote 类型 */
        refs: z.array(messageRefSchema).optional(),
      })
      .strict(),
  ),
  envelope(
    'message.aborted',
    z.object({ messageId: z.string(), partialKept: z.boolean() }).strict(),
  ),
  envelope('message.failed', z.object({ messageId: z.string(), errorKey: z.string() }).strict()),
  envelope(
    'presence',
    z
      .object({
        memberId: z.string(),
        status: presenceStatusSchema,
        memberKind: z.enum(['human', 'persona']).optional(),
        displayName: z.string().optional(),
      })
      .strict(),
  ),
  envelope(
    'queue',
    z.object({ speak: z.array(z.string()), hands: z.array(z.string()) }).strict(),
  ),
  envelope('event.batch', z.object({ messages: z.array(messageDtoSchema) }).strict()),
  // 看板 / 摘要 / 决议 / 花茄的完整 payload 随后续里程碑细化
  envelope('board.updated', z.object({ items: z.array(z.unknown()) }).strict()),
  envelope('summary.updated', z.object({ version: z.number().int() }).strict()),
  envelope('decision.updated', z.object({ decisionId: z.string(), status: z.string() }).strict()),
  envelope(
    'signal.updated',
    z
      .object({ personaId: z.string(), flowers: z.number().int(), tomatoes: z.number().int() })
      .strict(),
  ),
  envelope(
    'budget',
    z
      .object({ usedTokens: z.number().int(), limitTokens: z.number().int().nullable(), hit: z.boolean() })
      .strict(),
  ),
  envelope('error', z.object({ error: errorPayloadSchema }).strict()),
])
export type BroadcastEvent = z.infer<typeof broadcastEventSchema>

/** 增量补发：事件窗命中 lastEventId 时返回，载荷为历史可回放事件 */
const replayPayloadSchema = z
  .object({ events: z.array(broadcastEventSchema) })
  .strict()

export const serverEventSchema = z.discriminatedUnion('event', [
  envelope('snapshot', snapshotPayloadSchema),
  envelope('replay', replayPayloadSchema),
  ...broadcastEventSchema.options,
])
export type ServerEvent = z.infer<typeof serverEventSchema>

/** 事件名联合，供频道层按事件类型索引 */
export type ServerEventName = ServerEvent['event']
