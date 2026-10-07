import type { Database } from 'bun:sqlite'

/** 汉字区间（扩展 A / 基本区 / 兼容表意文字） */
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g

/**
 * FTS 分词预处理：每个汉字两侧插空格，使 unicode61 按字建索引。
 * 拉丁词不拆开（Zebby、streaming 保持整词）；查询侧同样处理。
 */
export function tokenizeForFts(text: string): string {
  return text
    .replace(HAN, (ch) => ` ${ch} `)
    .replace(/\s+/g, ' ')
    .trim()
}

export interface MessageSearchHit {
  messageId: string
}

/**
 * 把自由文本转成 FTS5 MATCH 表达式：
 * 每个空白词做与索引侧一致的汉字空格化后包成短语引号（引号转义），词间 AND。
 * 空查询返回 null。
 */
export function buildFtsMatch(rawQuery: string): string | null {
  const terms = rawQuery.trim().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return null
  return terms
    .map((term) => `"${tokenizeForFts(term).replace(/"/g, '""')}"`)
    .join(' ')
}

/**
 * 同步单条消息的 FTS 索引（先删后插）。
 * 必须与消息写入处于同一事务；text 为空表示该消息不建索引。
 */
export function syncMessageFts(
  raw: Database,
  msg: { messageId: string; roomId: string; text: string | null | undefined },
): void {
  raw.query('DELETE FROM messages_fts WHERE message_id = ?1').run(msg.messageId)
  if (!msg.text) return
  const tokenized = tokenizeForFts(msg.text)
  if (!tokenized) return
  raw
    .query('INSERT INTO messages_fts (message_id, room_id, content) VALUES (?1, ?2, ?3)')
    .run(msg.messageId, msg.roomId, tokenized)
}

/** 房间内消息全文检索，按 FTS5 rank 排序，默认最多 50 条 */
export function searchRoomMessages(
  raw: Database,
  roomId: string,
  query: string,
  options: { limit?: number } = {},
): MessageSearchHit[] {
  const match = buildFtsMatch(query)
  if (!match) return []
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
  return raw
    .query(
      `SELECT message_id AS messageId
       FROM messages_fts
       WHERE messages_fts MATCH ?1 AND room_id = ?2
       ORDER BY rank
       LIMIT ?3`,
    )
    .all(match, roomId, limit) as MessageSearchHit[]
}
