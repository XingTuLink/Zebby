import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import type { Db } from '../client.js'
import { planSteps, roomPlans } from '../schema/index.js'
import type {
  NewPlanStep,
  NewRoomPlan,
  PlanStepPatch,
  PlanStepRow,
  RoomPlanPatch,
  RoomPlanRow,
} from './types.js'

/** 计划仓储：一次任务运行可有多版计划，按修订号取当前生效的一版 */
export class PlanRepository {
  constructor(private readonly db: Db) {}

  create(
    input: Omit<NewRoomPlan, 'id' | 'createdAt' | 'updatedAt'> & {
      id?: string
      createdAt?: Date
      updatedAt?: Date
    },
  ): RoomPlanRow {
    const now = input.createdAt ?? new Date()
    return this.db
      .insert(roomPlans)
      .values({
        ...input,
        id: input.id ?? randomUUID(),
        createdAt: now,
        updatedAt: input.updatedAt ?? now,
      })
      .returning()
      .get()
  }

  get(id: string): RoomPlanRow | null {
    return this.db.select().from(roomPlans).where(eq(roomPlans.id, id)).get() ?? null
  }

  patch(id: string, patch: RoomPlanPatch): RoomPlanRow | null {
    return (
      this.db
        .update(roomPlans)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(roomPlans.id, id))
        .returning()
        .get() ?? null
    )
  }

  /** 一次运行的最新一版计划（重规划后即新版本） */
  latestByTaskRun(taskRunId: string): RoomPlanRow | null {
    return (
      this.db
        .select()
        .from(roomPlans)
        .where(eq(roomPlans.taskRunId, taskRunId))
        .orderBy(desc(roomPlans.createdAt))
        .limit(1)
        .get() ?? null
    )
  }

  latestByTask(taskId: string): RoomPlanRow | null {
    return (
      this.db
        .select()
        .from(roomPlans)
        .where(eq(roomPlans.taskId, taskId))
        .orderBy(desc(roomPlans.createdAt))
        .limit(1)
        .get() ?? null
    )
  }

  /** 群聊计划的最新一版：不属于任何定时任务或任务运行 */
  latestChatByRoom(roomId: string): RoomPlanRow | null {
    return (
      this.db
        .select()
        .from(roomPlans)
        .where(
          and(
            eq(roomPlans.roomId, roomId),
            isNull(roomPlans.taskId),
            isNull(roomPlans.taskRunId),
          ),
        )
        .orderBy(desc(roomPlans.createdAt))
        .limit(1)
        .get() ?? null
    )
  }

  createStep(
    input: Omit<NewPlanStep, 'id' | 'createdAt'> & { id?: string; createdAt?: Date },
  ): PlanStepRow {
    return this.db
      .insert(planSteps)
      .values({ ...input, id: input.id ?? randomUUID(), createdAt: input.createdAt ?? new Date() })
      .returning()
      .get()
  }

  listSteps(planId: string): PlanStepRow[] {
    return this.db
      .select()
      .from(planSteps)
      .where(eq(planSteps.planId, planId))
      .orderBy(asc(planSteps.ordinal))
      .all()
  }

  patchStep(id: string, patch: PlanStepPatch): PlanStepRow | null {
    return (
      this.db
        .update(planSteps)
        .set(patch)
        .where(eq(planSteps.id, id))
        .returning()
        .get() ?? null
    )
  }
}
