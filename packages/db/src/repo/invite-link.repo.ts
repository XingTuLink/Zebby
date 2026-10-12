import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { Db } from '../client.js'
import { inviteLinks } from '../schema/index.js'
import type { InviteLinkRow, NewInviteLink } from './types.js'
import { rethrowConstraintError } from './errors.js'

export class InviteLinkRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewInviteLink, 'id' | 'createdAt'> & { id?: string; createdAt?: Date }): InviteLinkRow {
    try {
      return this.db
        .insert(inviteLinks)
        .values({
          ...input,
          id: input.id ?? randomUUID(),
          createdAt: input.createdAt ?? new Date(),
        })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): InviteLinkRow | null {
    return this.db.select().from(inviteLinks).where(eq(inviteLinks.id, id)).get() ?? null
  }

  findByTokenHash(tokenHash: string): InviteLinkRow | null {
    return this.db.select().from(inviteLinks).where(eq(inviteLinks.tokenHash, tokenHash)).get() ?? null
  }

  listByRoom(roomId: string): InviteLinkRow[] {
    return this.db
      .select()
      .from(inviteLinks)
      .where(eq(inviteLinks.roomId, roomId))
      .orderBy(asc(inviteLinks.createdAt))
      .all()
  }

  /** 一次性链接被消费：记录使用席位 */
  markUsed(id: string, usedBy: string): InviteLinkRow | null {
    return (
      this.db.update(inviteLinks).set({ usedBy }).where(eq(inviteLinks.id, id)).returning().get() ??
      null
    )
  }

  /**
   * 原子消费一次性链接：仅当尚未被使用时写入 usedBy；
   * 已被用（并发抢先）返回 null，调用方据以拒绝重复进场。
   */
  consumeOneTime(id: string, usedBy: string): InviteLinkRow | null {
    return (
      this.db
        .update(inviteLinks)
        .set({ usedBy })
        .where(and(eq(inviteLinks.id, id), isNull(inviteLinks.usedBy)))
        .returning()
        .get() ?? null
    )
  }

  revoke(id: string, at = new Date()): InviteLinkRow | null {
    return (
      this.db.update(inviteLinks).set({ revokedAt: at }).where(eq(inviteLinks.id, id)).returning().get() ??
      null
    )
  }
}
