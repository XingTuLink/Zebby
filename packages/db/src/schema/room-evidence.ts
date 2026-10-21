import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import { rooms } from './room.js'

/**
 * 证据卡：记录一次检索由哪条消息触发、用了什么 query、命中了哪些块。
 * 独立于消息表，避免污染「已上墙永不撤回」等消息不变量。
 */
export const roomEvidences = sqliteTable(
  'room_evidences',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    /** 触发本次检索的真人消息 */
    triggerMessageId: text('trigger_message_id').notNull(),
    /** 实际送入 FTS5 的查询词 */
    query: text('query').notNull(),
    /** 命中条目 JSON：chunkId、docId、title、headingPath、snippet、score */
    itemsJson: text('items_json').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('room_evidences_room_created_idx').on(t.roomId, t.createdAt)],
)

export type RoomEvidenceRow = typeof roomEvidences.$inferSelect
