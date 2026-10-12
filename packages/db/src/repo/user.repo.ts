import { asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { users } from '../schema/index.js'
import type { NewUser, UserPatch, UserRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

export class UserRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewUser, 'createdAt'> & { createdAt?: Date }): UserRow {
    try {
      return this.db
        .insert(users)
        .values({ ...input, createdAt: input.createdAt ?? new Date() })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): UserRow | null {
    return this.db.select().from(users).where(eq(users.id, id)).get() ?? null
  }

  findByUsername(username: string): UserRow | null {
    return this.db.select().from(users).where(eq(users.username, username)).get() ?? null
  }

  list(): UserRow[] {
    return this.db.select().from(users).orderBy(asc(users.createdAt)).all()
  }

  count(): number {
    return this.list().length
  }

  patch(id: string, patch: UserPatch): UserRow | null {
    try {
      return this.db.update(users).set(patch).where(eq(users.id, id)).returning().get() ?? null
    } catch (err) {
      rethrowConstraintError(err)
    }
  }
}
