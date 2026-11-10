import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import type { PlanStatus, PlanStepStatus } from '@zebby/shared'
import { rooms } from './room.js'
import { roomTasks, roomTaskRuns } from './task.js'

/** 计划版本：一次任务运行可以有多版，重规划产生新版本并弃用旧版本 */
export const roomPlans = sqliteTable(
  'room_plans',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    /** 任务来源；任务删除时级联清理 */
    taskId: text('task_id').references(() => roomTasks.id, { onDelete: 'cascade' }),
    /** 所属运行；运行删除时级联清理 */
    taskRunId: text('task_run_id').references(() => roomTaskRuns.id, { onDelete: 'cascade' }),
    /** 规划目标：任务名 + 执行说明快照 */
    goal: text('goal').notNull(),
    status: text('status', {
      enum: ['running', 'succeeded', 'failed', 'abandoned'],
    })
      .$type<PlanStatus>()
      .notNull()
      .default('running'),
    /** 版本号：首次为 0，每次重规划 +1 */
    revision: integer('revision').notNull().default(0),
    /** 失败或被取代的原因键 */
    reason: text('reason'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('room_plans_room_idx').on(t.roomId),
    index('room_plans_task_run_idx').on(t.taskRunId),
    index('room_plans_task_idx').on(t.taskId),
  ],
)

/** 计划步骤：按 ordinal 串行执行，后一步用前序产出 */
export const planSteps = sqliteTable(
  'plan_steps',
  {
    id: text('id').primaryKey(),
    planId: text('plan_id')
      .notNull()
      .references(() => roomPlans.id, { onDelete: 'cascade' }),
    /** 执行顺序，从 1 开始 */
    ordinal: integer('ordinal').notNull(),
    title: text('title').notNull(),
    instruction: text('instruction').notNull(),
    status: text('status', {
      enum: ['pending', 'running', 'succeeded', 'failed', 'skipped'],
    })
      .$type<PlanStepStatus>()
      .notNull()
      .default('pending'),
    /** 本步产出的一句话摘要，供后续步骤与任务卡使用 */
    outputSummary: text('output_summary'),
    /** 失败原因键 */
    error: text('error'),
    /** 分派给的席位分身；为空表示由触发人本人执行 */
    assigneePersonaId: text('assignee_persona_id'),
    /** 执行人显示名：规划里写了但不可用时保留原名字，便于卡片标注回退 */
    assigneeName: text('assignee_name'),
    /** 规划指定的人不在席或模型不可用，执行时已回退给触发人 */
    assigneeFallback: integer('assignee_fallback', { mode: 'boolean' }).notNull().default(false),
    /** 依赖的前序步骤序号 JSON 数组；为空表示默认依赖上一步 */
    dependsOn: text('depends_on'),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }),
    finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('plan_steps_plan_ordinal_idx').on(t.planId, t.ordinal)],
)
