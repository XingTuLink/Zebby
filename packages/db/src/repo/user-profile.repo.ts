import { asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { userProfiles } from '../schema/index.js'
import type { UserProfilePatch, UserProfileRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

export class UserProfileRepository {
  constructor(private readonly db: Db) {}

  get(id: string): UserProfileRow | null {
    return this.db.select().from(userProfiles).where(eq(userProfiles.id, id)).get() ?? null
  }

  list(): UserProfileRow[] {
    return this.db.select().from(userProfiles).orderBy(asc(userProfiles.createdAt)).all()
  }

  /** 不存在则插入，存在则只更新 patch 中给出的字段；createdAt 保持首次创建时间 */
  upsert(id: string, patch: UserProfilePatch = {}): UserProfileRow {
    const existing = this.get(id)
    try {
      if (!existing) {
        return this.db
          .insert(userProfiles)
          .values({
            id,
            createdAt: new Date(),
            displayName: patch.displayName ?? '',
            avatarKind: patch.avatarKind ?? 'default',
            avatarRef: patch.avatarRef ?? null,
            bio: patch.bio ?? '',
            contact: patch.contact ?? '',
            contactVisibility: patch.contactVisibility ?? 'workspace',
          })
          .returning()
          .get()
      }
      if (Object.keys(patch).length === 0) return existing
      return this.db
        .update(userProfiles)
        .set(patch)
        .where(eq(userProfiles.id, id))
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }
}
