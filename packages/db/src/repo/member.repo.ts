import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, ne } from 'drizzle-orm'
import type { Db } from '../client.js'
import { roomMembers } from '../schema/index.js'
import type { NewRoomMember, RoomMemberRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

type SeatRoleValue = 'facilitator' | 'clerk' | 'draftsperson' | null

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

  /** 账号当前在席（未退席）的房间 id 列表，供房间可见范围批量判定 */
  listActiveRoomIdsByUser(userId: string): string[] {
    return this.db
      .select({ roomId: roomMembers.roomId })
      .from(roomMembers)
      .where(and(eq(roomMembers.userId, userId), isNull(roomMembers.leftAt)))
      .all()
      .map((r) => r.roomId)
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

  /** 退席：记录离开时间并置为离线（重复调用幂等） */
  leave(id: string, at = new Date()): RoomMemberRow | null {
    return (
      this.db
        .update(roomMembers)
        .set({ leftAt: at, online: false })
        .where(eq(roomMembers.id, id))
        .returning()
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

  /**
   * 指派/卸任职能席位（一个席位同房仅一人，一个分身最多占一席）。
   * 事务内：先腾空同房内占该席位的其他人，再把目标成员改到新席位
   * （同一成员从另一席位改任时，其旧席位随行更新自然释放）。
   */
  assignSeatRole(roomId: string, memberId: string, seatRole: SeatRoleValue): RoomMemberRow | null {
    return this.db.transaction((tx) => {
      if (seatRole) {
        tx.update(roomMembers)
          .set({ seatRole: null })
          .where(
            and(
              eq(roomMembers.roomId, roomId),
              eq(roomMembers.seatRole, seatRole),
              ne(roomMembers.id, memberId),
            ),
          )
          .run()
      }
      return tx
        .update(roomMembers)
        .set({ seatRole })
        .where(and(eq(roomMembers.id, memberId), eq(roomMembers.roomId, roomId)))
        .returning()
        .get()
    })
  }
}
