import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import type { TaskCatchUp, TaskReviewMode, TaskRunStatus, TaskRunTrigger } from '@zebby/shared'
import { rooms } from './room.js'
import { personas } from './model.js'

/** 房间定时任务：调度配置与最近一次运行结果 */
export const roomTasks = sqliteTable(
  'room_tasks',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** 自然语言执行说明原文 */
    description: text('description').notNull().default(''),
    /** 标准 5 段 cron，按 timezone 解释 */
    cronExpr: text('cron_expr').notNull(),
    timezone: text('timezone').notNull(),
    /** 执行人；分身被删除后置空，由调度器跳过并提示房主 */
    executorPersonaId: text('executor_persona_id').references(() => personas.id, {
      onDelete: 'set null',
    }),
    reviewMode: text('review_mode', { enum: ['none', 'persona', 'human'] })
      .$type<TaskReviewMode>()
      .notNull()
      .default('none'),
    reviewerPersonaId: text('reviewer_persona_id').references(() => personas.id, {
      onDelete: 'set null',
    }),
    /** 错过排期时的补跑策略 */
    catchUp: text('catch_up', { enum: ['skip', 'once'] })
      .$type<TaskCatchUp>()
      .notNull()
      .default('skip'),
    /** 产出结构要求（shared 的 taskOutputSpecSchema 序列化） */
    outputSpecJson: text('output_spec_json').notNull().default('{}'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /** 下次运行时刻；停用或未排期为 null */
    nextRunAt: integer('next_run_at', { mode: 'timestamp_ms' }),
    lastRunAt: integer('last_run_at', { mode: 'timestamp_ms' }),
    lastRunStatus: text('last_run_status', {
      enum: ['queued', 'running', 'succeeded', 'failed', 'skipped', 'needs_review'],
    }).$type<TaskRunStatus>(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    index('room_tasks_room_idx').on(t.roomId),
    index('room_tasks_next_run_idx').on(t.nextRunAt),
  ],
)

/** 定时任务运行记录：每次触发一行，任务卡与历史面板共用 */
export const roomTaskRuns = sqliteTable(
  'room_task_runs',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => roomTasks.id, { onDelete: 'cascade' }),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    status: text('status', {
      enum: ['queued', 'running', 'succeeded', 'failed', 'skipped', 'needs_review'],
    })
      .$type<TaskRunStatus>()
      .notNull(),
    trigger: text('trigger', { enum: ['schedule', 'manual', 'catchup'] })
      .$type<TaskRunTrigger>()
      .notNull(),
    /** 本次对应的排期时刻；手动运行为 null */
    scheduledFor: integer('scheduled_for', { mode: 'timestamp_ms' }),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }),
    finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
    /** 任务卡摘要，完整报告落产物目录 */
    summaryText: text('summary_text'),
    /** 完整报告的房间相对路径 */
    reportPath: text('report_path'),
    /** 时间线任务卡消息 id */
    messageId: text('message_id'),
    /** 确定性校验结果（shared 的 taskValidationSchema 序列化） */
    validationJson: text('validation_json'),
    /** 失败原因键或错误摘要 */
    error: text('error'),
    /** 降级原因键，如 reviewer-missing */
    degradedReason: text('degraded_reason'),
    /** 审阅意见：折叠在任务卡内，不改变执行人正文 */
    reviewNote: text('review_note'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    index('room_task_runs_task_started_idx').on(t.taskId, t.startedAt),
    index('room_task_runs_room_idx').on(t.roomId),
  ],
)
