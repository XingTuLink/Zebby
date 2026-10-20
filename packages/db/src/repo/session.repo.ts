import { eq, like } from 'drizzle-orm'
import type { Db } from '../client.js'
import { sessions } from '../schema/index.js'
import type { NewSession, SessionRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 解锁列表口袋：坏 JSON / 非数组一律回落空表 */
function parseUnlockedRooms(json: string | null | undefined): string[] {
  if (!json) return []
  try {
    const value: unknown = JSON.parse(json)
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export class SessionRepository {
  constructor(private readonly db: Db) {}

  /** id 由调用方提供（随机 token 的 sha256），不在此生成 */
  create(input: NewSession): SessionRow {
    try {
      return this.db.insert(sessions).values(input).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): SessionRow | null {
    return this.db.select().from(sessions).where(eq(sessions.id, id)).get() ?? null
  }

  touch(id: string, at = new Date()): SessionRow | null {
    return (
      this.db.update(sessions).set({ lastSeenAt: at }).where(eq(sessions.id, id)).returning().get() ??
      null
    )
  }

  revoke(id: string, at = new Date()): SessionRow | null {
    return (
      this.db.update(sessions).set({ revokedAt: at }).where(eq(sessions.id, id)).returning().get() ??
      null
    )
  }

  /** 撤销某用户的全部有效会话（改密、禁用等场景） */
  revokeAllByUser(userId: string, at = new Date()): number {
    const rows = this.db
      .update(sessions)
      .set({ revokedAt: at })
      .where(eq(sessions.userId, userId))
      .returning({ id: sessions.id })
      .all()
    return rows.length
  }

  /** 撤销绑定到某席位的全部有效会话（访客被移出席位后不得复用原会话） */
  revokeAllByMember(memberId: string, at = new Date()): number {
    const rows = this.db
      .update(sessions)
      .set({ revokedAt: at })
      .where(eq(sessions.memberId, memberId))
      .returning({ id: sessions.id })
      .all()
    return rows.length
  }

  /** 本会话是否已解锁该房间（坏数据视为未解锁） */
  isRoomUnlocked(id: string, roomId: string): boolean {
    const row = this.get(id)
    return row ? parseUnlockedRooms(row.unlockedRoomsJson).includes(roomId) : false
  }

  /** 记一次房间解锁（幂等）；会话不存在返回 null */
  unlockRoom(id: string, roomId: string): SessionRow | null {
    const row = this.get(id)
    if (!row) return null
    const ids = parseUnlockedRooms(row.unlockedRoomsJson)
    if (ids.includes(roomId)) return row
    return (
      this.db
        .update(sessions)
        .set({ unlockedRoomsJson: JSON.stringify([...ids, roomId]) })
        .where(eq(sessions.id, id))
        .returning()
        .get() ?? null
    )
  }

  /** 清空所有会话对该房间的解锁（房主改密/清密后调用），返回受影响会话数 */
  clearRoomUnlocks(roomId: string): number {
    const rows = this.db
      .select()
      .from(sessions)
      .where(like(sessions.unlockedRoomsJson, `%${roomId}%`))
      .all()
    let cleared = 0
    for (const row of rows) {
      const ids = parseUnlockedRooms(row.unlockedRoomsJson)
      if (!ids.includes(roomId)) continue
      this.db
        .update(sessions)
        .set({ unlockedRoomsJson: JSON.stringify(ids.filter((x) => x !== roomId)) })
        .where(eq(sessions.id, row.id))
        .run()
      cleared++
    }
    return cleared
  }
}
