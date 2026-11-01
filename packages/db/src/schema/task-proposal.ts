import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import { rooms } from './room.js'

/**
 * 待确认的定时任务草案：确认前不写任务表，只在这里留档，
 * 进程重启后弹窗仍在；确认/取消只改状态，用于同轮后续分身不再重复打扰。
 */
export const taskProposals = sqliteTable(
  'task_proposals',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    /** 触发提议的工具消息；缺失时为空 */
    messageId: text('message_id'),
    /** 去重键：turn:<turnId> 或 msg:<messageId>；无轮次与消息信息时为空 */
    dedupeKey: text('dedupe_key'),
    /** TaskDraft 序列化原文 */
    draftJson: text('draft_json').notNull(),
    status: text('status', { enum: ['pending', 'confirmed', 'cancelled'] })
      .notNull()
      .default('pending'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    resolvedAt: integer('resolved_at', { mode: 'timestamp_ms' }),
    /** 确认/取消的管理员账号 id */
    resolvedBy: text('resolved_by'),
  },
  (t) => [
    index('task_proposals_room_status_idx').on(t.roomId, t.status),
    index('task_proposals_dedupe_idx').on(t.dedupeKey),
  ],
)
