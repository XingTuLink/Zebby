import { expect, test } from 'bun:test'
import {
  messagePayloadSchema,
  serverEventSchema,
  taskDtoSchema,
  taskRunDtoSchema,
  taskRunPayloadSchema,
  taskValidationSchema,
} from '../index.js'

const task = {
  id: 't1',
  roomId: 'r1',
  name: '每日竞品速递',
  description: '每天 9:30 搜集竞品动态',
  cronExpr: '30 9 * * *',
  timezone: 'Asia/Shanghai',
  executorPersonaId: 'p1',
  reviewMode: 'persona' as const,
  reviewerPersonaId: 'p2',
  catchUp: 'once' as const,
  outputSpec: { requireSummary: true, requireSources: true, minItems: 3, windowDays: 2 },
  enabled: true,
  nextRunAt: 1_700_000_000_000,
  lastRunAt: null,
  lastRunStatus: 'succeeded' as const,
  createdByUserId: 'u1',
  createdAt: 1,
  updatedAt: 2,
}

const run = {
  id: 'run1',
  taskId: 't1',
  roomId: 'r1',
  status: 'needs_review' as const,
  trigger: 'schedule' as const,
  scheduledFor: 1_700_000_000_000,
  startedAt: 1_700_000_000_100,
  finishedAt: 1_700_000_010_000,
  summaryText: '三条动态',
  reportPath: 'output/tasks/t1/2026-10-30.md',
  messageId: 'm1',
  validation: { ok: false, issues: ['sources'], checkedAt: 1_700_000_005_000 },
  error: null,
  degradedReason: null,
  reviewNote: '来源可信，日期齐全',
  createdAt: 1,
}

test('任务 DTO 往返解析且拒绝多余字段', () => {
  expect(taskDtoSchema.parse(task)).toEqual(task)
  expect(taskDtoSchema.safeParse({ ...task, extra: 1 }).success).toBe(false)
  expect(taskDtoSchema.safeParse({ ...task, reviewMode: 'peer' }).success).toBe(false)
})

test('运行 DTO 覆盖可空字段与校验结果', () => {
  expect(taskRunDtoSchema.parse(run)).toEqual(run)
  const manual = { ...run, trigger: 'manual', scheduledFor: null, validation: null }
  expect(taskRunDtoSchema.parse(manual).scheduledFor).toBeNull()
  expect(
    taskValidationSchema.safeParse({ ok: true, issues: ['x'.repeat(81)] }).success,
  ).toBe(false)
})

test('task_run 载荷进入消息判别联合', () => {
  const payload = {
    type: 'task_run',
    taskId: 't1',
    runId: 'run1',
    taskName: '每日竞品速递',
    status: 'succeeded',
    trigger: 'schedule',
    summaryText: '三条动态',
    reportPath: 'output/tasks/t1/2026-10-30.md',
    reviewNote: '来源可信',
    reviewerName: '小审',
  } as const
  expect(taskRunPayloadSchema.parse(payload)).toEqual(payload)
  expect(messagePayloadSchema.safeParse(payload).success).toBe(true)
  expect(messagePayloadSchema.safeParse({ ...payload, extra: 1 }).success).toBe(false)
  expect(
    messagePayloadSchema.safeParse({ type: 'task_run', taskId: 't1', runId: 'run1' }).success,
  ).toBe(false)
})

test('任务变更事件可解析，未知事件不抛错', () => {
  expect(
    serverEventSchema.safeParse({ eventId: 1, event: 'task:changed', payload: { task } }).success,
  ).toBe(true)
  expect(
    serverEventSchema.safeParse({ eventId: 2, event: 'task-run:changed', payload: { run } })
      .success,
  ).toBe(true)
  expect(() =>
    serverEventSchema.safeParse({ eventId: 3, event: 'task.deleted', payload: {} }),
  ).not.toThrow()
})
