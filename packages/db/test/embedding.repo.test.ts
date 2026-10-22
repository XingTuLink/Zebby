import { afterEach, describe, expect, test } from 'bun:test'
import { createRepositories, UniqueViolationError, type Repositories } from '../src/index.js'
import { openTempDatabase, type TempDatabase } from './helpers.js'

let handle: TempDatabase = openTempDatabase()
afterEach(() => {
  handle.close()
  handle = openTempDatabase()
})

function seed(): { repos: Repositories; workspaceId: string; docId: string; chunkIds: string[] } {
  const repos = createRepositories(handle.db)
  const ws = repos.workspaces.create({ name: '本地' })
  const room = repos.rooms.create({
    workspaceId: ws.id,
    title: '评审室',
    mode: 'free',
    createdBy: 'local',
  })
  const doc = repos.roomDocs.create({
    roomId: room.id,
    title: '架构说明',
    mime: 'text/plain',
    text: '占位',
    uploaderId: 'local',
  })
  const chunks = repos.docChunks.replaceForDoc({
    roomId: room.id,
    docId: doc.id,
    chunks: ['支付服务使用消息队列解耦', '账单模块通过事件订阅异步落账'].map((content, seq) => ({
      roomId: room.id,
      docId: doc.id,
      seq,
      headingPath: '',
      content,
      charStart: 0,
      charEnd: content.length,
    })),
  })
  return { repos, workspaceId: ws.id, docId: doc.id, chunkIds: chunks.map((c) => c.id) }
}

function config(repos: Repositories, workspaceId: string, overrides: Record<string, unknown> = {}) {
  return repos.embeddingConfigs.create({
    workspaceId,
    name: '本地向量',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'bge-m3',
    apiKeyEncrypted: null,
    dims: 0,
    enabled: false,
    ...overrides,
  })
}

describe('EmbeddingConfigRepository', () => {
  test('对外投影剔除密钥字段', () => {
    const { repos, workspaceId } = seed()
    const row = config(repos, workspaceId, { apiKeyEncrypted: 'cipher-text' })
    const safe = repos.embeddingConfigs.getSafe(row.id)!
    expect(safe).not.toHaveProperty('apiKeyEncrypted')
    expect(safe.name).toBe('本地向量')
    expect(repos.embeddingConfigs.get(row.id)!.apiKeyEncrypted).toBe('cipher-text')
  })

  test('启用一个配置会停用同工作区其余配置', () => {
    const { repos, workspaceId } = seed()
    const a = config(repos, workspaceId)
    const b = config(repos, workspaceId)

    repos.embeddingConfigs.setEnabled(workspaceId, a.id)
    expect(repos.embeddingConfigs.getEnabled(workspaceId)!.id).toBe(a.id)

    repos.embeddingConfigs.setEnabled(workspaceId, b.id)
    expect(repos.embeddingConfigs.getEnabled(workspaceId)!.id).toBe(b.id)
    expect(repos.embeddingConfigs.get(a.id)!.enabled).toBe(false)
  })

  test('部分唯一索引阻止直接落库第二个启用中配置', () => {
    const { repos, workspaceId } = seed()
    config(repos, workspaceId, { enabled: true })
    expect(() => config(repos, workspaceId, { enabled: true })).toThrow(UniqueViolationError)
    // 停用的配置可以有多条
    config(repos, workspaceId, { enabled: false })
    expect(repos.embeddingConfigs.listByWorkspace(workspaceId)).toHaveLength(2)
  })
})

describe('DocChunkVectorRepository', () => {
  test('按房间与模型名读取候选，缺失向量的切块计入待建', () => {
    const { repos, workspaceId, docId, chunkIds } = seed()
    expect(chunkIds).toHaveLength(2)
    repos.embeddingConfigs.create({
      workspaceId,
      name: '本地向量',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelName: 'bge-m3',
      apiKeyEncrypted: null,
      dims: 2,
      enabled: false,
    })
    const roomId = repos.roomDocs.get(docId)!.roomId

    repos.docChunkVectors.replaceForChunks([
      { chunkId: chunkIds[0]!, roomId, modelName: 'bge-m3', dims: 2, vector: [1, 0] },
    ])

    expect(repos.docChunkVectors.countByRoom(roomId, 'bge-m3')).toBe(1)
    expect(repos.docChunkVectors.countPending(roomId, 'bge-m3')).toBe(1)
    expect(repos.docChunkVectors.listPending(roomId, 'bge-m3').map((c) => c.chunkId)).toEqual([
      chunkIds[1]!,
    ])

    const candidates = repos.docChunkVectors.listCandidates(roomId, 'bge-m3')
    expect(candidates).toHaveLength(1)
    expect(candidates[0]!.content).toContain('消息队列')
    expect(repos.docChunkVectors.listCandidates(roomId, 'other-model')).toHaveLength(0)
  })

  test('删除文档时向量随切块级联清理', () => {
    const { repos, docId, chunkIds } = seed()
    const room = repos.roomDocs.get(docId)!.roomId
    repos.docChunkVectors.replaceForChunks(
      chunkIds.map((chunkId) => ({ chunkId, roomId: room, modelName: 'm', dims: 1, vector: [1] })),
    )
    expect(repos.docChunkVectors.countByRoom(room, 'm')).toBe(2)

    repos.roomDocs.delete(docId)
    expect(repos.docChunkVectors.countByRoom(room, 'm')).toBe(0)
  })
})
