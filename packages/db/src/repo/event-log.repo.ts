import { randomUUID } from 'node:crypto'
import { and, asc, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { eventLogs } from '../schema/index.js'
import type { EventLogRow } from './types.js'

/** 带 SQLite rowid 的事件行，供增量拉取使用 */
export type EventLogWithRowId = EventLogRow & { rowid: number }

export interface AppendEventInput {
  roomId: string
  kind: string
  /** 结构化载荷；null/undefined 落 '{}' */
  payload?: unknown
  /** 固定事件时间（测试/回放对齐用）；缺省取当前时间 */
  at?: Date
}

export class EventLogRepository {
  constructor(private readonly db: Db) {}

  /** 追加一条房间事件并落审计流 */
  append(input: AppendEventInput): EventLogRow {
    return this.db
      .insert(eventLogs)
      .values({
        id: randomUUID(),
        roomId: input.roomId,
        kind: input.kind,
        payloadJson: JSON.stringify(input.payload ?? {}),
        createdAt: input.at ?? new Date(),
      })
      .returning()
      .get()
  }

  /** 按 rowid 正序拉取房间事件；afterRowid 用于增量，默认上限 200 条 */
  listByRoom(
    roomId: string,
    opts: { afterRowid?: number; limit?: number } = {},
  ): EventLogWithRowId[] {
    const conditions = [eq(eventLogs.roomId, roomId)]
    if (opts.afterRowid !== undefined) conditions.push(sql`rowid > ${opts.afterRowid}`)
    return this.db
      .select({
        id: eventLogs.id,
        roomId: eventLogs.roomId,
        kind: eventLogs.kind,
        payloadJson: eventLogs.payloadJson,
        createdAt: eventLogs.createdAt,
        rowid: sql<number>`rowid`,
      })
      .from(eventLogs)
      .where(and(...conditions))
      .orderBy(asc(sql`rowid`))
      .limit(opts.limit ?? 200)
      .all()
  }
}
