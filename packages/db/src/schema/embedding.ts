import { sql } from 'drizzle-orm'
import {
  blob,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import { workspaces } from './workspace.js'
import { rooms } from './room.js'
import { docChunks } from './doc-chunk.js'

/**
 * 向量检索配置（工作区级）。
 * 与 model_configs 分开建表：聊天模型与 embedding 模型能力不同，不能混入分身选型下拉。
 * 同一工作区至多一个启用中的配置，由部分唯一索引兜底。
 */
export const embeddingConfigs = sqliteTable(
  'embedding_configs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    protocol: text('protocol', { enum: ['openai_compatible', 'ollama'] }).notNull(),
    baseUrl: text('base_url').notNull(),
    modelName: text('model_name').notNull(),
    apiKeyEncrypted: text('api_key_encrypted'),
    keyEncVersion: integer('key_enc_version').notNull().default(0),
    /** 向量维度；首次成功调用后回填，0 = 未知 */
    dims: integer('dims').notNull().default(0),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    uniqueIndex('embedding_configs_workspace_enabled_uq')
      .on(t.workspaceId)
      .where(sql`${t.enabled} = 1`),
  ],
)

/**
 * 文档切块向量。与 doc_chunks 分离存储：
 * 换 embedding 模型时只重建本表，切块与 FTS 索引不受影响。
 * vector 为 Float32 小端字节序的原始字节。
 */
export const docChunkVectors = sqliteTable(
  'doc_chunk_vectors',
  {
    chunkId: text('chunk_id')
      .primaryKey()
      .references(() => docChunks.id, { onDelete: 'cascade' }),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    /** 生成该向量的模型名；换模型后旧向量据此淘汰 */
    modelName: text('model_name').notNull(),
    dims: integer('dims').notNull(),
    vector: blob('vector', { mode: 'buffer' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('doc_chunk_vectors_room_idx').on(t.roomId)],
)
