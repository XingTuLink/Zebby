import { afterEach, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { retrieveWorkspace } from '../src/domain/doc-retrieval.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): Repositories {
  dbPath = join(tmpdir(), `zebby-vector-${randomUUID()}.db`)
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

/**
 * 建一间房，为每段内容单独建一份文档（单块），
 * 避免相邻块合并把不同命中的证据并成一条。
 */
function seedChunks(repos: Repositories, contents: string[]) {
  const ws = repos.workspaces.create({ name: '本地' })
  const room = repos.rooms.create({
    workspaceId: ws.id,
    title: '评审室',
    mode: 'free',
    createdBy: 'local',
  })
  const chunks = contents.flatMap((content) => {
    const doc = repos.roomDocs.create({
      roomId: room.id,
      title: `资料${content.length}`,
      mime: 'text/plain',
      text: content,
      uploaderId: 'local',
    })
    return repos.docChunks.replaceForDoc({
      roomId: room.id,
      docId: doc.id,
      chunks: [
        {
          roomId: room.id,
          docId: doc.id,
          seq: 0,
          headingPath: '',
          content,
          charStart: 0,
          charEnd: content.length,
        },
      ],
    })
  })
  return { room, chunks }
}

function attachVectors(
  repos: Repositories,
  roomId: string,
  rows: readonly { chunkId: string; vector: number[]; modelName?: string }[],
): void {
  repos.docChunkVectors.replaceForChunks(
    rows.map((row) => ({
      chunkId: row.chunkId,
      roomId,
      modelName: row.modelName ?? 'm',
      dims: row.vector.length,
      vector: row.vector,
    })),
  )
}

describe('语义召回', () => {
  test('关键词零命中时仅凭向量召回', () => {
    const repos = setup()
    const { room, chunks } = seedChunks(repos, ['无关文本甲', '无关文本乙'])
    attachVectors(repos, room.id, [{ chunkId: chunks[1]!.id, vector: [1, 0] }])

    const items = retrieveWorkspace(repos, room.id, 'zzz', 8, {
      modelName: 'm',
      vector: [1, 0],
    })
    expect(items).toHaveLength(1)
    expect(items[0]!.chunkIds).toEqual([chunks[1]!.id])
    expect(items[0]!.content).toContain('无关文本乙')
  })

  test('相对余弦下限过滤掉明显不相关的块', () => {
    const repos = setup()
    const { room, chunks } = seedChunks(repos, ['无关文本甲', '无关文本乙'])
    attachVectors(repos, room.id, [
      { chunkId: chunks[0]!.id, vector: [1, 0] },
      { chunkId: chunks[1]!.id, vector: [0, 1] },
    ])

    const items = retrieveWorkspace(repos, room.id, 'zzz', 8, {
      modelName: 'm',
      vector: [1, 0],
    })
    expect(items).toHaveLength(1)
    expect(items[0]!.chunkIds).toEqual([chunks[0]!.id])
  })

  test('查询向量维度与存量向量不一致的块被跳过', () => {
    const repos = setup()
    const { room, chunks } = seedChunks(repos, ['无关文本甲'])
    attachVectors(repos, room.id, [{ chunkId: chunks[0]!.id, vector: [1, 0, 0] }])

    expect(
      retrieveWorkspace(repos, room.id, 'zzz', 8, { modelName: 'm', vector: [1, 0] }),
    ).toHaveLength(0)
  })

  test('只取当前模型名的向量', () => {
    const repos = setup()
    const { room, chunks } = seedChunks(repos, ['无关文本甲'])
    attachVectors(repos, room.id, [{ chunkId: chunks[0]!.id, vector: [1, 0], modelName: '旧模型' }])

    expect(
      retrieveWorkspace(repos, room.id, 'zzz', 8, { modelName: 'm', vector: [1, 0] }),
    ).toHaveLength(0)
  })
})

describe('双路 RRF 融合', () => {
  test('两路都命中的块排在只命中单路的块之前', () => {
    const repos = setup()
    // 甲同时被关键词与语义命中；乙只命中关键词；丙（无关文本）只命中语义
    const { room, chunks } = seedChunks(repos, [
      '支付服务使用消息队列解耦',
      '支付服务的账单模块',
      '无关文本丙',
    ])
    attachVectors(repos, room.id, [
      { chunkId: chunks[0]!.id, vector: [0.8, 0.6] },
      { chunkId: chunks[2]!.id, vector: [1, 0] },
    ])

    const items = retrieveWorkspace(repos, room.id, '支付服务', 8, {
      modelName: 'm',
      vector: [1, 0],
    })
    expect(items).toHaveLength(3)
    // 两路都命中的块因名次贡献叠加，稳定排在最前
    expect(items[0]!.chunkIds).toEqual([chunks[0]!.id])
    expect(new Set(items.map((i) => i.chunkIds[0]))).toEqual(
      new Set([chunks[0]!.id, chunks[1]!.id, chunks[2]!.id]),
    )
  })

  test('无向量候选时退回纯关键词结果', () => {
    const repos = setup()
    const { room, chunks } = seedChunks(repos, ['支付服务使用消息队列解耦', '排班巡检说明'])
    const withVector = retrieveWorkspace(repos, room.id, '支付服务', 8, {
      modelName: 'm',
      vector: [1, 0],
    })
    const keywordOnly = retrieveWorkspace(repos, room.id, '支付服务')
    expect(withVector.map((i) => i.chunkIds)).toEqual(keywordOnly.map((i) => i.chunkIds))
    expect(withVector[0]!.chunkIds).toEqual([chunks[0]!.id])
  })
})
