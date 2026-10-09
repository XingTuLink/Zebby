import { randomUUID } from 'node:crypto'
import { asc, desc, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { decisions, decisionObjections } from '../schema/index.js'
import type { DecisionObjectionRow, DecisionRow, NewDecision, NewDecisionObjection } from './types.js'

export class DecisionRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewDecision, 'id' | 'createdAt'> & { id?: string; createdAt?: Date }): DecisionRow {
    return this.db
      .insert(decisions)
      .values({ ...input, id: input.id ?? randomUUID(), createdAt: input.createdAt ?? new Date() })
      .returning()
      .get()
  }

  get(id: string): DecisionRow | null {
    return this.db.select().from(decisions).where(eq(decisions.id, id)).get() ?? null
  }

  /** 房间决议，按创建顺序倒序（rowid 兜底同毫秒并列，最新在前） */
  listByRoom(roomId: string): DecisionRow[] {
    return this.db
      .select()
      .from(decisions)
      .where(eq(decisions.roomId, roomId))
      .orderBy(desc(decisions.createdAt), sql`rowid DESC`)
      .all()
  }

  patch(id: string, patch: Partial<DecisionRow>): DecisionRow | null {
    return this.db.update(decisions).set(patch).where(eq(decisions.id, id)).returning().get() ?? null
  }

  addObjection(
    input: Omit<NewDecisionObjection, 'id' | 'createdAt'> & { id?: string; createdAt?: Date },
  ): DecisionObjectionRow {
    return this.db
      .insert(decisionObjections)
      .values({ ...input, id: input.id ?? randomUUID(), createdAt: input.createdAt ?? new Date() })
      .returning()
      .get()
  }

  listObjections(decisionId: string): DecisionObjectionRow[] {
    return this.db
      .select()
      .from(decisionObjections)
      .where(eq(decisionObjections.decisionId, decisionId))
      .orderBy(asc(decisionObjections.createdAt))
      .all()
  }

  countObjections(decisionId: string): number {
    return this.listObjections(decisionId).length
  }
}
