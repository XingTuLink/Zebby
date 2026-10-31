import { describe, expect, test } from 'bun:test'
import type { TaskCreateDraft } from '@zebby/shared'
import { TaskProposalStore } from '../src/domain/task-proposal.js'

function draft(overrides: Partial<TaskCreateDraft> = {}): TaskCreateDraft {
  return {
    kind: 'zebby-task-draft',
    op: 'create',
    roomId: 'room-1',
    name: '每日问候',
    description: '每天九点向我问好',
    cronExpr: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    executorPersonaId: 'persona-1',
    executorName: '小斑',
    reviewMode: 'none',
    reviewerPersonaId: null,
    reviewerName: null,
    catchUp: 'skip',
    outputSpec: {},
    nextRunAt: 0,
    ...overrides,
  }
}

describe('任务草案去重', () => {
  test('同一轮人工发言里多个分身提议：只登记一条，返回同一提案', () => {
    const store = new TaskProposalStore()
    const first = store.add(draft(), 'msg-a', 'turn-1')
    const second = store.add(draft({ executorPersonaId: 'persona-2' }), 'msg-b', 'turn-1')
    expect(first).not.toBeNull()
    expect(second?.id).toBe(first!.id)
    expect(store.list('room-1')).toHaveLength(1)
  })

  test('该轮提案已确认或取消后，同轮后续分身不再弹窗', () => {
    const store = new TaskProposalStore()
    const first = store.add(draft(), 'msg-a', 'turn-1')
    store.remove(first!.id)
    expect(store.add(draft(), 'msg-b', 'turn-1')).toBeNull()
    expect(store.list('room-1')).toHaveLength(0)
  })

  test('不同轮次各自独立，不受上一轮已处理影响', () => {
    const store = new TaskProposalStore()
    const first = store.add(draft(), 'msg-a', 'turn-1')
    store.remove(first!.id)
    const next = store.add(draft(), 'msg-b', 'turn-2')
    expect(next).not.toBeNull()
    expect(store.list('room-1')).toHaveLength(1)
  })

  test('没有轮次信息时按消息去重：同一消息多次调用复用一条', () => {
    const store = new TaskProposalStore()
    const first = store.add(draft(), 'msg-a')
    const second = store.add(draft(), 'msg-a')
    expect(second?.id).toBe(first!.id)
    expect(store.list('room-1')).toHaveLength(1)
  })
})
