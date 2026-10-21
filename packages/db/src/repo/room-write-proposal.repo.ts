import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { roomWriteProposals } from '../schema/index.js'

export type RoomWriteProposalRow = typeof roomWriteProposals.$inferSelect

export type NewRoomWriteProposal = {
  roomId: string
  messageId: string
  personaId: string
  dirName: string
  fileName: string
  title: string
  content: string
}

/** AI 写作提案仓储：同一消息只保留一条待确认提案，确认后落 docId */
export class RoomWriteProposalRepository {
  constructor(private readonly db: Db) {}

  create(input: NewRoomWriteProposal): RoomWriteProposalRow {
    return this.db
      .insert(roomWriteProposals)
      .values({
        id: randomUUID(),
        roomId: input.roomId,
        messageId: input.messageId,
        personaId: input.personaId,
        dirName: input.dirName,
        fileName: input.fileName,
        title: input.title,
        content: input.content,
        status: 'pending',
        createdAt: new Date(),
      })
      .returning()
      .get()
  }

  get(id: string): RoomWriteProposalRow | null {
    return this.db
      .select()
      .from(roomWriteProposals)
      .where(eq(roomWriteProposals.id, id))
      .get() ?? null
  }

  findPendingByMessage(roomId: string, messageId: string): RoomWriteProposalRow | null {
    return (
      this.db
        .select()
        .from(roomWriteProposals)
        .where(
          and(
            eq(roomWriteProposals.roomId, roomId),
            eq(roomWriteProposals.messageId, messageId),
            eq(roomWriteProposals.status, 'pending'),
          ),
        )
        .orderBy(asc(roomWriteProposals.createdAt))
        .get() ?? null
    )
  }

  listPendingByRoom(roomId: string): RoomWriteProposalRow[] {
    return this.db
      .select()
      .from(roomWriteProposals)
      .where(
        and(eq(roomWriteProposals.roomId, roomId), eq(roomWriteProposals.status, 'pending')),
      )
      .orderBy(asc(roomWriteProposals.createdAt))
      .all()
  }

  /** 状态机只允许 pending → confirmed/cancelled；已决提案重复操作返回 null */
  resolve(
    id: string,
    input: { status: 'confirmed' | 'cancelled'; docId?: string | null; resolvedBy: string },
  ): RoomWriteProposalRow | null {
    return (
      this.db
        .update(roomWriteProposals)
        .set({
          status: input.status,
          docId: input.docId ?? null,
          resolvedAt: new Date(),
          resolvedBy: input.resolvedBy,
        })
        .where(and(eq(roomWriteProposals.id, id), eq(roomWriteProposals.status, 'pending')))
        .returning()
        .get() ?? null
    )
  }
}
