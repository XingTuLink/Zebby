import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { workspaces } from '../schema/index.js'
import type { NewWorkspace, WorkspaceRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

export class WorkspaceRepository {
  constructor(private readonly db: Db) {}

  create(input: { name: string; background?: string | null; id?: string }): WorkspaceRow {
    const row: NewWorkspace = {
      id: input.id ?? randomUUID(),
      name: input.name,
      background: input.background ?? null,
      createdAt: new Date(),
    }
    try {
      return this.db.insert(workspaces).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): WorkspaceRow | null {
    return this.db.select().from(workspaces).where(eq(workspaces.id, id)).get() ?? null
  }

  list(): WorkspaceRow[] {
    return this.db.select().from(workspaces).orderBy(asc(workspaces.createdAt)).all()
  }
}
