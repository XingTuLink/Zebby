import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { FetchLike } from '@zebby/model-gateway'
import { createCipher } from '@zebby/model-gateway'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
  type RoomRow,
} from '@zebby/db'
import { RoomHub } from '../src/ws/room-channel.js'
import { RoomTitleService } from '../src/speech/title.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟
    }
  }
})

/** 模型端替身：返回单段正文，并记录调用次数 */
function fakeFetch(reply: string, calls = { count: 0 }): FetchLike {
  return () => {
    calls.count += 1
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`),
        )
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
  }
}

interface Harness {
  repos: Repositories
  room: RoomRow
  service: RoomTitleService
}

function setup(options: { title?: string; withModel?: boolean; reply?: string } = {}): Harness {
  dbPath = join(tmpdir(), `zebby-title-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const hub = new RoomHub(repos)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const ws = repos.workspaces.create({ name: '本地' })
  const room = repos.rooms.create({
    workspaceId: ws.id,
    title: options.title ?? '',
    mode: 'free',
    createdBy: 'local',
  })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'human',
    userId: 'local',
    displayName: '栈上月明',
    costOwnerKind: 'config',
    costOwnerRef: '',
  })
  if (options.withModel !== false) {
    const config = repos.modelConfigs.create({
      workspaceId: ws.id,
      name: '命名模型',
      protocol: 'openai_compatible',
      baseUrl: 'http://mock.local/v1',
      modelName: 'mock',
    })
    const persona = repos.personas.create({
      workspaceId: ws.id,
      modelConfigId: config.id,
      name: '秘书',
    })
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: '秘书',
      seatRole: 'clerk',
      costOwnerKind: 'config',
      costOwnerRef: config.id,
    })
  }
  const service = new RoomTitleService(
    repos,
    cipher,
    hub,
    options.reply === undefined ? undefined : fakeFetch(options.reply),
  )
  return { repos, room, service }
}

function postHuman(repos: Repositories, roomId: string, text: string): void {
  repos.messages.create({
    roomId,
    senderKind: 'human',
    senderId: 'local',
    type: 'text',
    payloadJson: JSON.stringify({ type: 'text', text }),
    status: 'done',
  })
}

describe('房间自动命名', () => {
  test('首轮对话后按模型输出起名，去掉前缀与引号', async () => {
    const h = setup({ reply: '标题：「登录方案评审」' })
    postHuman(h.repos, h.room.id, '帮我评审一下登录方案，重点看安全和体验')
    await h.service.maybeGenerate(h.room)
    expect(h.repos.rooms.get(h.room.id)?.title).toBe('登录方案评审')
  })

  test('寒暄太短不起名，等真正有话题的发言', async () => {
    const calls = { count: 0 }
    const h = setup({ withModel: false })
    const service = new RoomTitleService(
      h.repos,
      createCipher(Buffer.from('k'.repeat(32))),
      new RoomHub(h.repos),
      fakeFetch('不该被调用', calls),
    )
    postHuman(h.repos, h.room.id, '你好')
    await service.maybeGenerate(h.room)
    expect(calls.count).toBe(0)
    expect(h.repos.rooms.get(h.room.id)?.title).toBe('')
  })

  test('没有可用模型时回落到首句截断，且去掉开头 @点名', async () => {
    const h = setup({ withModel: false })
    postHuman(
      h.repos,
      h.room.id,
      '@阿明 帮我对比登录方案的两条实现路径并给出取舍建议，最好带上风险和成本',
    )
    await h.service.maybeGenerate(h.room)
    const title = h.repos.rooms.get(h.room.id)?.title ?? ''
    expect(title.startsWith('帮我对比登录方案的两条实现路径')).toBe(true)
    expect(title.endsWith('…')).toBe(true)
  })

  test('已有名称的房间不调用模型，也不覆盖人工命名', async () => {
    const calls = { count: 0 }
    const h = setup({ title: '人工命名' })
    const service = new RoomTitleService(
      h.repos,
      createCipher(Buffer.from('k'.repeat(32))),
      new RoomHub(h.repos),
      fakeFetch('模型标题', calls),
    )
    postHuman(h.repos, h.room.id, '帮我评审一下登录方案，重点看安全和体验')
    await service.maybeGenerate(h.repos.rooms.get(h.room.id)!)
    expect(calls.count).toBe(0)
    expect(h.repos.rooms.get(h.room.id)?.title).toBe('人工命名')
  })
})
