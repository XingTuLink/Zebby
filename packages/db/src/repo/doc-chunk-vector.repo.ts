import { sql } from 'drizzle-orm'
import type { Db } from '../client.js'

/** 语义检索候选：切块元数据 + 原始向量字节 */
export interface SemanticCandidate {
  chunkId: string
  docId: string
  docTitle: string
  headingPath: string
  content: string
  seq: number
  pageNo: number | null
  dims: number
  vector: Buffer
}

/** 待建向量的切块 */
export interface PendingVectorChunk {
  chunkId: string
  roomId: string
  content: string
}

/** 把 Float32 向量打成小端字节，SQLite BLOB 原样存储 */
export function packVector(vector: readonly number[]): Buffer {
  const arr = new Float32Array(vector)
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)
}

/** 字节还原为 Float32Array；长度与 dims 不符时返回 null */
export function unpackVector(buffer: Buffer, dims: number): Float32Array | null {
  if (dims <= 0 || buffer.byteLength !== dims * 4) return null
  // 复制一份，避免 Buffer 池化内存与对齐问题
  const copy = new Uint8Array(buffer)
  return new Float32Array(copy.buffer, 0, dims)
}

/** 文档切块向量仓储：按模型名区分，换模型时整体重算 */
export class DocChunkVectorRepository {
  constructor(private readonly db: Db) {}

  /** 覆盖一批切块的向量（同一事务内先删后插） */
  replaceForChunks(
    rows: readonly {
      chunkId: string
      roomId: string
      modelName: string
      dims: number
      vector: readonly number[]
    }[],
  ): void {
    if (rows.length === 0) return
    const createdAt = new Date().getTime()
    this.db.transaction((tx) => {
      for (const row of rows) {
        tx.run(sql`DELETE FROM doc_chunk_vectors WHERE chunk_id = ${row.chunkId}`)
        tx.run(
          sql`INSERT INTO doc_chunk_vectors (chunk_id, room_id, model_name, dims, vector, created_at)
              VALUES (${row.chunkId}, ${row.roomId}, ${row.modelName}, ${row.dims},
                      ${packVector(row.vector)}, ${createdAt})`,
        )
      }
    })
  }

  deleteByDoc(docId: string): void {
    this.db.run(sql`DELETE FROM doc_chunk_vectors WHERE chunk_id IN (
      SELECT id FROM doc_chunks WHERE doc_id = ${docId}
    )`)
  }

  deleteByRoom(roomId: string): void {
    this.db.run(sql`DELETE FROM doc_chunk_vectors WHERE room_id = ${roomId}`)
  }

  /** 清空全部向量（换模型或重建索引时调用） */
  clearAll(): void {
    this.db.run(sql`DELETE FROM doc_chunk_vectors`)
  }

  listCandidates(roomId: string, modelName: string): SemanticCandidate[] {
    return this.db.$client
      .query(
        `SELECT v.chunk_id AS chunkId,
                v.dims AS dims,
                v.vector AS vector,
                c.doc_id AS docId,
                d.title AS docTitle,
                c.heading_path AS headingPath,
                c.content AS content,
                c.seq AS seq,
                c.page_no AS pageNo
         FROM doc_chunk_vectors v
         JOIN doc_chunks c ON c.id = v.chunk_id
         JOIN room_docs d ON d.id = c.doc_id
         WHERE v.room_id = ?1 AND v.model_name = ?2 AND d.status = 'ready'`,
      )
      .all(roomId, modelName) as SemanticCandidate[]
  }

  countByRoom(roomId: string, modelName: string): number {
    const row = this.db.$client
      .query(
        `SELECT count(*) AS c FROM doc_chunk_vectors
         WHERE room_id = ?1 AND model_name = ?2`,
      )
      .get(roomId, modelName) as { c: number } | undefined
    return row?.c ?? 0
  }

  /** 当前模型下仍缺向量的切块数量（用于索引状态展示） */
  countPending(roomId: string, modelName: string): number {
    const row = this.db.$client
      .query(
        `SELECT count(*) AS c
         FROM doc_chunks c
         LEFT JOIN doc_chunk_vectors v
           ON v.chunk_id = c.id AND v.model_name = ?2
         WHERE c.room_id = ?1 AND v.chunk_id IS NULL AND length(trim(c.content)) > 0`,
      )
      .get(roomId, modelName) as { c: number } | undefined
    return row?.c ?? 0
  }

  /** 当前模型下仍缺向量的切块（用于索引队列与状态展示） */
  listPending(roomId: string, modelName: string, limit = 200): PendingVectorChunk[] {
    return this.db.$client
      .query(
        `SELECT c.id AS chunkId, c.room_id AS roomId, c.content AS content
         FROM doc_chunks c
         LEFT JOIN doc_chunk_vectors v
           ON v.chunk_id = c.id AND v.model_name = ?2
         WHERE c.room_id = ?1 AND v.chunk_id IS NULL AND length(trim(c.content)) > 0
         ORDER BY c.doc_id, c.seq
         LIMIT ?3`,
      )
      .all(roomId, modelName, limit) as PendingVectorChunk[]
  }
}
