import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { taskProposals } from '../schema/index.js'

export type TaskProposalRow = typeof taskProposals.$inferSelect

export type NewTaskProposal = {
  roomId: string
  messageId?: string | null
  dedupeKey?: string | null
  draftJson: string
}

/** 定时任务草案仓储：状态机只允许 pending → confirmed/cancelled */
export class TaskProposalRepository {
  constructor(private readonly db: Db) {}

  create(input: NewTaskProposal): TaskProposalRow {
    return this.db
      .insert(taskProposals)
      .values({
        id: randomUUID(),
        roomId: input.roomId,
        messageId: input.messageId ?? null,
        dedupeKey: input.dedupeKey ?? null,
        draftJson: input.draftJson,
        status: 'pending',
        createdAt: new Date(),
      })
      .returning()
      .get()
  }

  get(id: string): TaskProposalRow | null {
    return this.db.select().from(taskProposals).where(eq(taskProposals.id, id)).get() ?? null
  }

  listPendingByRoom(roomId: string): TaskProposalRow[] {
    return this.db
      .select()
      .from(taskProposals)
      .where(and(eq(taskProposals.roomId, roomId), eq(taskProposals.status, 'pending')))
      .orderBy(asc(taskProposals.createdAt))
      .all()
  }

  /** 同房间同去重键的最新一条（不论状态）：复用待确认提案，或识别该轮已处理过 */
  findLatestByKey(roomId: string, dedupeKey: string): TaskProposalRow | null {
    return (
      this.db
        .select()
        .from(taskProposals)
        .where(and(eq(taskProposals.roomId, roomId), eq(taskProposals.dedupeKey, dedupeKey)))
        .orderBy(desc(taskProposals.createdAt))
        .limit(1)
        .get() ?? null
    )
  }

  /** 已决提案重复操作返回 null */
  resolve(
    id: string,
    input: { status: 'confirmed' | 'cancelled'; resolvedBy?: string | null },
  ): TaskProposalRow | null {
    return (
      this.db
        .update(taskProposals)
        .set({
          status: input.status,
          resolvedAt: new Date(),
          resolvedBy: input.resolvedBy ?? null,
        })
        .where(and(eq(taskProposals.id, id), eq(taskProposals.status, 'pending')))
        .returning()
        .get() ?? null
    )
  }
}
