import { afterEach, describe, expect, test } from 'bun:test'
import { createRepositories, type Repositories } from '../src/index.js'
import { openTempDatabase, type TempDatabase } from './helpers.js'

let handle: TempDatabase = openTempDatabase()
afterEach(() => {
  handle.close()
  handle = openTempDatabase()
})

function seed() {
  const repos = createRepositories(handle.db)
  const ws = repos.workspaces.create({ name: '本地' })
  const room = repos.rooms.create({
    workspaceId: ws.id,
    title: '评审室',
    mode: 'free',
    createdBy: 'local',
  })
  const other = repos.rooms.create({
    workspaceId: ws.id,
    title: '另一间',
    mode: 'free',
    createdBy: 'local',
  })
  return { repos, roomId: room.id, otherRoomId: other.id }
}

function addChunks(repos: Repositories, roomId: string, docId: string, contents: string[]) {
  return repos.docChunks.replaceForDoc({
    roomId,
    docId,
    chunks: contents.map((content, seq) => ({
      roomId,
      docId,
      seq,
      headingPath: '',
      content,
      charStart: 0,
      charEnd: content.length,
    })),
  })
}

describe('DocChunkRepository', () => {
  test('写入切块并同步 FTS，按 bm25 召回房间内相关块', () => {
    const { repos, roomId, otherRoomId } = seed()
    const doc = repos.roomDocs.create({
      roomId,
      title: '架构说明',
      mime: 'text/markdown',
      text: '成本核算放在最后一段。',
      uploaderId: 'local',
    })
    const otherDoc = repos.roomDocs.create({
      roomId: otherRoomId,
      title: '别的房间',
      mime: 'text/markdown',
      text: '成本核算不该被串房召回。',
      uploaderId: 'local',
    })
    addChunks(repos, roomId, doc.id, ['部署步骤与回滚。', '成本核算放在最后一段。'])
    addChunks(repos, otherRoomId, otherDoc.id, ['成本核算不该被串房召回。'])

    const hits = repos.docChunks.search(roomId, '成本核算')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.docId).toBe(doc.id)
    expect(hits[0]?.content).toContain('成本核算')
    expect(hits[0]?.docTitle).toBe('架构说明')
    expect(repos.docChunks.countByRoom(roomId)).toBe(2)
    expect(repos.docChunks.totalChars(roomId)).toBe(
      '部署步骤与回滚。'.length + '成本核算放在最后一段。'.length,
    )
  })

  test('重新切块覆盖旧块，不留重复索引', () => {
    const { repos, roomId } = seed()
    const doc = repos.roomDocs.create({
      roomId,
      title: '文档',
      mime: 'text/plain',
      text: '旧内容',
      uploaderId: 'local',
    })
    addChunks(repos, roomId, doc.id, ['旧内容'])
    addChunks(repos, roomId, doc.id, ['新内容'])

    expect(repos.docChunks.listByDoc(doc.id).map((c) => c.content)).toEqual(['新内容'])
    expect(repos.docChunks.search(roomId, '旧内容')).toHaveLength(0)
    expect(repos.docChunks.search(roomId, '新内容')).toHaveLength(1)
  })

  test('删除文档时切块与 FTS 一并清理', () => {
    const { repos, roomId } = seed()
    const doc = repos.roomDocs.create({
      roomId,
      title: '临时',
      mime: 'text/plain',
      text: '待删除内容',
      uploaderId: 'local',
    })
    addChunks(repos, roomId, doc.id, ['待删除内容'])
    expect(repos.docChunks.search(roomId, '待删除')).toHaveLength(1)

    repos.roomDocs.delete(doc.id)
    expect(repos.docChunks.listByDoc(doc.id)).toHaveLength(0)
    expect(repos.docChunks.search(roomId, '待删除')).toHaveLength(0)
  })
})
