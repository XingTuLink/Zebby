import { sqliteTable, text, integer, real, uniqueIndex, index } from 'drizzle-orm/sqlite-core'
import type { MessageStatus, MessageType, SenderKind } from '@zebby/shared'
import { rooms } from './room.js'
import { modelConfigs, personas } from './model.js'

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    senderKind: text('sender_kind', { enum: ['human', 'persona', 'system'] })
      .$type<SenderKind>()
      .notNull(),
    senderId: text('sender_id'),
    type: text('type', {
      enum: [
        'text',
        'image',
        'quote',
        'system',
        'status',
        'tool',
        'comment',
        'artifact',
        'task_run',
      ],
    })
      .$type<MessageType>()
      .notNull(),
    /** 形状由 type 决定，入站时经 zod 校验后序列化 */
    payloadJson: text('payload_json').notNull(),
    threadRootId: text('thread_root_id'),
    replyToId: text('reply_to_id'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: ['streaming', 'done', 'aborted', 'failed'] })
      .$type<MessageStatus>()
      .notNull()
      .default('streaming'),
    tokensIn: integer('tokens_in').notNull().default(0),
    tokensOut: integer('tokens_out').notNull().default(0),
    /** 上游回传的 prompt 缓存命中输入 token；厂商未上报时保持 0 */
    cachedInTokens: integer('cached_in_tokens').notNull().default(0),
    cost: real('cost').notNull().default(0),
    /** 厂商未返回 usage 而按 chunk 估算时置 true */
    costEstimated: integer('cost_estimated', { mode: 'boolean' }).notNull().default(false),
    modelConfigId: text('model_config_id').references(() => modelConfigs.id, {
      onDelete: 'set null',
    }),
    personaId: text('persona_id').references(() => personas.id, { onDelete: 'set null' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    index('messages_room_created_idx').on(t.roomId, t.createdAt),
    index('messages_thread_idx').on(t.threadRootId),
  ],
)

/** 消息引用（人言引用 / AI 结构化引用同表，AI 引用须服务端校验归属） */
export const messageRefs = sqliteTable(
  'message_refs',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    refMessageId: text('ref_message_id')
      .notNull()
      .references(() => messages.id),
    excerpt: text('excerpt').notNull(),
  },
  (t) => [uniqueIndex('message_refs_pair_uq').on(t.messageId, t.refMessageId)],
)
