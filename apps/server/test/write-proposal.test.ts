﻿import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { MeetingActionService, type SpeakerSeat } from '../src/speech/meeting-actions.js'
import type { RoomHub } from '../src/ws/room-channel.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): Repositories {
  dbPath = join(tmpdir(), `zebby-write-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  return createRepositories(opened.db)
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

function fakeHub(): { hub: RoomHub; events: Array<{ type: string; payload: unknown }> } {
  const events: Array<{ type: string; payload: unknown }> = []
  const hub = {
    sinkFor: () => ({
      emit: (type: string, payload: unknown) => {
        events.push({ type, payload })
      },
    }),
  } as unknown as RoomHub
  return { hub, events }
}

function seedUser(repos: Repositories, id: string): void {
  repos.userProfiles.upsert(id, { displayName: id })
  repos.users.create({
    id,
    username: id,
    passwordHash: null,
    orgRole: 'member',
    status: 'active',
    departmentId: null,
    createdAt: new Date(),
  })
}

function seedRoom(repos: Repositories, id: string, mode: 'free' | 'meeting' = 'meeting'): void {
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  seedUser(repos, 'host')
  repos.rooms.create({
    id,
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: `房间-${id}`,
    mode,
    departmentId: null,
    createdBy: 'host',
  })
}

function seedSeat(
  repos: Repositories,
  roomId: string,
  personaId: string,
  seatRole: 'draftsperson' | 'clerk' | 'facilitator',
): void {
  if (!repos.modelConfigs.get('cfg-1')) {
    repos.modelConfigs.create({
      id: 'cfg-1',
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '测试配置',
      protocol: 'openai_compatible',
      baseUrl: 'http://localhost:11434/v1',
      modelName: 'test-model',
    })
  }
  if (!repos.personas.get(personaId)) {
    repos.personas.create({
      id: personaId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelConfigId: 'cfg-1',
      name: personaId,
    })
  }
  repos.roomMembers.create({
    roomId,
    memberKind: 'persona',
    personaId,
    userId: null,
    displayName: personaId,
    seatRole,
    isTempVisitor: false,
    online: true,
    costOwnerKind: 'config',
    costOwnerRef: personaId,
  })
}

const block = (body: string): string => ['正文内容', '', '```zebby-write', body, '```'].join('\n')

describe('分身自判写作提案', () => {
  test('起草人席位可提议，块被剥离且提案入库', async () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    seedSeat(repos, roomId, 'drafter', 'draftsperson')
    seedSeat(repos, roomId, 'clerk', 'clerk')
    const { hub, events } = fakeHub()
    const service = new MeetingActionService(repos, hub)
    const seat: SpeakerSeat = { personaId: 'drafter', seatRole: 'draftsperson' }

    const text = await service.apply(
      repos.rooms.get(roomId)!,
      'msg-1',
      seat,
      block('{"dir":"纪要","file":"讨论.md","title":"讨论纪要"}'),
    )
    expect(text).toBe('正文内容')
    const pending = repos.roomWriteProposals.listPendingByRoom(roomId)
    expect(pending).toHaveLength(1)
    const proposal = pending[0]!
    expect(proposal.dirName).toBe('纪要')
    expect(proposal.fileName).toBe('讨论.md')
    expect(proposal.title).toBe('讨论纪要')
    expect(proposal.content).toBe('正文内容')
    expect(proposal.personaId).toBe('drafter')
    expect(events.some((e) => e.type === 'write.proposed')).toBe(true)
  })

  test('书记在起草人在席时不能提议，块仍被剥离', async () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    seedSeat(repos, roomId, 'drafter', 'draftsperson')
    seedSeat(repos, roomId, 'clerk', 'clerk')
    const { hub } = fakeHub()
    const service = new MeetingActionService(repos, hub)
    const seat: SpeakerSeat = { personaId: 'clerk', seatRole: 'clerk' }

    const text = await service.apply(
      repos.rooms.get(roomId)!,
      'msg-1',
      seat,
      block('{"dir":"纪要","file":"讨论.md"}'),
    )
    expect(text).toBe('正文内容')
    expect(repos.roomWriteProposals.listPendingByRoom(roomId)).toHaveLength(0)
  })

  test('非法路径不产生提案', async () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    seedSeat(repos, roomId, 'drafter', 'draftsperson')
    const { hub } = fakeHub()
    const service = new MeetingActionService(repos, hub)

    await service.apply(
      repos.rooms.get(roomId)!,
      'msg-1',
      { personaId: 'drafter', seatRole: 'draftsperson' },
      block('{"dir":"..","file":"x.md"}'),
    )
    expect(repos.roomWriteProposals.listPendingByRoom(roomId)).toHaveLength(0)
  })

  test('同一消息重复提议只保留一条', async () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    seedSeat(repos, roomId, 'drafter', 'draftsperson')
    const { hub } = fakeHub()
    const service = new MeetingActionService(repos, hub)
    const seat: SpeakerSeat = { personaId: 'drafter', seatRole: 'draftsperson' }
    const raw = block('{"dir":"纪要","file":"讨论.md"}')
    await service.apply(repos.rooms.get(roomId)!, 'msg-1', seat, raw)
    await service.apply(repos.rooms.get(roomId)!, 'msg-1', seat, raw)
    expect(repos.roomWriteProposals.listPendingByRoom(roomId)).toHaveLength(1)
  })

  test('自由房间无席位的分身也能提议写作', async () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId, 'free')
    const { hub } = fakeHub()
    const service = new MeetingActionService(repos, hub)
    const text = await service.apply(
      repos.rooms.get(roomId)!,
      'msg-1',
      { personaId: 'p1', seatRole: null },
      block('{"dir":"纪要","file":"讨论.md"}'),
    )
    expect(text).toBe('正文内容')
    expect(repos.roomWriteProposals.listPendingByRoom(roomId)).toHaveLength(1)
  })

  test('HTML 提案会提取围栏内的正文，不把开场白写进文件', async () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId, 'free')
    const { hub } = fakeHub()
    const service = new MeetingActionService(repos, hub)
    const raw = [
      '下面给你一份精简版：',
      '',
      '```html',
      '<!doctype html><html><body><h1>报告</h1></body></html>',
      '```',
      '',
      '```zebby-write',
      '{"dir":"报告","file":"季度回顾.html"}',
      '```',
    ].join('\n')
    await service.apply(repos.rooms.get(roomId)!, 'msg-1', { personaId: 'p1', seatRole: null }, raw)
    const proposal = repos.roomWriteProposals.listPendingByRoom(roomId)[0]!
    expect(proposal.content.startsWith('<!doctype html>')).toBe(true)
    expect(proposal.content).not.toContain('```')
    expect(proposal.title).toBe('季度回顾')
  })

  test('会议房间没有写作席位时由在席分身直接提议写作，不整体失效', async () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    const { hub } = fakeHub()
    const service = new MeetingActionService(repos, hub)
    const text = await service.apply(
      repos.rooms.get(roomId)!,
      'msg-1',
      { personaId: 'p1', seatRole: null },
      block('{"dir":"纪要","file":"讨论.md"}'),
    )
    expect(text).toBe('正文内容')
    // 席位空缺不再等于"谁都不能写"，退回待确认提案
    expect(repos.roomWriteProposals.listPendingByRoom(roomId)).toHaveLength(1)
  })
})
