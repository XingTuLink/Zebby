import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import { rooms } from './room.js'
import { fileAssets } from './asset.js'

/**
 * 房间工作区文档：原始字节与元数据落在 file_assets，此处只存抽取出的纯文本与展示信息。
 */
export const roomDocs = sqliteTable(
  'room_docs',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    /** 原始字节的资产行；资产被清理时置空，不影响文本注入 */
    assetId: text('asset_id').references(() => fileAssets.id, { onDelete: 'set null' }),
    /** 清洗后的原始文件名，仅用于展示，不参与磁盘路径 */
    title: text('title').notNull(),
    mime: text('mime').notNull(),
    /** 抽取的纯文本（txt/md 即文件内容本身；PDF/DOCX 为抽取结果），注入分身上下文用 */
    text: text('text').notNull(),
    /** PDF 正文的页码边界 JSON（[{pageNo,start,end}]），供切块标注物理页码；非 PDF 为 null */
    pageMap: text('page_map'),
    /** 置顶文档在背景注入时优先占用预算 */
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    uploaderId: text('uploader_id').notNull(),
    status: text('status', { enum: ['ready', 'failed'] }).notNull().default('ready'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('room_docs_room_idx').on(t.roomId)],
)
