import { sql } from 'drizzle-orm'
import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core'
import type { ReactionKind } from '@zebby/shared'
import { personas } from './model.js'
import { messages } from './message.js'

/** 分身的风格标签；撤销是软删除，投票历史保留 */
export const personaTags = sqliteTable(
  'persona_tags',
  {
    id: text('id').primaryKey(),
    personaId: text('persona_id')
      .notNull()
      .references(() => personas.id, { onDelete: 'cascade' }),
    tagText: text('tag_text').notNull(),
    /** trim + 小写后的归一化文本，用于聚合投票 */
    tagKey: text('tag_key').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    revokedBy: text('revoked_by'),
    revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    // 同一分身下同一标签只允许存在一条未撤销记录（部分唯一索引）
    uniqueIndex('persona_tags_active_uq')
      .on(t.personaId, t.tagKey)
      .where(sql`${t.revokedAt} is null`),
  ],
)

export const tagVotes = sqliteTable(
  'tag_votes',
  {
    id: text('id').primaryKey(),
    tagId: text('tag_id')
      .notNull()
      .references(() => personaTags.id, { onDelete: 'cascade' }),
    /** 投票主体：无账号阶段为固定本机主体，协同后为 user_id */
    voterKey: text('voter_key').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('tag_votes_tag_voter_uq').on(t.tagId, t.voterKey)],
)

/** 花/番茄跨房间物化累计，由 reaction 写入时事务内维护 */
export const personaSignalTotals = sqliteTable('persona_signal_totals', {
  personaId: text('persona_id')
    .primaryKey()
    .references(() => personas.id, { onDelete: 'cascade' }),
  flowers: integer('flowers').notNull().default(0),
  tomatoes: integer('tomatoes').notNull().default(0),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
})

export const reactions = sqliteTable(
  'reactions',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    personaId: text('persona_id')
      .notNull()
      .references(() => personas.id),
    kind: text('kind', { enum: ['flower', 'tomato'] }).$type<ReactionKind>().notNull(),
    voterKey: text('voter_key').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    // 不设唯一约束：花/茄是"打赏/嘘声"，同一主体可对同一条发言连续送出多份
    index('reactions_message_kind_idx').on(t.messageId, t.kind),
    index('reactions_persona_idx').on(t.personaId),
  ],
)
