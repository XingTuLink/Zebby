import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { roomDocs } from '../schema/index.js'
import { rethrowConstraintError } from './errors.js'

export type RoomDocRow = typeof roomDocs.$inferSelect

export type NewRoomDoc = {
  roomId: string
  assetId?: string | null
  title: string
  mime: string
  text: string
  uploaderId: string
  status?: 'ready' | 'failed'
}

export type RoomDocPatch = Partial<Pick<RoomDocRow, 'title' | 'pinned'>>

/** 房间工作区文档仓储：列表按置顶优先、上传时间正序，供注入按同一顺序取用 */
export class RoomDocRepository {
  constructor(private readonly db: Db) {}

  create(input: NewRoomDoc & { id?: string }): RoomDocRow {
    try {
      return this.db
        .insert(roomDocs)
        .values({
          id: input.id ?? randomUUID(),
          roomId: input.roomId,
          assetId: input.assetId ?? null,
          title: input.title,
          mime: input.mime,
          text: input.text,
          uploaderId: input.uploaderId,
          status: input.status ?? 'ready',
          createdAt: new Date(),
        })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): RoomDocRow | null {
    return this.db.select().from(roomDocs).where(eq(roomDocs.id, id)).get() ?? null
  }

  listByRoom(roomId: string): RoomDocRow[] {
    return this.db
      .select()
      .from(roomDocs)
      .where(eq(roomDocs.roomId, roomId))
      .orderBy(desc(roomDocs.pinned), asc(roomDocs.createdAt))
      .all()
  }

  /** 房间内 ready 状态文档数，用于上传上限判定 */
  countByRoom(roomId: string): number {
    const row = this.db
      .select({ c: sql<number>`count(*)` })
      .from(roomDocs)
      .where(and(eq(roomDocs.roomId, roomId), eq(roomDocs.status, 'ready')))
      .get()
    return row?.c ?? 0
  }

  patch(id: string, patch: RoomDocPatch): RoomDocRow | null {
    return this.db
      .update(roomDocs)
      .set(patch)
      .where(eq(roomDocs.id, id))
      .returning()
      .get() ?? null
  }

  delete(id: string): boolean {
    return this.db.delete(roomDocs).where(eq(roomDocs.id, id)).returning().get() !== undefined
  }
}
