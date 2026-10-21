import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { rooms } from './room.js'
import { roomDocs } from './room-doc.js'

/**
 * 工作区文档切块：按标题/段落切分后的最小检索单元。
 * 正文原文存 content，headingPath 记录所属标题链，charStart/charEnd 定位回原文。
 */
export const docChunks = sqliteTable(
  'doc_chunks',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    docId: text('doc_id')
      .notNull()
      .references(() => roomDocs.id, { onDelete: 'cascade' }),
    /** 文档内顺序，从 0 开始 */
    seq: integer('seq').notNull(),
    /** 标题链，如「部署 / 环境变量」，无标题时为空串 */
    headingPath: text('heading_path').notNull().default(''),
    content: text('content').notNull(),
    /** 块首字符在文档全文中的偏移（含） */
    charStart: integer('char_start').notNull().default(0),
    /** 块尾字符偏移（不含） */
    charEnd: integer('char_end').notNull().default(0),
    /** 块首所在的 PDF 物理页码；非 PDF 为 null */
    pageNo: integer('page_no'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    index('doc_chunks_room_idx').on(t.roomId),
    uniqueIndex('doc_chunks_doc_seq_uq').on(t.docId, t.seq),
  ],
)

export type DocChunkRow = typeof docChunks.$inferSelect
