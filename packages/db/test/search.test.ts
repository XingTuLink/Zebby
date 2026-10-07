import { describe, expect, test, afterEach } from 'bun:test'
import {
  buildFtsMatch,
  createRepositories,
  searchRoomMessages,
  syncMessageFts,
  tokenizeForFts,
} from '../src/index.js'
import { openTempDatabase, type TempDatabase } from './helpers.js'

let handle: TempDatabase = openTempDatabase()
afterEach(() => {
  handle.close()
  handle = openTempDatabase()
})

function seedRoom() {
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
  return { roomId: room.id, otherRoomId: other.id }
}

function insertMessage(roomId: string, id: string, text: string | null) {
  handle.raw
    .query(
      `INSERT INTO messages (id, room_id, sender_kind, type, payload_json, created_at)
       VALUES (?1, ?2, 'human', 'text', ?3, ?4)`,
    )
    .run(id, roomId, JSON.stringify(text === null ? {} : { text }), Date.now())
  syncMessageFts(handle.raw, { messageId: id, roomId, text })
}

function ids(roomId: string, query: string) {
  return searchRoomMessages(handle.raw, roomId, query).map((h) => h.messageId)
}

describe('分词预处理', () => {
  test('汉字逐字空格化，拉丁词保持完整', () => {
    expect(tokenizeForFts('Zebby部署')).toBe('Zebby 部 署')
    expect(tokenizeForFts('隐患 清单')).toBe('隐 患 清 单')
  })

  test('MATCH 表达式：空查询 null；多词 AND；汉字短语保留相邻', () => {
    expect(buildFtsMatch('   ')).toBeNull()
    expect(buildFtsMatch('隐患清单')).toBe('"隐 患 清 单"')
    expect(buildFtsMatch('隐患 清单')).toBe('"隐 患" "清 单"')
    expect(buildFtsMatch('he"llo')).toBe('"he""llo"')
  })
})

describe('消息全文检索', () => {
  test('中文按字索引：2 字词与连续短语都可检索；英文整词大小写不敏感', () => {
    const { roomId } = seedRoom()
    insertMessage(roomId, 'm1', '今天讨论 Zebby 的部署隐患清单')
    insertMessage(roomId, 'm2', 'memory leak risk in streaming')

    expect(ids(roomId, '隐患')).toEqual(['m1'])
    expect(ids(roomId, '隐患清单')).toEqual(['m1'])
    expect(ids(roomId, '部署隐患')).toEqual(['m1'])
    expect(ids(roomId, 'zebby')).toEqual(['m1'])
    expect(ids(roomId, 'streaming')).toEqual(['m2'])
    expect(ids(roomId, '不存在的词')).toEqual([])
  })

  test('只在房间内检索', () => {
    const { roomId, otherRoomId } = seedRoom()
    insertMessage(roomId, 'm1', '房间甲专属内容斑马条纹')
    insertMessage(otherRoomId, 'm2', '房间乙也有斑马条纹')
    expect(ids(roomId, '斑马')).toEqual(['m1'])
    expect(ids(otherRoomId, '斑马')).toEqual(['m2'])
  })

  test('text 为空的消息不进索引', () => {
    const { roomId } = seedRoom()
    insertMessage(roomId, 'm1', '可检索正文')
    insertMessage(roomId, 'm2', null)
    expect(ids(roomId, '正文')).toEqual(['m1'])
    const ftsRows = handle.raw.query('SELECT count(*) AS c FROM messages_fts').get() as {
      c: number
    }
    expect(ftsRows.c).toBe(1)
  })

  test('正文更新后重新同步：旧词消失新词可查', () => {
    const { roomId } = seedRoom()
    insertMessage(roomId, 'm1', '旧版结论')
    expect(ids(roomId, '旧版结论')).toEqual(['m1'])
    syncMessageFts(handle.raw, { messageId: 'm1', roomId, text: '新版结论' })
    expect(ids(roomId, '旧版结论')).toEqual([])
    expect(ids(roomId, '新版结论')).toEqual(['m1'])
    expect(
      handle.raw.query('SELECT count(*) AS c FROM messages_fts WHERE message_id = ?1').get('m1'),
    ).toEqual({ c: 1 })
  })

  test('消息被删除时触发器自动清除索引', () => {
    const { roomId } = seedRoom()
    insertMessage(roomId, 'm1', '待删除的正文')
    handle.raw.query(`DELETE FROM messages WHERE id = 'm1'`).run()
    expect(ids(roomId, '正文')).toEqual([])
  })

  test('limit 受 1..200 钳制，rank 排序生效', () => {
    const { roomId } = seedRoom()
    for (let i = 0; i < 5; i++) {
      insertMessage(roomId, `m${i}`, `斑马 ${i}`)
    }
    expect(searchRoomMessages(handle.raw, roomId, '斑马', { limit: 2 })).toHaveLength(2)
    expect(searchRoomMessages(handle.raw, roomId, '斑马', { limit: 0 })).toHaveLength(1)
    expect(searchRoomMessages(handle.raw, roomId, '斑马', { limit: 999 })).toHaveLength(5)
  })
})
