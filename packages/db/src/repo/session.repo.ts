import { eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { sessions } from '../schema/index.js'
import type { NewSession, SessionRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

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
}
