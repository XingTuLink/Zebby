import { sqliteTable, text, integer, real, index } from 'drizzle-orm/sqlite-core'
import { rooms } from './room.js'
import { personas, modelConfigs } from './model.js'
import { messages } from './message.js'

export const boardItems = sqliteTable(
  'board_items',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    sourceMessageId: text('source_message_id').references(() => messages.id, {
      onDelete: 'set null',
    }),
    raisedBy: text('raised_by').notNull(),
    raisedAt: integer('raised_at', { mode: 'timestamp_ms' }).notNull(),
    status: text('status', { enum: ['pending', 'in_progress', 'suspended', 'decided'] })
      .notNull()
      .default('pending'),
    /** 指派对象类型：具体账号或席位职能 */
    assigneeKind: text('assignee_kind', { enum: ['account', 'seat_role'] }),
    assigneeRef: text('assignee_ref'),
    decidedAt: integer('decided_at', { mode: 'timestamp_ms' }),
    note: text('note').notNull().default(''),
  },
  (t) => [index('board_items_room_idx').on(t.roomId, t.status)],
)

/** 摘要版本：每次自动压缩或人工编辑新增一行，room 上的指针原子切换 */
export const summaryVersions = sqliteTable(
  'summary_versions',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    source: text('source', { enum: ['auto', 'manual'] }).notNull(),
    /** 三段式：已确认事实 / 未决分歧 / 待验证问题 */
    bodyJson: text('body_json').notNull(),
    pinnedIdsJson: text('pinned_ids_json').notNull().default('[]'),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    supersededAt: integer('superseded_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('summary_versions_room_idx').on(t.roomId, t.version)],
)

export const decisions = sqliteTable(
  'decisions',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    draftspersonPersonaId: text('draftsperson_persona_id').references(() => personas.id),
    body: text('body').notNull(),
    status: text('status', {
      enum: ['draft', 'consensus', 'partial_consensus', 'signed'],
    })
      .notNull()
      .default('draft'),
    windowExpiresAt: integer('window_expires_at', { mode: 'timestamp_ms' }),
    signedBy: text('signed_by'),
    signedAt: integer('signed_at', { mode: 'timestamp_ms' }),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('decisions_room_idx').on(t.roomId, t.status)],
)

export const decisionObjections = sqliteTable('decision_objections', {
  id: text('id').primaryKey(),
  decisionId: text('decision_id')
    .notNull()
    .references(() => decisions.id, { onDelete: 'cascade' }),
  raiserKind: text('raiser_kind', { enum: ['human', 'persona'] }).notNull(),
  raiserId: text('raiser_id').notNull(),
  content: text('content').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
})

/** 每次模型调用一条；费用按模型配置（key 持有方）归属，可跨分身合并 */
export const costRecords = sqliteTable(
  'cost_records',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    messageId: text('message_id').references(() => messages.id, { onDelete: 'set null' }),
    modelConfigId: text('model_config_id')
      .notNull()
      .references(() => modelConfigs.id),
    personaId: text('persona_id').references(() => personas.id, { onDelete: 'set null' }),
    tokensIn: integer('tokens_in').notNull().default(0),
    tokensOut: integer('tokens_out').notNull().default(0),
    cost: real('cost').notNull().default(0),
    ownerKind: text('owner_kind', { enum: ['host', 'byok_user'] }).notNull(),
    ownerRef: text('owner_ref').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    index('cost_records_room_idx').on(t.roomId, t.createdAt),
    index('cost_records_config_idx').on(t.modelConfigId),
  ],
)

/** 房间事件流：驱动模板化播报，也是审计记录 */
export const eventLogs = sqliteTable(
  'event_logs',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id').references(() => rooms.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    payloadJson: text('payload_json').notNull().default('{}'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('event_logs_room_idx').on(t.roomId, t.createdAt)],
)
