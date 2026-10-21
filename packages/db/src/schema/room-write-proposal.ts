import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import { rooms } from './room.js'

/**
 * AI 写作提案：分身自判想写文档时只登记提案，等真人确认后由代码落盘。
 * 提案不直接产生 room_docs 行，避免模型单方面往工作区添文件。
 */
export const roomWriteProposals = sqliteTable(
  'room_write_proposals',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    /** 触发提案的分身消息 */
    messageId: text('message_id').notNull(),
    personaId: text('persona_id').notNull(),
    /** 工作区根目录下的一级子目录名 */
    dirName: text('dir_name').notNull(),
    /** 固定 .md 的文件名 */
    fileName: text('file_name').notNull(),
    title: text('title').notNull(),
    /** 待写入正文（取该条已清洗的发言正文） */
    content: text('content').notNull(),
    status: text('status', { enum: ['pending', 'confirmed', 'cancelled'] })
      .notNull()
      .default('pending'),
    /** 确认后落成的文档 id */
    docId: text('doc_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    resolvedAt: integer('resolved_at', { mode: 'timestamp_ms' }),
    /** 执行确认/取消的账号 id */
    resolvedBy: text('resolved_by'),
  },
  (t) => [
    index('room_write_proposals_room_idx').on(t.roomId),
    index('room_write_proposals_status_idx').on(t.roomId, t.status),
  ],
)
