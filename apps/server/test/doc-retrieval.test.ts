import { afterEach, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { indexRoomDoc } from '../src/domain/doc-index.js'
import {
  buildEvidenceBlock,
  buildRetrievalQuery,
  isRetrievalWorthy,
  normalizeRetrievalText,
  resolveContextWindowChars,
  resolveWorkspaceBudget,
  retrieveWorkspace,
  DEFAULT_WORKSPACE_BUDGET,
  type EvidenceItem,
} from '../src/domain/doc-retrieval.js'
import { buildPersonaContext } from '../src/speech/context.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): Repositories {
  dbPath = join(tmpdir(), `zebby-retrieval-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  return createRepositories(opened.db)
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // 清理失败不影响测试结论
    }
  }
})

function seedRoom(
  repos: Repositories,
  options: { contextBudget?: number; mode?: 'free' | 'meeting' } = {},
) {
  const ws = repos.workspaces.create({ name: '本地' })
  const cfg = repos.modelConfigs.create({
    workspaceId: ws.id,
    name: 'cfg',
    protocol: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:8000',
    modelName: 'm',
    contextBudget: options.contextBudget ?? null,
  })
  const room = repos.rooms.create({
    workspaceId: ws.id,
    title: '评审室',
    mode: options.mode ?? 'free',
    createdBy: 'local',
  })
  const persona = repos.personas.create({
    workspaceId: ws.id,
    modelConfigId: cfg.id,
    name: '刺刺',
  })
  const humanSeat = repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'human',
    userId: 'local',
    displayName: '栈上月明',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })
  return { ws, cfg, room, persona, humanSeat }
}

function say(
  repos: Repositories,
  roomId: string,
  senderId: string,
  text: string,
  overrides: { senderKind?: 'human' | 'persona'; status?: 'done' | 'streaming' } = {},
): void {
  repos.messages.create({
    roomId,
    senderKind: overrides.senderKind ?? 'human',
    senderId,
    personaId: overrides.senderKind === 'persona' ? senderId : null,
    type: 'text',
    payloadJson: JSON.stringify({ type: 'text', text }),
    status: overrides.status ?? 'done',
    searchText: text,
  })
}

describe('检索 query 生成', () => {
  test('去掉 @ 提及与标点，保留可检索词', () => {
    expect(normalizeRetrievalText('@刺刺 支付服务，怎么解耦？（方案A）')).toBe(
      '支付服务 怎么解耦 方案A',
    )
  })

  test('取最近 2 条真人消息；当前消息过短时再补一条', () => {
    const repos = setup()
    const { room, humanSeat, persona } = seedRoom(repos)
    say(repos, room.id, humanSeat.id, '第一条：整体架构怎么分层')
    say(repos, room.id, humanSeat.id, '第二条：部署环境有哪些要求')
    say(repos, room.id, persona.id, '这条分身发言不应进入 query', { senderKind: 'persona' })
    say(repos, room.id, humanSeat.id, '这条流式消息不应进入 query', { status: 'streaming' })
    say(repos, room.id, humanSeat.id, '那成本呢')

    const query = buildRetrievalQuery(repos.messages.listLatest(room.id, 30), Date.now())
    // 短追问触发补取第三条：三条真人消息都在，分身与流式消息被排除
    expect(query).toContain('整体架构怎么分层')
    expect(query).toContain('部署环境有哪些要求')
    expect(query).toContain('那成本呢')
    expect(query).not.toContain('分身发言')
    expect(query).not.toContain('流式消息')
  })

  test('自由模式触发条件：短寒暄不查，问句或长消息才查', () => {
    expect(isRetrievalWorthy('哈哈')).toBe(false)
    expect(isRetrievalWorthy('收到')).toBe(false)
    expect(isRetrievalWorthy('这个怎么弄')).toBe(true)
    expect(isRetrievalWorthy('帮我看下那份文档')).toBe(true)
    expect(isRetrievalWorthy('我想聊聊最近这周的一些安排和想法')).toBe(true)
  })

  test('当前消息足够长时只取最近 2 条', () => {
    const repos = setup()
    const { room, humanSeat } = seedRoom(repos)
    say(repos, room.id, humanSeat.id, '更早的一条消息内容')
    say(repos, room.id, humanSeat.id, '上一条：缓存方案怎么设计')
    say(repos, room.id, humanSeat.id, '当前：支付服务如何与账单模块解耦')

    const query = buildRetrievalQuery(repos.messages.listLatest(room.id, 30), Date.now())
    expect(query).toContain('缓存方案怎么设计')
    expect(query).toContain('支付服务如何与账单模块解耦')
    expect(query).not.toContain('更早的一条消息内容')
  })
})

describe('工作区注入预算', () => {
  test('缺省 32000，模型级覆盖生效', () => {
    expect(resolveWorkspaceBudget(null)).toBe(DEFAULT_WORKSPACE_BUDGET)
    expect(
      resolveWorkspaceBudget({ protocol: 'openai_compatible', numCtx: null, contextBudget: null }),
    ).toBe(DEFAULT_WORKSPACE_BUDGET)
    expect(
      resolveWorkspaceBudget({ protocol: 'openai_compatible', numCtx: null, contextBudget: 8000 }),
    ).toBe(8000)
  })

  test('按 numCtx × 1.4 推导后取一半，显式预算仍不超过窗口', () => {
    expect(resolveWorkspaceBudget({ protocol: 'ollama', numCtx: 4096, contextBudget: null })).toBe(
      2867,
    )
    expect(resolveWorkspaceBudget({ protocol: 'ollama', numCtx: 4096, contextBudget: 2000 })).toBe(
      2000,
    )
    expect(resolveWorkspaceBudget({ protocol: 'ollama', numCtx: 4096, contextBudget: 20000 })).toBe(
      5734,
    )
    expect(
      resolveWorkspaceBudget({ protocol: 'openai_compatible', numCtx: 4096, contextBudget: 20000 }),
    ).toBe(5734)
  })

  test('窗口字符推导有上下限，未知窗口回落 32000', () => {
    expect(resolveContextWindowChars(null)).toBe(DEFAULT_WORKSPACE_BUDGET)
    expect(
      resolveContextWindowChars({ protocol: 'openai_compatible', numCtx: null, contextBudget: null }),
    ).toBe(DEFAULT_WORKSPACE_BUDGET)
    expect(
      resolveContextWindowChars({ protocol: 'openai_compatible', numCtx: 4096, contextBudget: null }),
    ).toBe(5734)
    expect(
      resolveContextWindowChars({ protocol: 'openai_compatible', numCtx: 100, contextBudget: null }),
    ).toBe(2000)
    expect(
      resolveContextWindowChars({ protocol: 'ollama', numCtx: 131072, contextBudget: null }),
    ).toBe(120000)
  })
})

describe('工作区检索', () => {
  test('相邻块合并为一条证据，无关块被过滤', () => {
    const repos = setup()
    const { room } = seedRoom(repos)
    const doc = repos.roomDocs.create({
      roomId: room.id,
      title: '架构说明',
      mime: 'text/plain',
      text: '占位',
      uploaderId: 'local',
    })
    repos.docChunks.replaceForDoc({
      roomId: room.id,
      docId: doc.id,
      chunks: [
        { roomId: room.id, docId: doc.id, seq: 0, headingPath: '架构', content: '支付服务使用消息队列解耦', charStart: 0, charEnd: 12, pageNo: 3 },
        { roomId: room.id, docId: doc.id, seq: 1, headingPath: '架构', content: '账单模块通过事件订阅异步落账', charStart: 12, charEnd: 28, pageNo: 3 },
        { roomId: room.id, docId: doc.id, seq: 2, headingPath: '附录', content: '缓存命中率保持在百分之九十', charStart: 28, charEnd: 44 },
      ],
    })

    const items = retrieveWorkspace(repos, room.id, '支付服务 账单模块')
    expect(items).toHaveLength(1)
    expect(items[0]!.chunkIds).toHaveLength(2)
    expect(items[0]!.content).toContain('消息队列')
    expect(items[0]!.content).toContain('异步落账')
    expect(items[0]!.content).not.toContain('缓存命中率')
    // 合并后的证据沿用首块页码
    expect(items[0]!.pageNo).toBe(3)
  })

  test('PDF 证据头带上物理页码', () => {
    const items: EvidenceItem[] = [
      { chunkIds: ['a'], docId: 'd1', docTitle: '方案', headingPath: '', seq: 3, content: '正文摘要', pageNo: 2, score: -5 },
    ]
    const result = buildEvidenceBlock(items, 1000)!
    expect(result.block).toContain('第 2 页')
  })

  test('证据卡按预算整段跳过并显式标注省略', () => {
    const items: EvidenceItem[] = [
      { chunkIds: ['a'], docId: 'd1', docTitle: '甲', headingPath: '一', seq: 0, content: '甲'.repeat(80), pageNo: null, score: -8 },
      { chunkIds: ['b'], docId: 'd2', docTitle: '乙', headingPath: '二', seq: 0, content: '乙'.repeat(80), pageNo: null, score: -6 },
    ]
    const result = buildEvidenceBlock(items, 200)!
    expect(result).not.toBeNull()
    expect(result.items).toHaveLength(1)
    expect(result.omitted).toBe(1)
    expect(result.block).toContain('[1]《甲》')
    expect(result.block).not.toContain('乙')
    expect(result.block).toContain('另有 1 段证据未注入')
  })

  test('预算极小导致一段都放不下时返回 null', () => {
    const items: EvidenceItem[] = [
      { chunkIds: ['a'], docId: 'd1', docTitle: '甲', headingPath: '', seq: 0, content: '甲'.repeat(400), pageNo: null, score: -8 },
    ]
    expect(buildEvidenceBlock(items, 120)).toBeNull()
  })
})

describe('工作区检索 · 注入集成', () => {
  test('多文档房间中超预算时靠后的相关文档能被召回，并落一张证据卡', () => {
    const repos = setup()
    const { room, persona, humanSeat } = seedRoom(repos, { contextBudget: 1200 })

    // 先上传的长文档讲排班巡检，与问题无关
    const first = repos.roomDocs.create({
      roomId: room.id,
      title: '运营手册',
      mime: 'text/plain',
      text: `排班巡检交接流程说明。${'值班表与巡检记录按周归档。'.repeat(60)}`,
      uploaderId: 'local',
    })
    // 后上传的文档才是答案来源
    const second = repos.roomDocs.create({
      roomId: room.id,
      title: '支付链路说明',
      mime: 'text/plain',
      text:
        '账单模块通过消息队列订阅支付事件，支付服务只负责发出事件，账单侧异步落账。' +
        '附录：历史数据回放流程与归档策略说明。'.repeat(40),
      uploaderId: 'local',
    })
    indexRoomDoc(repos, first)
    indexRoomDoc(repos, second)

    say(repos, room.id, humanSeat.id, '支付服务如何与账单模块解耦？')

    const emitted: string[] = []
    const onEvidence = (row: { id: string }) => emitted.push(row.id)
    const text = buildPersonaContext(repos, room, persona, Date.now(), { onEvidence })
      .map((m) => m.content)
      .join('\n')

    expect(text).toContain('工作区证据卡')
    expect(text).toContain('消息队列')
    expect(text).not.toContain('排班巡检交接流程说明')
    // 同一触发消息只落一张证据卡
    const cards = repos.roomEvidences.listByRoom(room.id)
    expect(cards).toHaveLength(1)
    expect(cards[0]!.query).toContain('支付服务')
    expect(cards[0]!.itemsJson).toContain('消息队列')
    // 事件只在新建时触发一次；后续分身复用同一张卡不再广播
    expect(emitted).toEqual([cards[0]!.id])
    buildPersonaContext(repos, room, persona, Date.now(), { onEvidence })
    expect(emitted).toHaveLength(1)
  })

  test('文档总量低于预算时全量直通，不产生证据卡', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos)
    repos.roomDocs.create({
      roomId: room.id,
      title: '短文档',
      mime: 'text/plain',
      text: '一句背景说明。',
      uploaderId: 'local',
    })

    const text = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => m.content)
      .join('\n')
    expect(text).toContain('一句背景说明')
    expect(text).toContain('房间工作区资料')
    expect(text).not.toContain('工作区证据卡')
    expect(repos.roomEvidences.listByRoom(room.id)).toHaveLength(0)
  })
})
