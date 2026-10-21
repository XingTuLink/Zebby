import { randomUUID } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { docChunks } from '../schema/index.js'
import { buildFtsMatch, tokenizeForFts } from '../search.js'

export type DocChunkRow = typeof docChunks.$inferSelect

export type NewDocChunk = {
  id?: string
  roomId: string
  docId: string
  seq: number
  headingPath: string
  content: string
  charStart: number
  charEnd: number
  /** PDF 物理页码；非 PDF 省略 */
  pageNo?: number | null
}

export interface DocChunkHit {
  chunkId: string
  docId: string
  docTitle: string
  headingPath: string
  content: string
  seq: number
  /** PDF 物理页码；非 PDF 为 null */
  pageNo: number | null
  /** FTS5 bm25 分数，越小越相关 */
  score: number
}

/** 文档切块仓储：写入时同步 FTS5 索引，删除由触发器兜底清理 */
export class DocChunkRepository {
  constructor(private readonly db: Db) {}

  /** 覆盖某篇文档的全部切块（上传、重新解析时调用） */
  replaceForDoc(input: { roomId: string; docId: string; chunks: NewDocChunk[] }): DocChunkRow[] {
    const createdAt = new Date()
    this.db.transaction((tx) => {
      tx.run(sql`DELETE FROM doc_chunks_fts WHERE chunk_id IN (
        SELECT id FROM doc_chunks WHERE doc_id = ${input.docId}
      )`)
      tx.delete(docChunks).where(eq(docChunks.docId, input.docId)).run()
      for (const chunk of input.chunks) {
        const row = {
          id: chunk.id ?? randomUUID(),
          roomId: input.roomId,
          docId: input.docId,
          seq: chunk.seq,
          headingPath: chunk.headingPath,
          content: chunk.content,
          charStart: chunk.charStart,
          charEnd: chunk.charEnd,
          pageNo: chunk.pageNo ?? null,
          createdAt,
        }
        tx.insert(docChunks).values(row).run()
        const tokenized = tokenizeForFts(row.content)
        if (tokenized) {
          tx.run(sql`INSERT INTO doc_chunks_fts (chunk_id, room_id, content)
            VALUES (${row.id}, ${row.roomId}, ${tokenized})`)
        }
      }
    })
    return this.listByDoc(input.docId)
  }

  listByDoc(docId: string): DocChunkRow[] {
    return this.db
      .select()
      .from(docChunks)
      .where(eq(docChunks.docId, docId))
      .orderBy(asc(docChunks.seq))
      .all()
  }

  listByRoom(roomId: string): DocChunkRow[] {
    return this.db
      .select()
      .from(docChunks)
      .where(eq(docChunks.roomId, roomId))
      .orderBy(asc(docChunks.docId), asc(docChunks.seq))
      .all()
  }

  countByRoom(roomId: string): number {
    const row = this.db
      .select({ c: sql<number>`count(*)` })
      .from(docChunks)
      .where(eq(docChunks.roomId, roomId))
      .get()
    return row?.c ?? 0
  }

  /** 房间内切块正文总字符数，用于判断是否直通全量注入 */
  totalChars(roomId: string): number {
    const row = this.db
      .select({ c: sql<number>`coalesce(sum(length(content)), 0)` })
      .from(docChunks)
      .where(eq(docChunks.roomId, roomId))
      .get()
    return row?.c ?? 0
  }

  deleteByDoc(docId: string): void {
    this.db.delete(docChunks).where(eq(docChunks.docId, docId)).run()
  }

  /** FTS5 短语 AND 检索（自由文本按空白词 AND），按 bm25 升序返回最相关的块 */
  search(roomId: string, query: string, limit = 12): DocChunkHit[] {
    const match = buildFtsMatch(query)
    if (!match) return []
    return this.searchMatch(roomId, match, limit)
  }

  /** 以调用方构造好的 FTS5 MATCH 表达式检索（如 OR 连接的二元词组） */
  searchMatch(roomId: string, match: string, limit = 12): DocChunkHit[] {
    return this.db.$client
      .query(
        `SELECT c.id AS chunkId,
                c.doc_id AS docId,
                d.title AS docTitle,
                c.heading_path AS headingPath,
                c.content AS content,
                c.seq AS seq,
                c.page_no AS pageNo,
                bm25(doc_chunks_fts) AS score
         FROM doc_chunks_fts
         JOIN doc_chunks c ON c.id = doc_chunks_fts.chunk_id
         JOIN room_docs d ON d.id = c.doc_id
         WHERE doc_chunks_fts MATCH ?1 AND doc_chunks_fts.room_id = ?2
         ORDER BY bm25(doc_chunks_fts)
         LIMIT ?3`,
      )
      .all(match, roomId, limit) as DocChunkHit[]
  }
}
