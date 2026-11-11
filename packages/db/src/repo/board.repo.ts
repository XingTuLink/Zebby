import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { boardItems, eventLogs } from '../schema/index.js'
import type { BoardItemPatch, BoardItemRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 看板活跃状态：未处理的事项（界面统一展示为“待办”） */
export const ACTIVE_BOARD_STATUSES = ['pending', 'in_progress', 'suspended'] as const
export type ActiveBoardStatus = (typeof ACTIVE_BOARD_STATUSES)[number]

export class BoardItemRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<import('./types.js').NewBoardItem, 'id' | 'raisedAt'> & { id?: string }): BoardItemRow {
    try {
      return this.db
        .insert(boardItems)
        .values({
          id: input.id ?? randomUUID(),
          raisedAt: new Date(),
          ...input,
        })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): BoardItemRow | null {
    return this.db.select().from(boardItems).where(eq(boardItems.id, id)).get() ?? null
  }

  /** 房间看板；默认只列未决定事项，按提出时间正序 */
  listByRoom(
    roomId: string,
    opts: { includeDecided?: boolean } = {},
  ): BoardItemRow[] {
    const conditions = [eq(boardItems.roomId, roomId)]
    if (!opts.includeDecided) {
      conditions.push(inArray(boardItems.status, [...ACTIVE_BOARD_STATUSES]))
    }
    return this.db
      .select()
      .from(boardItems)
      .where(and(...conditions))
      .orderBy(asc(boardItems.raisedAt))
      .all()
  }

  /**
   * 已处理事项的处理人展示名：从房间审计流回读，避免给 board_items 加列。
   * 同一事项多次处理时以最后一条事件为准。
   */
  listDecidedActors(roomId: string): Map<string, string> {
    const rows = this.db
      .select({ payloadJson: eventLogs.payloadJson })
      .from(eventLogs)
      .where(and(eq(eventLogs.roomId, roomId), eq(eventLogs.kind, 'board_decided')))
      .orderBy(asc(sql`rowid`))
      .all()
    const actors = new Map<string, string>()
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payloadJson) as {
          itemId?: unknown
          actorName?: unknown
        }
        if (
          typeof payload.itemId === 'string' &&
          typeof payload.actorName === 'string' &&
          payload.actorName.length > 0
        ) {
          actors.set(payload.itemId, payload.actorName)
        }
      } catch {
        // 审计载荷异常不应影响看板读取
      }
    }
    return actors
  }

  patch(id: string, patch: BoardItemPatch): BoardItemRow | null {
    try {
      return this.db
        .update(boardItems)
        .set(patch)
        .where(eq(boardItems.id, id))
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 标记已决定并写决定时间 */
  decide(id: string, note?: string): BoardItemRow | null {
    return this.patch(id, { status: 'decided', decidedAt: new Date(), ...(note ? { note } : {}) })
  }

  /** 指派（具体账号或席位职能）；kind/ref 必须同时给出或同时置空 */
  assign(
    id: string,
    assignee: { kind: 'account' | 'seat_role'; ref: string } | null,
  ): BoardItemRow | null {
    if (assignee) return this.patch(id, { assigneeKind: assignee.kind, assigneeRef: assignee.ref })
    return this.patch(id, { assigneeKind: null, assigneeRef: null })
  }

  /** 某席位（按账号 id）名下全部未决定事项：入会查板/退会挂账用 */
  listActiveByAssigneeAccount(roomId: string, accountRef: string): BoardItemRow[] {
    return this.db
      .select()
      .from(boardItems)
      .where(
        and(
          eq(boardItems.roomId, roomId),
          eq(boardItems.assigneeKind, 'account'),
          eq(boardItems.assigneeRef, accountRef),
          inArray(boardItems.status, ['pending', 'in_progress']),
        ),
      )
      .all()
  }

  /** 退会自动挂起：其名下 pending/in_progress 事项批量置 suspended，追加备注 */
  suspendOwnedByLeave(roomId: string, accountRef: string, noteSuffix: string): BoardItemRow[] {
    const owned = this.listActiveByAssigneeAccount(roomId, accountRef)
    const updated: BoardItemRow[] = []
    for (const item of owned) {
      const row = this.patch(item.id, {
        status: 'suspended',
        note: item.note ? `${item.note}\n${noteSuffix}` : noteSuffix,
      })
      if (row) updated.push(row)
    }
    return updated
  }
}
