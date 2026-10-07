import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { rooms } from '../schema/index.js'
import type { RoomStatus } from '@zebby/shared'
import type { NewRoom, RoomPatch, RoomRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

export class RoomRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewRoom, 'id' | 'createdAt'> & { id?: string }): RoomRow {
    const row: NewRoom = {
      id: input.id ?? randomUUID(),
      createdAt: new Date(),
      ...input,
    }
    try {
      return this.db.insert(rooms).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): RoomRow | null {
    return this.db.select().from(rooms).where(eq(rooms.id, id)).get() ?? null
  }

  listByWorkspace(workspaceId: string): RoomRow[] {
    return this.db
      .select()
      .from(rooms)
      .where(eq(rooms.workspaceId, workspaceId))
      .orderBy(asc(rooms.createdAt))
      .all()
  }

  /** 物理删除（成员/消息外键级联）；正常业务流转走 setStatus，仅补偿与管理场景使用 */
  delete(id: string): boolean {
    return (
      this.db.delete(rooms).where(eq(rooms.id, id)).returning().get() !== undefined
    )
  }

  patch(id: string, patch: RoomPatch): RoomRow | null {
    try {
      return this.db.update(rooms).set(patch).where(eq(rooms.id, id)).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 状态机流转：closed 记录关闭时间，archived 记录归档时间 */
  setStatus(id: string, status: RoomStatus, at = new Date()): RoomRow | null {
    const set: RoomPatch = { status }
    if (status === 'closed') set.closedAt = at
    if (status === 'archived') set.archivedAt = at
    try {
      return this.db.update(rooms).set(set).where(eq(rooms.id, id)).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  setCurrentSummary(id: string, summaryVersionId: string | null): RoomRow | null {
    return this.patch(id, { currentSummaryVersionId: summaryVersionId })
  }
}
