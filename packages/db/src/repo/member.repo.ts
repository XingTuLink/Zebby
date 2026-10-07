import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { Db } from '../client.js'
import { roomMembers } from '../schema/index.js'
import type { NewRoomMember, RoomMemberRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

export class RoomMemberRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewRoomMember, 'id' | 'joinedAt'> & { id?: string }): RoomMemberRow {
    const row: NewRoomMember = {
      id: input.id ?? randomUUID(),
      joinedAt: new Date(),
      ...input,
    }
    try {
      return this.db.insert(roomMembers).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): RoomMemberRow | null {
    return this.db.select().from(roomMembers).where(eq(roomMembers.id, id)).get() ?? null
  }

  /** 默认只返在席（未退席）成员，按入座顺序 */
  listByRoom(
    roomId: string,
    options: { includeLeft?: boolean } = {},
  ): RoomMemberRow[] {
    const conditions = options.includeLeft
      ? [eq(roomMembers.roomId, roomId)]
      : [eq(roomMembers.roomId, roomId), isNull(roomMembers.leftAt)]
    return this.db
      .select()
      .from(roomMembers)
      .where(and(...conditions))
      .orderBy(asc(roomMembers.joinedAt))
      .all()
  }

  findActiveByPersona(roomId: string, personaId: string): RoomMemberRow | null {
    return (
      this.db
        .select()
        .from(roomMembers)
        .where(
          and(
            eq(roomMembers.roomId, roomId),
            eq(roomMembers.personaId, personaId),
            isNull(roomMembers.leftAt),
          ),
        )
        .get() ?? null
    )
  }

  setOnline(id: string, online: boolean): RoomMemberRow | null {
    try {
      return this.db
        .update(roomMembers)
        .set({ online })
        .where(eq(roomMembers.id, id))
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }
}
