import { afterEach, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import type { TaskCreateDraft } from '@zebby/shared'
import { TaskProposalStore } from '../src/domain/task-proposal.js'

const ROOM_ID = 'room-1'

let opened: OpenedDatabase | null = null
let dbPath = ''
let repos: Repositories

function draft(overrides: Partial<TaskCreateDraft> = {}): TaskCreateDraft {
  return {
    kind: 'zebby-task-draft',
    op: 'create',
    roomId: ROOM_ID,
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

function setup(): TaskProposalStore {
  dbPath = join(tmpdir(), `zebby-task-proposal-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  repos = createRepositories(opened.db)
  const workspace = repos.workspaces.create({ name: '默认工作区' })
  repos.rooms.create({
    id: ROOM_ID,
    workspaceId: workspace.id,
    title: '任务提案',
    mode: 'free',
    createdBy: 'test',
  })
  return new TaskProposalStore(repos)
}

afterEach(() => {
  opened?.close()
  opened = null
  if (!dbPath) return
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
})

describe('任务草案去重', () => {
  test('同一轮人工发言里多个分身提议：只登记一条，返回同一提案', () => {
    const store = setup()
    const first = store.add(draft(), 'msg-a', 'turn-1')
    const second = store.add(draft({ executorPersonaId: 'persona-2' }), 'msg-b', 'turn-1')
    expect(first).not.toBeNull()
    expect(second?.id).toBe(first!.id)
    expect(store.list(ROOM_ID)).toHaveLength(1)
  })

  test('该轮提案已取消后，同轮后续分身不再弹窗', () => {
    const store = setup()
    const first = store.add(draft(), 'msg-a', 'turn-1')
    store.resolve(first!.id, 'cancelled')
    expect(store.add(draft(), 'msg-b', 'turn-1')).toBeNull()
    expect(store.list(ROOM_ID)).toHaveLength(0)
  })

  test('该轮提案已确认后，同轮后续分身同样不再弹窗', () => {
    const store = setup()
    const first = store.add(draft(), 'msg-a', 'turn-1')
    store.resolve(first!.id, 'confirmed', 'admin-1')
    expect(store.get(first!.id)).toBeNull()
    expect(store.add(draft(), 'msg-b', 'turn-1')).toBeNull()
  })

  test('不同轮次各自独立，不受上一轮已处理影响', () => {
    const store = setup()
    const first = store.add(draft(), 'msg-a', 'turn-1')
    store.resolve(first!.id, 'cancelled')
    const next = store.add(draft(), 'msg-b', 'turn-2')
    expect(next).not.toBeNull()
    expect(store.list(ROOM_ID)).toHaveLength(1)
  })

  test('没有轮次信息时按消息去重：同一消息多次调用复用一条', () => {
    const store = setup()
    const first = store.add(draft(), 'msg-a')
    const second = store.add(draft(), 'msg-a')
    expect(second?.id).toBe(first!.id)
    expect(store.list(ROOM_ID)).toHaveLength(1)
  })

  test('重启后待确认提案仍在：重新打开库仍能列出与读取', () => {
    const first = setup()
    const proposal = first.add(draft(), 'msg-a', 'turn-1')
    expect(proposal).not.toBeNull()

    opened!.close()
    opened = openDatabase({ path: dbPath })
    repos = createRepositories(opened.db)

    const restarted = new TaskProposalStore(repos)
    const pending = restarted.list(ROOM_ID)
    expect(pending).toHaveLength(1)
    expect(pending[0]!.id).toBe(proposal!.id)
    expect(restarted.get(proposal!.id)?.draft).toEqual(draft())
  })
})
