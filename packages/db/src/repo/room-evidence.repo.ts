import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { roomEvidences } from '../schema/index.js'

export type RoomEvidenceRow = typeof roomEvidences.$inferSelect

export type NewRoomEvidence = {
  roomId: string
  triggerMessageId: string
  query: string
  itemsJson: string
}

/** 证据卡仓储：一次检索一行，按时间正序读取 */
export class RoomEvidenceRepository {
  constructor(private readonly db: Db) {}

  create(input: NewRoomEvidence): RoomEvidenceRow {
    return this.db
      .insert(roomEvidences)
      .values({
        id: randomUUID(),
        roomId: input.roomId,
        triggerMessageId: input.triggerMessageId,
        query: input.query,
        itemsJson: input.itemsJson,
        createdAt: new Date(),
      })
      .returning()
      .get()
  }

  get(id: string): RoomEvidenceRow | null {
    return this.db.select().from(roomEvidences).where(eq(roomEvidences.id, id)).get() ?? null
  }

  /** 同一触发消息只落一张证据卡：并行分身复用同一份检索结果 */
  findByTrigger(roomId: string, triggerMessageId: string): RoomEvidenceRow | null {
    return (
      this.db
        .select()
        .from(roomEvidences)
        .where(
          and(
            eq(roomEvidences.roomId, roomId),
            eq(roomEvidences.triggerMessageId, triggerMessageId),
          ),
        )
        .orderBy(asc(roomEvidences.createdAt))
        .get() ?? null
    )
  }

  listByRoom(roomId: string, limit = 100): RoomEvidenceRow[] {
    const rows = this.db
      .select()
      .from(roomEvidences)
      .where(eq(roomEvidences.roomId, roomId))
      .orderBy(asc(roomEvidences.createdAt))
      .all()
    return rows.slice(-limit)
  }
}
