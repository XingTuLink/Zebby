import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { roomTaskRuns, roomTasks } from '../schema/index.js'
import type {
  NewRoomTask,
  NewRoomTaskRun,
  RoomTaskPatch,
  RoomTaskRow,
  RoomTaskRunPatch,
  RoomTaskRunRow,
} from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 定时任务配置仓储：调度器按 nextRunAt 取到期任务，并用条件更新抢占排期 */
export class RoomTaskRepository {
  constructor(private readonly db: Db) {}

  create(
    input: Omit<NewRoomTask, 'id' | 'createdAt' | 'updatedAt'> & {
      id?: string
      createdAt?: Date
      updatedAt?: Date
    },
  ): RoomTaskRow {
    const now = input.createdAt ?? new Date()
    try {
      return this.db
        .insert(roomTasks)
        .values({
          ...input,
          id: input.id ?? randomUUID(),
          createdAt: now,
          updatedAt: input.updatedAt ?? now,
        })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): RoomTaskRow | null {
    return this.db.select().from(roomTasks).where(eq(roomTasks.id, id)).get() ?? null
  }

  listByRoom(roomId: string, includeDisabled = true): RoomTaskRow[] {
    return this.db
      .select()
      .from(roomTasks)
      .where(
        includeDisabled
          ? eq(roomTasks.roomId, roomId)
          : and(eq(roomTasks.roomId, roomId), eq(roomTasks.enabled, true)),
      )
      .orderBy(asc(roomTasks.createdAt))
      .all()
  }

  /** 到期任务：启用、已排期且 nextRunAt <= now（走 next_run_at 索引） */
  listDue(now: Date, limit = 50): RoomTaskRow[] {
    return this.db
      .select()
      .from(roomTasks)
      .where(
        and(
          eq(roomTasks.enabled, true),
          sql`${roomTasks.nextRunAt} is not null`,
          lte(roomTasks.nextRunAt, now),
        ),
      )
      .orderBy(asc(roomTasks.nextRunAt))
      .limit(limit)
      .all()
  }

  /**
   * 抢占一次排期：仅当库内 nextRunAt 仍等于读取时的值时推进，返回是否抢到。
   * 多实例/重复 tick 下只有第一个调用者能拿到 true，其余直接放弃本次。
   */
  claimNextRun(id: string, expected: Date, next: Date): boolean {
    const row = this.db
      .update(roomTasks)
      .set({ nextRunAt: next, updatedAt: new Date() })
      .where(and(eq(roomTasks.id, id), eq(roomTasks.nextRunAt, expected)))
      .returning({ id: roomTasks.id })
      .get()
    return row !== undefined
  }

  patch(id: string, patch: RoomTaskPatch): RoomTaskRow | null {
    try {
      return this.db
        .update(roomTasks)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(roomTasks.id, id))
        .returning()
        .get() ?? null
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 记录最近一次运行结果（由运行链路在收口时调用） */
  recordLastRun(id: string, status: RoomTaskRow['lastRunStatus'], at: Date): void {
    this.db
      .update(roomTasks)
      .set({ lastRunAt: at, lastRunStatus: status, updatedAt: new Date() })
      .where(eq(roomTasks.id, id))
      .run()
  }

  /** 单任务自 since 起实际执行次数：每日上限与频率护栏用；skipped 不计入 */
  countRunsSince(taskId: string, since: Date): number {
    const executed: RoomTaskRunRow['status'][] = [
      'queued',
      'running',
      'succeeded',
      'failed',
      'needs_review',
    ]
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(roomTaskRuns)
      .where(
        and(
          eq(roomTaskRuns.taskId, taskId),
          inArray(roomTaskRuns.status, executed),
          sql`${roomTaskRuns.createdAt} >= ${since.getTime()}`,
        ),
      )
      .get()
    return row?.count ?? 0
  }
}

/** 运行记录仓储：任务卡与历史面板共用 */
export class RoomTaskRunRepository {
  constructor(private readonly db: Db) {}

  create(
    input: Omit<NewRoomTaskRun, 'id' | 'createdAt'> & { id?: string; createdAt?: Date },
  ): RoomTaskRunRow {
    return this.db
      .insert(roomTaskRuns)
      .values({ ...input, id: input.id ?? randomUUID(), createdAt: input.createdAt ?? new Date() })
      .returning()
      .get()
  }

  get(id: string): RoomTaskRunRow | null {
    return this.db.select().from(roomTaskRuns).where(eq(roomTaskRuns.id, id)).get() ?? null
  }

  patch(id: string, patch: RoomTaskRunPatch): RoomTaskRunRow | null {
    return this.db
      .update(roomTaskRuns)
      .set(patch)
      .where(eq(roomTaskRuns.id, id))
      .returning()
      .get() ?? null
  }

  listByTask(taskId: string, limit = 20): RoomTaskRunRow[] {
    return this.db
      .select()
      .from(roomTaskRuns)
      .where(eq(roomTaskRuns.taskId, taskId))
      .orderBy(desc(roomTaskRuns.createdAt))
      .limit(limit)
      .all()
  }

  listByRoom(roomId: string, limit = 50): RoomTaskRunRow[] {
    return this.db
      .select()
      .from(roomTaskRuns)
      .where(eq(roomTaskRuns.roomId, roomId))
      .orderBy(desc(roomTaskRuns.createdAt))
      .limit(limit)
      .all()
  }

  /**
   * 运行历史分页：按插入序倒序取 beforeId 之前（更旧）的一页。
   * rowid 是 SQLite 单调插入序，同毫秒记录也能稳定翻页。
   */
  listByTaskPage(taskId: string, beforeId: string | null, limit: number): RoomTaskRunRow[] {
    const cursor = beforeId
      ? this.db
          .select({ rowid: sql<number>`rowid` })
          .from(roomTaskRuns)
          .where(eq(roomTaskRuns.id, beforeId))
          .get()
      : null
    if (beforeId && !cursor) return []
    return this.db
      .select()
      .from(roomTaskRuns)
      .where(
        and(
          eq(roomTaskRuns.taskId, taskId),
          cursor ? sql`rowid < ${cursor.rowid}` : undefined,
        ),
      )
      .orderBy(desc(roomTaskRuns.createdAt))
      .limit(limit)
      .all()
  }

  latestByTask(taskId: string): RoomTaskRunRow | null {
    return (
      this.db
        .select()
        .from(roomTaskRuns)
        .where(eq(roomTaskRuns.taskId, taskId))
        .orderBy(desc(roomTaskRuns.createdAt))
        .limit(1)
        .get() ?? null
    )
  }
}
