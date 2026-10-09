import { randomUUID } from 'node:crypto'
import { asc, desc, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { rooms, summaryVersions } from '../schema/index.js'
import type { SummaryVersionRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

export interface CreateVersionInput {
  roomId: string
  source: 'auto' | 'manual'
  bodyJson: string
  pinnedIdsJson?: string
  createdBy: string
  id?: string
  at?: Date
}

export class SummaryVersionRepository {
  constructor(private readonly db: Db) {}

  /**
   * 原子写入新版本：version 在房间内单调 +1，旧当前版本置 supersededAt，
   * room 指针切到新版本。三步同一事务，保证"当前版本唯一"。
   */
  createVersion(input: CreateVersionInput): SummaryVersionRow {
    try {
      return this.db.transaction((tx) => {
        const room = tx.select().from(rooms).where(eq(rooms.id, input.roomId)).get()
        if (!room) throw new Error('room_not_found')

        const last = tx
          .select({ v: sql<number>`coalesce(max(${summaryVersions.version}), 0)` })
          .from(summaryVersions)
          .where(eq(summaryVersions.roomId, input.roomId))
          .get()
        const version = (last?.v ?? 0) + 1
        const now = input.at ?? new Date()

        if (room.currentSummaryVersionId) {
          tx.update(summaryVersions)
            .set({ supersededAt: now })
            .where(eq(summaryVersions.id, room.currentSummaryVersionId))
            .run()
        }

        const row = tx
          .insert(summaryVersions)
          .values({
            id: input.id ?? randomUUID(),
            roomId: input.roomId,
            version,
            source: input.source,
            bodyJson: input.bodyJson,
            pinnedIdsJson: input.pinnedIdsJson ?? '[]',
            createdBy: input.createdBy,
            createdAt: now,
          })
          .returning()
          .get()

        tx.update(rooms)
          .set({ currentSummaryVersionId: row.id })
          .where(eq(rooms.id, input.roomId))
          .run()
        return row
      })
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): SummaryVersionRow | null {
    return this.db.select().from(summaryVersions).where(eq(summaryVersions.id, id)).get() ?? null
  }

  /** 房间当前生效版本（经 room 指针） */
  getCurrent(roomId: string): SummaryVersionRow | null {
    const room = this.db.select().from(rooms).where(eq(rooms.id, roomId)).get()
    if (!room?.currentSummaryVersionId) return null
    return this.get(room.currentSummaryVersionId)
  }

  /** 版本历史：新版本在前 */
  listByRoom(roomId: string, limit = 50): SummaryVersionRow[] {
    return this.db
      .select()
      .from(summaryVersions)
      .where(eq(summaryVersions.roomId, roomId))
      .orderBy(desc(summaryVersions.version), asc(summaryVersions.id))
      .limit(limit)
      .all()
  }
}
