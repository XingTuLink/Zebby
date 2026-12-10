import { describe, expect, test, afterEach } from 'bun:test'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import {
  openDatabase,
  createRepositories,
  UniqueViolationError,
  ForeignKeyViolationError,
  toSafeModelConfig,
  normalizePersonaName,
  searchRoomMessages,
} from '../src/index.js'
import { openTempDatabase, type TempDatabase } from './helpers.js'

let handle: TempDatabase = openTempDatabase()
afterEach(() => {
  handle.close()
  handle = openTempDatabase()
})

describe('迁移与连接惯例', () => {
  test('WAL 与外键 pragma 生效，43 张业务表就位（不含 FTS 虚表与影子表）', () => {
    const mode = handle.raw.query('PRAGMA journal_mode').get() as { journal_mode: string }
    expect(mode.journal_mode.toLowerCase()).toBe('wal')
    const fk = handle.raw.query('PRAGMA foreign_keys').get() as { foreign_keys: number }
    expect(fk.foreign_keys).toBe(1)

    const tables = handle.raw
      .query(
        "SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' AND name NOT LIKE 'messages_fts%' AND name NOT LIKE 'doc_chunks_fts%'",
      )
      .get() as { c: number }
    expect(tables.c).toBe(43)

    const fts = handle.raw
      .query("SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name = 'messages_fts'")
      .get() as { c: number }
    expect(fts.c).toBe(1)

    const chunkFts = handle.raw
      .query("SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name = 'doc_chunks_fts'")
      .get() as { c: number }
    expect(chunkFts.c).toBe(1)
  })

  test('无待应用迁移时重开不产生备份', () => {
    // 独立临时库：共享 handle 的 close 会删除库文件，重开就测不到「已存在」分支
    const dbPath = join(mkdtempSync(join(tmpdir(), 'zebby-db-')), 'meet.db')
    const seeded = openDatabase({ path: dbPath })
    seeded.close()
    const backupDir = join(tmpdir(), `zebby-bak-${randomUUID()}`)
    const reopened = openDatabase({ path: dbPath, backupDir })
    expect(existsSync(backupDir)).toBe(false)
    reopened.close()
  })

  test('存在待应用迁移时先整库备份再迁移', () => {
    // 构造一个追加了 noop 迁移的迁移目录，使已迁移库出现 1 条 pending
    const extraFolder = mkdtempSync(join(tmpdir(), 'zebby-mig-'))
    const sourceMigrations = join(import.meta.dir, '..', 'drizzle')
    cpSync(sourceMigrations, extraFolder, { recursive: true })
    writeFileSync(join(extraFolder, '0001_noop.sql'), 'SELECT 1;')
    const journalPath = join(extraFolder, 'meta', '_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: Array<Record<string, unknown>>
    }
    journal.entries.push({
      idx: 1,
      version: '6',
      when: Date.now(),
      tag: '0001_noop',
      breakpoints: true,
    })
    writeFileSync(journalPath, JSON.stringify(journal))

    const backupDir = join(tmpdir(), `zebby-bak-${randomUUID()}`)
    // 同样用独立临时库：备份只在「库已存在且有 pending」时触发
    const dbPath = join(mkdtempSync(join(tmpdir(), 'zebby-db-')), 'meet.db')
    const seeded = openDatabase({ path: dbPath })
    const baseline = seeded.raw.query('SELECT count(*) AS c FROM __drizzle_migrations').get() as {
      c: number
    }
    seeded.close()
    const reopened = openDatabase({
      path: dbPath,
      migrationsFolder: extraFolder,
      backupDir,
    })
    expect(readdirSync(backupDir)).toHaveLength(1)
    expect(readdirSync(backupDir)[0]).toContain('.bak.')
    const applied = reopened.raw.query('SELECT count(*) AS c FROM __drizzle_migrations').get() as {
      c: number
    }
    expect(applied.c).toBe(baseline.c + 1)
    reopened.close()
  })
})

describe('WorkspaceRepository', () => {
  test('创建后可按 id 取回，列表按创建时间排序', () => {
    const repos = createRepositories(handle.db)
    const a = repos.workspaces.create({ name: '甲' })
    const b = repos.workspaces.create({ name: '乙' })
    expect(repos.workspaces.get(a.id)?.name).toBe('甲')
    expect(repos.workspaces.list().map((w) => w.id)).toEqual([a.id, b.id])
  })
})

describe('UserProfileRepository', () => {
  test('upsert 首次插入、再次调用只改给出字段并保持单行', () => {
    const repos = createRepositories(handle.db)
    repos.userProfiles.upsert('local', { displayName: '房主', bio: '你好' })
    const updated = repos.userProfiles.upsert('local', { contact: 'a@b.c' })
    expect(updated.displayName).toBe('房主')
    expect(updated.bio).toBe('你好')
    expect(updated.contact).toBe('a@b.c')
    const count = handle.raw.query('SELECT count(*) AS c FROM user_profiles').get() as {
      c: number
    }
    expect(count.c).toBe(1)
  })
})

describe('ModelConfigRepository', () => {
  test('完整行含密文，对外投影与列表均剔除密钥字段', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '本地' })
    const cfg = repos.modelConfigs.create({
      workspaceId: ws.id,
      name: 'DeepSeek',
      protocol: 'openai_compatible',
      baseUrl: 'https://example.test/v1',
      modelName: 'deepseek-test',
      apiKeyEncrypted: 'secret-blob',
      priceInputPerMtok: 1,
      priceOutputPerMtok: 2,
    })

    expect(repos.modelConfigs.get(cfg.id)?.apiKeyEncrypted).toBe('secret-blob')
    const safe = repos.modelConfigs.getSafe(cfg.id)
    expect(safe && !('apiKeyEncrypted' in safe)).toBe(true)
    expect(repos.modelConfigs.listByWorkspace(ws.id)[0]).not.toHaveProperty('apiKeyEncrypted')

    const patched = repos.modelConfigs.update(cfg.id, { enabled: false })
    expect(patched?.enabled).toBe(false)
    expect(patched).not.toHaveProperty('apiKeyEncrypted')
    expect(toSafeModelConfig).toBeTypeOf('function')
  })

  test('setDefault 保证工作区内默认标记唯一；existsInWorkspace 反映有无配置', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '默认工作区' })
    const otherWs = repos.workspaces.create({ name: '其他工作区' })
    const base = {
      protocol: 'ollama' as const,
      baseUrl: 'http://127.0.0.1:11434',
      modelName: 'q2',
    }
    expect(repos.modelConfigs.existsInWorkspace(ws.id, 'llm')).toBe(false)

    const a = repos.modelConfigs.create({ ...base, workspaceId: ws.id, name: 'A' })
    const b = repos.modelConfigs.create({ ...base, workspaceId: ws.id, name: 'B' })
    expect(repos.modelConfigs.existsInWorkspace(ws.id, 'llm')).toBe(true)
    expect(repos.modelConfigs.existsInWorkspace(otherWs.id, 'llm')).toBe(false)

    repos.modelConfigs.setDefault(ws.id, a.id)
    expect(repos.modelConfigs.get(a.id)?.isDefault).toBe(true)
    expect(repos.modelConfigs.get(b.id)?.isDefault).toBe(false)

    // 转移默认：旧默认必须被清除，全工作区恰有一个 true
    repos.modelConfigs.setDefault(ws.id, b.id)
    expect(repos.modelConfigs.get(a.id)?.isDefault).toBe(false)
    expect(repos.modelConfigs.get(b.id)?.isDefault).toBe(true)
    const defaults = repos.modelConfigs
      .listByWorkspace(ws.id)
      .filter((m) => m.isDefault)
    expect(defaults).toHaveLength(1)
    expect(defaults[0]!.id).toBe(b.id)

    // 不存在的 id：返回 null，不改动现有默认
    expect(repos.modelConfigs.setDefault(ws.id, 'no-such-id')).toBeNull()
    expect(repos.modelConfigs.get(b.id)?.isDefault).toBe(true)
  })
})

describe('PersonaRepository', () => {
  test('名字归一化：去空白并小写', () => {
    expect(normalizePersonaName('  DianDian ')).toBe('diandian')
  })

  test('同工作区同名（含大小写/空白差异）冲突，不同工作区允许', () => {
    const repos = createRepositories(handle.db)
    const ws1 = repos.workspaces.create({ name: '甲' })
    const ws2 = repos.workspaces.create({ name: '乙' })
    const cfg1 = makeOllamaConfig(repos, ws1.id)
    const cfg2 = makeOllamaConfig(repos, ws2.id)

    repos.personas.create({ workspaceId: ws1.id, modelConfigId: cfg1.id, name: '点点' })
    expect(() =>
      repos.personas.create({ workspaceId: ws1.id, modelConfigId: cfg1.id, name: ' 点点 ' }),
    ).toThrow(UniqueViolationError)
    expect(() =>
      repos.personas.create({ workspaceId: ws1.id, modelConfigId: cfg1.id, name: '点点' }),
    ).toThrow(/workspace_id.*name_key/)

    const otherWs = repos.personas.create({
      workspaceId: ws2.id,
      modelConfigId: cfg2.id,
      name: '点点',
    })
    expect(otherWs.nameKey).toBe('点点')
  })

  test('归档后默认列表隐藏，归档释放同名，历史行保留', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '本地' })
    const cfg = makeOllamaConfig(repos, ws.id)
    const p1 = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '刺刺' })
    repos.personas.archive(p1.id)
    expect(repos.personas.list(ws.id)).toHaveLength(0)
    expect(repos.personas.list(ws.id, { includeArchived: true })).toHaveLength(1)

    const p2 = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '刺刺' })
    expect(p2.id).not.toBe(p1.id)
    expect(repos.personas.get(p1.id)?.archivedAt).toBeInstanceOf(Date)
  })

  test('改名时 nameKey 同步更新并继续受唯一约束保护', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '本地' })
    const cfg = makeOllamaConfig(repos, ws.id)
    repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '点点' })
    const b = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '本本' })
    expect(() => repos.personas.update(b.id, { name: '点点' })).toThrow(UniqueViolationError)
    const renamed = repos.personas.update(b.id, { name: '本本二号' })
    expect(renamed?.nameKey).toBe('本本二号')
  })
})

describe('RoomRepository', () => {
  test('创建默认值：open 状态、三职能全关、轮转起草', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '本地' })
    const room = repos.rooms.create({
      workspaceId: ws.id,
      title: '评审室',
      mode: 'free',
      createdBy: 'local',
    })
    expect(room.status).toBe('open')
    expect([room.enabledClerk, room.enabledFacilitator, room.enabledDraftsperson]).toEqual([
      false,
      false,
      false,
    ])
    expect(room.draftspersonPolicy).toBe('rotate')
    expect(room.closedAt).toBeNull()
  })

  test('状态流转写入对应时间戳，patch 更新字段', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '本地' })
    const room = repos.rooms.create({
      workspaceId: ws.id,
      title: '评审室',
      mode: 'free',
      createdBy: 'local',
    })
    const closed = repos.rooms.setStatus(room.id, 'closed')
    expect(closed?.status).toBe('closed')
    expect(closed?.closedAt).toBeInstanceOf(Date)
    const switched = repos.rooms.patch(room.id, { mode: 'meeting', enabledFacilitator: true })
    expect(switched?.mode).toBe('meeting')
    expect(switched?.enabledFacilitator).toBe(true)
    repos.rooms.setCurrentSummary(room.id, 'sum-1')
    expect(repos.rooms.get(room.id)?.currentSummaryVersionId).toBe('sum-1')
  })

  test('挂不存在的工作区被外键拒绝', () => {
    const repos = createRepositories(handle.db)
    expect(() =>
      repos.rooms.create({
        workspaceId: 'no-such-workspace',
        title: 'x',
        mode: 'free',
        createdBy: 'local',
      }),
    ).toThrow(ForeignKeyViolationError)
  })
})

describe('MessageRepository', () => {
  function makeRoom(repos: ReturnType<typeof createRepositories>) {
    const ws = repos.workspaces.create({ name: '本地' })
    return repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'free', createdBy: 'local' })
  }

  function post(
    repos: ReturnType<typeof createRepositories>,
    roomId: string,
    text: string,
    extra: { status?: 'streaming' | 'done' } = {},
  ) {
    return repos.messages.create({
      roomId,
      senderKind: 'human',
      senderId: 'local',
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text }),
      status: extra.status ?? 'done',
      searchText: text,
    })
  }

  test('写入即建 FTS；引用随消息同事务落库', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const first = post(repos, room.id, '首条：讨论接口延迟')
    const second = repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: 'local',
      type: 'quote',
      payloadJson: JSON.stringify({
        type: 'quote',
        text: '回应延迟',
        refs: [{ messageId: first.id, excerpt: '首条' }],
      }),
      status: 'done',
      searchText: '回应延迟',
      refs: [{ refMessageId: first.id, excerpt: '首条' }],
    })

    const hits = searchRoomMessages(handle.raw, room.id, '延迟')
    expect(hits.map((h) => h.messageId).sort()).toEqual([first.id, second.id].sort())
    const refRow = handle.raw
      .query('SELECT ref_message_id AS refId, excerpt FROM message_refs WHERE message_id = ?1')
      .get(second.id) as { refId: string; excerpt: string }
    expect(refRow).toMatchObject({ refId: first.id, excerpt: '首条' })
  })

  test('最近一页与游标翻页正序，页满才给 nextBefore', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const a = post(repos, room.id, '甲')
    const b = post(repos, room.id, '乙')
    const c = post(repos, room.id, '丙')

    expect(repos.messages.listLatest(room.id, 10).map((m) => m.id)).toEqual([a.id, b.id, c.id])
    const page = repos.messages.listLatest(room.id, 2)
    expect(page.map((m) => m.id)).toEqual([b.id, c.id])
    const older = repos.messages.listBefore(room.id, page[0]!.id, 2)
    expect(older.map((m) => m.id)).toEqual([a.id])
    expect(repos.messages.listBefore(room.id, 'no-such', 2)).toEqual([])
  })

  test('旁观批注：不进时间线与线程，独立查询按插入序正序', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const a = post(repos, room.id, '主讨论一')
    const comment = (text: string, at: number) =>
      repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: 'local',
        type: 'comment',
        payloadJson: JSON.stringify({ type: 'comment', text, authorName: '旁观者' }),
        status: 'done',
        searchText: null,
        createdAt: new Date(at),
      })
    const c1 = comment('旁注一', 1_000)
    const b = post(repos, room.id, '主讨论二')
    const c2 = comment('旁注二', 2_000)

    // 时间线与翻页都看不到批注
    expect(repos.messages.listLatest(room.id, 10).map((m) => m.id)).toEqual([a.id, b.id])
    expect(repos.messages.listBefore(room.id, b.id, 10).map((m) => m.id)).toEqual([a.id])
    expect(repos.messages.listThread(room.id, a.id, 10)).toEqual([])

    // 批注查询：正序、可截断、可限条数
    expect(repos.messages.listComments(room.id, 10).map((m) => m.id)).toEqual([c1.id, c2.id])
    expect(repos.messages.listComments(room.id, 1).map((m) => m.id)).toEqual([c2.id])
    expect(repos.messages.listComments(room.id, 10, 1_500).map((m) => m.id)).toEqual([c1.id])
    // 批注不建 FTS，不会被讨论检索命中
    expect(searchRoomMessages(handle.raw, room.id, '旁注')).toHaveLength(0)
  })

  test('流式窗口落盘推进正文与 FTS；finish 结清状态与用量', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const m = post(repos, room.id, '半截', { status: 'streaming' })
    repos.messages.persistContent(m.id, JSON.stringify({ type: 'text', text: '半截已成稿' }), '半截已成稿')
    expect(searchRoomMessages(handle.raw, room.id, '成稿')).toHaveLength(1)
    const done = repos.messages.finish(m.id, {
      status: 'done',
      tokensIn: 11,
      tokensOut: 7,
      cost: 0.02,
      costEstimated: true,
    })
    expect(done).toMatchObject({ status: 'done', tokensIn: 11, tokensOut: 7, cost: 0.02 })
  })

  test('重启恢复：streaming 一律复位 aborted 并回报房间', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    post(repos, room.id, '完成的')
    const stuck = post(repos, room.id, '中断的', { status: 'streaming' })

    const reset = repos.messages.resetStreamingOnBoot()
    expect(reset).toEqual([{ id: stuck.id, roomId: room.id }])
    expect(repos.messages.get(stuck.id)?.status).toBe('aborted')
    // 幂等：再次执行没有残留
    expect(repos.messages.resetStreamingOnBoot()).toEqual([])
  })

  test('线程：listThread 正序取回复，threadCounts 按根聚合且隔离房间', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const other = makeRoom(repos)
    const root = post(repos, room.id, '根消息')
    const r1 = repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: 'local',
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text: '回复一' }),
      status: 'done',
      threadRootId: root.id,
      replyToId: root.id,
      searchText: '回复一',
    })
    const r2 = repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: 'local',
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text: '回复二' }),
      status: 'done',
      threadRootId: root.id,
      replyToId: r1.id,
      searchText: '回复二',
    })
    // 别的房间的同根 id 回复（脏数据防御，正常 FK 房间隔离下不会出现）
    post(repos, other.id, '别处')

    expect(repos.messages.listThread(room.id, root.id, 50).map((m) => m.id)).toEqual([
      r1.id,
      r2.id,
    ])
    expect(repos.messages.threadCounts(room.id)).toEqual({ [root.id]: 2 })
    expect(repos.messages.threadCounts(other.id)).toEqual({})
  })

  test('setPayloadWithRefs：载荷转 quote、整组替换 refs 并重建 FTS', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const a = post(repos, room.id, '被引原文：数据库选型')
    const b = post(repos, room.id, '另一条')
    const ai = repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: 'local',
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text: '我的结论' }),
      status: 'done',
      searchText: '我的结论',
    })

    repos.messages.setPayloadWithRefs(
      ai.id,
      JSON.stringify({ type: 'quote', text: '我的结论', refs: [{ kind: 'human', messageId: a.id, excerpt: '被引原文' }] }),
      '我的结论',
      [{ refMessageId: a.id, excerpt: '被引原文' }],
    )
    expect(repos.messages.get(ai.id)?.type).toBe('quote')

    // 整组替换：旧引用消失、新引用落库
    repos.messages.setPayloadWithRefs(
      ai.id,
      JSON.stringify({ type: 'quote', text: '改引另一条', refs: [{ kind: 'human', messageId: b.id, excerpt: '另一条' }] }),
      '改引另一条',
      [{ refMessageId: b.id, excerpt: '另一条' }],
    )
    const rows = handle.raw
      .query('SELECT ref_message_id AS refId FROM message_refs WHERE message_id = ?1')
      .all(ai.id) as Array<{ refId: string }>
    expect(rows).toEqual([{ refId: b.id }])
    const hits = searchRoomMessages(handle.raw, room.id, '改引')
    expect(hits.map((h) => h.messageId)).toEqual([ai.id])
  })

  test('钉住：setPinned 翻转；listPinned 只收 done 的真人/分身发言并按时间正序', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const a = post(repos, room.id, '关键数字：QPS 上限 800')
    const b = post(repos, room.id, '普通发言')
    const streaming = post(repos, room.id, '流式中', { status: 'streaming' })
    repos.messages.setPinned(a.id, true)
    repos.messages.setPinned(b.id, true)
    repos.messages.setPinned(streaming.id, true)

    // 系统事件即使被误钉也不进上下文钉住集合
    const sys = repos.messages.create({
      roomId: room.id,
      senderKind: 'system',
      senderId: null,
      type: 'system',
      payloadJson: JSON.stringify({ type: 'system', text: '会议开始' }),
      status: 'done',
      searchText: '',
    })
    repos.messages.setPinned(sys.id, true)

    const pinned = repos.messages.listPinned(room.id)
    expect(pinned.map((m) => m.id)).toEqual([a.id, b.id])

    repos.messages.setPinned(b.id, false)
    expect(repos.messages.listPinned(room.id).map((m) => m.id)).toEqual([a.id])
    expect(repos.messages.get(a.id)?.pinned).toBe(true)
  })
})

describe('RoomMemberRepository', () => {
  test('入座/在席列表/在线标记；退席后默认列表隐藏', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '本地' })
    const cfg = makeOllamaConfig(repos, ws.id)
    const persona = repos.personas.create({
      workspaceId: ws.id,
      modelConfigId: cfg.id,
      name: '点点',
    })
    const room = repos.rooms.create({
      workspaceId: ws.id,
      title: '室',
      mode: 'free',
      createdBy: 'local',
    })

    const seat = repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: '点点',
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    expect(repos.roomMembers.listByRoom(room.id)).toHaveLength(1)
    expect(repos.roomMembers.findActiveByPersona(room.id, persona.id)?.id).toBe(seat.id)
    // 分身发言费用归属其模型配置（房主 key）
    expect(repos.roomMembers.findActiveByPersona(room.id, persona.id)?.costOwnerRef).toBe(cfg.id)
    expect(repos.roomMembers.setOnline(seat.id, true)?.online).toBe(true)

    handle.raw
      .query('UPDATE room_members SET left_at = ?1 WHERE id = ?2')
      .run(Date.now(), seat.id)
    expect(repos.roomMembers.listByRoom(room.id)).toHaveLength(0)
    expect(repos.roomMembers.listByRoom(room.id, { includeLeft: true })).toHaveLength(1)
    expect(repos.roomMembers.findActiveByPersona(room.id, persona.id)).toBeNull()
  })

  test('挂不存在的房间被外键拒绝', () => {
    const repos = createRepositories(handle.db)
    expect(() =>
      repos.roomMembers.create({
        roomId: 'nope',
        memberKind: 'human',
        displayName: 'x',
        costOwnerKind: 'config',
        costOwnerRef: '',
      }),
    ).toThrow(ForeignKeyViolationError)
  })
})

describe('EventLogRepository', () => {
  function makeRoom(repos: ReturnType<typeof createRepositories>) {
    const ws = repos.workspaces.create({ name: '本地' })
    return repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })
  }

  test('append 落载荷 JSON；listByRoom 按 rowid 正序并支持 afterRowid 增量', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const other = makeRoom(repos)

    const e1 = repos.eventLogs.append({
      roomId: room.id,
      kind: 'member.join',
      payload: { memberId: 'm1', displayName: '甲' },
      at: new Date(1000),
    })
    const e2 = repos.eventLogs.append({
      roomId: room.id,
      kind: 'member.leave',
      payload: { memberId: 'm1', displayName: '甲' },
      at: new Date(2000),
    })
    repos.eventLogs.append({ roomId: other.id, kind: 'member.join' })

    const all = repos.eventLogs.listByRoom(room.id)
    expect(all.map((e) => e.kind)).toEqual(['member.join', 'member.leave'])
    const first = all[0]!
    const second = all[1]!
    expect(first.rowid).toBeGreaterThan(0)
    expect(second.rowid).toBeGreaterThan(first.rowid)
    expect(JSON.parse(first.payloadJson).displayName).toBe('甲')

    // 增量：只取 rowid 之后
    expect(
      repos.eventLogs.listByRoom(room.id, { afterRowid: first.rowid }).map((e) => e.id),
    ).toEqual([e2.id])
    expect(e1.id).toBeTruthy()
  })
})

describe('BoardItemRepository', () => {
  function makeRoom(repos: ReturnType<typeof createRepositories>) {
    const ws = repos.workspaces.create({ name: '本地' })
    return repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })
  }

  test('创建/列表默认仅未决定；decide 写时间；退会挂起其名下事项', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)

    const own = repos.boardItems.create({
      roomId: room.id,
      content: '甲负责补数据',
      raisedBy: 'host',
      assigneeKind: 'account',
      assigneeRef: 'm1',
    })
    const inProgress = repos.boardItems.create({
      roomId: room.id,
      content: '甲跟进会议纪要',
      raisedBy: 'host',
      status: 'in_progress',
      assigneeKind: 'account',
      assigneeRef: 'm1',
    })
    const others = repos.boardItems.create({
      roomId: room.id,
      content: '乙的事',
      raisedBy: 'host',
      assigneeKind: 'account',
      assigneeRef: 'm2',
    })
    const seatItem = repos.boardItems.create({
      roomId: room.id,
      content: '主持人席位动作',
      raisedBy: 'host',
      assigneeKind: 'seat_role',
      assigneeRef: 'facilitator',
    })

    // m1 退会：其名下 pending/in_progress 挂起并追加备注；他人与席位事项不动
    const suspended = repos.boardItems.suspendOwnedByLeave(room.id, 'm1', '退会自动挂起')
    expect(suspended.map((i) => i.id).sort()).toEqual([inProgress.id, own.id].sort())
    const refetched = repos.boardItems.get(own.id)!
    expect(refetched.status).toBe('suspended')
    expect(refetched.note).toContain('退会自动挂起')
    expect(repos.boardItems.get(others.id)!.status).toBe('pending')
    expect(repos.boardItems.get(seatItem.id)!.status).toBe('pending')

    // 挂起事项仍在活跃看板中
    const active = repos.boardItems.listByRoom(room.id)
    expect(active).toHaveLength(4)
    expect(active[0]!.raisedAt.getTime()).toBeLessThanOrEqual(active[1]!.raisedAt.getTime())

    // 决定后落 decidedAt，且默认列表排除
    const decided = repos.boardItems.decide(others.id, '已确认')!
    expect(decided.status).toBe('decided')
    expect(decided.decidedAt).toBeInstanceOf(Date)
    expect(decided.note).toBe('已确认')
    expect(repos.boardItems.listByRoom(room.id)).toHaveLength(3)
    expect(repos.boardItems.listByRoom(room.id, { includeDecided: true })).toHaveLength(4)

    // assign 解除指派
    const cleared = repos.boardItems.assign(seatItem.id, null)!
    expect(cleared.assigneeKind).toBeNull()
    expect(cleared.assigneeRef).toBeNull()
  })
})

describe('SummaryVersionRepository', () => {
  function makeRoom(repos: ReturnType<typeof createRepositories>) {
    const ws = repos.workspaces.create({ name: '本地' })
    return repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })
  }

  const body = (facts: string[]) =>
    JSON.stringify({ facts, disagreements: [], openQuestions: [] })

  test('版本号房间内单调；旧版本置 supersededAt；room 指针原子切换', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)

    const v1 = repos.summaryVersions.createVersion({
      roomId: room.id,
      source: 'auto',
      bodyJson: body(['事实一']),
      pinnedIdsJson: JSON.stringify(['m1']),
      createdBy: 'clerk',
    })
    expect(v1.version).toBe(1)
    expect(repos.rooms.get(room.id)?.currentSummaryVersionId).toBe(v1.id)
    expect(repos.summaryVersions.getCurrent(room.id)?.id).toBe(v1.id)

    const v2 = repos.summaryVersions.createVersion({
      roomId: room.id,
      source: 'manual',
      bodyJson: body(['事实一', '事实二']),
      createdBy: 'local',
    })
    expect(v2.version).toBe(2)
    expect(repos.rooms.get(room.id)?.currentSummaryVersionId).toBe(v2.id)
    expect(repos.summaryVersions.get(v1.id)?.supersededAt).toBeInstanceOf(Date)
    expect(repos.summaryVersions.get(v2.id)?.supersededAt).toBeNull()
    expect(JSON.parse(v2.bodyJson).facts).toEqual(['事实一', '事实二'])
    expect(JSON.parse(v1.pinnedIdsJson)).toEqual(['m1'])

    // 历史按版本倒序
    expect(repos.summaryVersions.listByRoom(room.id).map((v) => v.id)).toEqual([v2.id, v1.id])
  })

  test('其他房间版本号独立计数', () => {
    const repos = createRepositories(handle.db)
    const a = makeRoom(repos)
    const b = makeRoom(repos)
    repos.summaryVersions.createVersion({ roomId: a.id, source: 'auto', bodyJson: body([]), createdBy: 'x' })
    const firstB = repos.summaryVersions.createVersion({
      roomId: b.id,
      source: 'auto',
      bodyJson: body([]),
      createdBy: 'x',
    })
    expect(firstB.version).toBe(1)
  })
})

describe('DecisionRepository', () => {
  function makeRoom(repos: ReturnType<typeof createRepositories>) {
    const ws = repos.workspaces.create({ name: '本地' })
    return repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })
  }

  test('草案创建默认 draft + 异议窗口；列表按创建时间倒序', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const expires = new Date(Date.now() + 1000)
    const d1 = repos.decisions.create({
      roomId: room.id,
      body: '草案一',
      status: 'draft',
      windowExpiresAt: expires,
    })
    const d2 = repos.decisions.create({
      roomId: room.id,
      body: '草案二',
      status: 'draft',
      windowExpiresAt: expires,
    })
    expect(repos.decisions.listByRoom(room.id).map((d) => d.id)).toEqual([d2.id, d1.id])
    expect(repos.decisions.get(d1.id)?.status).toBe('draft')
  })

  test('异议按时间正序列出；计数随新增增长；patch 可改状态与签字列', () => {
    const repos = createRepositories(handle.db)
    const room = makeRoom(repos)
    const d = repos.decisions.create({
      roomId: room.id,
      body: '草案',
      status: 'draft',
      windowExpiresAt: new Date(Date.now() + 1000),
    })
    expect(repos.decisions.countObjections(d.id)).toBe(0)
    repos.decisions.addObjection({
      decisionId: d.id,
      raiserKind: 'human',
      raiserId: 'local',
      content: '反对一',
    })
    repos.decisions.addObjection({
      decisionId: d.id,
      raiserKind: 'persona',
      raiserId: 'p1',
      content: '反对二',
    })
    expect(repos.decisions.countObjections(d.id)).toBe(2)
    expect(repos.decisions.listObjections(d.id).map((o) => o.content)).toEqual(['反对一', '反对二'])
    const now = new Date()
    const signed = repos.decisions.patch(d.id, {
      status: 'signed',
      signedBy: 'local',
      signedAt: now,
    })!
    expect(signed.status).toBe('signed')
    expect(signed.signedBy).toBe('local')
    // 异议不随签字消失
    expect(repos.decisions.countObjections(d.id)).toBe(2)
  })

  test('跨房间决议与异议相互隔离', () => {
    const repos = createRepositories(handle.db)
    const a = makeRoom(repos)
    const b = makeRoom(repos)
    const da = repos.decisions.create({ roomId: a.id, body: 'A', status: 'draft' })
    const db = repos.decisions.create({ roomId: b.id, body: 'B', status: 'draft' })
    repos.decisions.addObjection({ decisionId: da.id, raiserKind: 'human', raiserId: 'x', content: 'oa' })
    expect(repos.decisions.listByRoom(a.id).map((d) => d.id)).toEqual([da.id])
    expect(repos.decisions.listByRoom(b.id).map((d) => d.id)).toEqual([db.id])
    expect(repos.decisions.countObjections(db.id)).toBe(0)
  })
})

describe('UserRepository', () => {
  test('账号与资料同 id；用户名唯一；patch 更新角色与状态', () => {
    const repos = createRepositories(handle.db)
    repos.userProfiles.upsert('u1')
    const user = repos.users.create({ id: 'u1', username: 'alice', passwordHash: 'hash' })
    expect(user.orgRole).toBe('member')
    expect(user.status).toBe('active')
    expect(repos.users.get('u1')?.username).toBe('alice')
    expect(repos.users.findByUsername('alice')?.id).toBe('u1')
    expect(repos.users.findByUsername('nobody')).toBeNull()
    expect(repos.users.count()).toBe(1)

    repos.userProfiles.upsert('u2')
    expect(() => repos.users.create({ id: 'u2', username: 'alice' })).toThrow(UniqueViolationError)

    const patched = repos.users.patch('u1', { orgRole: 'admin', status: 'disabled' })
    expect(patched?.orgRole).toBe('admin')
    expect(patched?.status).toBe('disabled')
    expect(repos.users.patch('missing', { orgRole: 'admin' })).toBeNull()
  })

  test('账号必须挂在同名资料行上，缺资料被外键拒绝', () => {
    const repos = createRepositories(handle.db)
    expect(() => repos.users.create({ id: 'ghost', username: 'ghost' })).toThrow(
      ForeignKeyViolationError,
    )
  })
})

describe('SessionRepository', () => {
  function makeAccount(repos: ReturnType<typeof createRepositories>, id = 'u1') {
    repos.userProfiles.upsert(id)
    return repos.users.create({ id, username: id, passwordHash: 'hash' })
  }

  test('账号会话建取/touch/revoke；撤销是软删除，行仍可查', () => {
    const repos = createRepositories(handle.db)
    makeAccount(repos)
    const expires = new Date(Date.now() + 60_000)
    repos.sessions.create({
      id: 'tok-hash',
      kind: 'account',
      userId: 'u1',
      expiresAt: expires,
      lastSeenAt: new Date(0),
      createdAt: new Date(0),
    })
    expect(repos.sessions.get('tok-hash')?.userId).toBe('u1')

    const seen = repos.sessions.touch('tok-hash', new Date(5000))
    expect(seen?.lastSeenAt.getTime()).toBe(5000)

    expect(repos.sessions.revoke('tok-hash', new Date(6000))?.revokedAt?.getTime()).toBe(6000)
    expect(repos.sessions.get('tok-hash')?.revokedAt).toBeInstanceOf(Date)
  })

  test('访客会话绑定房间与席位；revokeAllByUser 只撤销本用户会话', () => {
    const repos = createRepositories(handle.db)
    makeAccount(repos, 'u1')
    makeAccount(repos, 'u2')
    const ws = repos.workspaces.create({ name: '本地' })
    const room = repos.rooms.create({
      workspaceId: ws.id,
      title: '室',
      mode: 'free',
      createdBy: 'u1',
    })
    const seat = repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'human',
      userId: null,
      displayName: '访客',
      isTempVisitor: true,
      costOwnerKind: 'config',
      costOwnerRef: '',
    })
    const expires = new Date(Date.now() + 60_000)
    const base = { expiresAt: expires, lastSeenAt: new Date(0), createdAt: new Date(0) }
    repos.sessions.create({ id: 'v1', kind: 'visitor', roomId: room.id, memberId: seat.id, ...base })
    repos.sessions.create({ id: 'a1', kind: 'account', userId: 'u1', ...base })
    repos.sessions.create({ id: 'a2', kind: 'account', userId: 'u2', ...base })

    expect(repos.sessions.get('v1')?.memberId).toBe(seat.id)
    expect(repos.sessions.revokeAllByUser('u1', new Date(9000))).toBe(1)
    expect(repos.sessions.get('a1')?.revokedAt?.getTime()).toBe(9000)
    expect(repos.sessions.get('a2')?.revokedAt).toBeNull()
    expect(repos.sessions.get('v1')?.revokedAt).toBeNull()
  })
})

describe('InviteLinkRepository', () => {
  test('token 哈希唯一；按房间列出；一次性链接记使用席位；可作废', () => {
    const repos = createRepositories(handle.db)
    const ws = repos.workspaces.create({ name: '本地' })
    const room = repos.rooms.create({
      workspaceId: ws.id,
      title: '室',
      mode: 'free',
      createdBy: 'u1',
    })
    const link = repos.inviteLinks.create({
      roomId: room.id,
      tokenHash: 'hash-a',
      kind: 'one_time',
      createdBy: 'u1',
    })
    expect(repos.inviteLinks.get(link.id)?.expiresAt).toBeNull()
    expect(repos.inviteLinks.findByTokenHash('hash-a')?.id).toBe(link.id)
    expect(repos.inviteLinks.findByTokenHash('nope')).toBeNull()

    expect(() =>
      repos.inviteLinks.create({
        roomId: room.id,
        tokenHash: 'hash-a',
        kind: 'ttl',
        createdBy: 'u1',
      }),
    ).toThrow(UniqueViolationError)

    const ttl = repos.inviteLinks.create({
      roomId: room.id,
      tokenHash: 'hash-b',
      kind: 'ttl',
      expiresAt: new Date(Date.now() + 60_000),
      createdBy: 'u1',
    })
    expect(repos.inviteLinks.listByRoom(room.id).map((l) => l.id)).toEqual([link.id, ttl.id])

    expect(repos.inviteLinks.markUsed(link.id, 'seat-1')?.usedBy).toBe('seat-1')
    expect(repos.inviteLinks.revoke(link.id)?.revokedAt).toBeInstanceOf(Date)
  })

  test('挂不存在的房间被外键拒绝', () => {
    const repos = createRepositories(handle.db)
    expect(() =>
      repos.inviteLinks.create({ roomId: 'nope', tokenHash: 'h', kind: 'ttl', createdBy: 'u1' }),
    ).toThrow(ForeignKeyViolationError)
  })
})

describe('DepartmentRepository', () => {
  test('建树/取子部门/改名排序；同级按 sort_order 正序，挂不存在父被外键拒绝', () => {
    const repos = createRepositories(handle.db)
    const root = repos.departments.create({ name: '研发中心' })
    const back = repos.departments.create({ name: '后端组', parentId: root.id, sortOrder: 1 })
    const front = repos.departments.create({ name: '前端组', parentId: root.id, sortOrder: 2 })
    expect(root.parentId).toBeNull()
    expect(repos.departments.get(root.id)?.name).toBe('研发中心')
    expect(repos.departments.children(null).map((d) => d.id)).toEqual([root.id])
    expect(repos.departments.children(root.id).map((d) => d.id)).toEqual([back.id, front.id])
    expect(repos.departments.list().map((d) => d.id)).toEqual([root.id, back.id, front.id])

    const renamed = repos.departments.patch(front.id, { name: '前端一组', sortOrder: 0 })
    expect(renamed?.name).toBe('前端一组')
    expect(repos.departments.children(root.id).map((d) => d.id)).toEqual([front.id, back.id])
    expect(repos.departments.patch('missing', { name: 'x' })).toBeNull()

    expect(() => repos.departments.create({ name: '野部门', parentId: 'nope' })).toThrow(
      ForeignKeyViolationError,
    )
  })

  test('删除：无引用可删，被账号或子部门引用时被外键拒绝', () => {
    const repos = createRepositories(handle.db)
    const root = repos.departments.create({ name: '研发中心' })
    repos.departments.create({ name: '前端组', parentId: root.id })
    const free = repos.departments.create({ name: '市场部' })
    const holder = repos.departments.create({ name: '财务部' })
    repos.userProfiles.upsert('u1')
    repos.users.create({ id: 'u1', username: 'alice', departmentId: holder.id })

    expect(() => repos.departments.remove(root.id)).toThrow(ForeignKeyViolationError)
    expect(() => repos.departments.remove(holder.id)).toThrow(ForeignKeyViolationError)
    expect(repos.departments.remove(free.id)).toBe(true)
    expect(repos.departments.remove('missing')).toBe(false)
    // 账号改到别的部门后原部门可删
    repos.users.patch('u1', { departmentId: null })
    expect(repos.departments.remove(holder.id)).toBe(true)
  })
})

describe('RoleRepository', () => {
  test('挂/撤角色幂等；权限并集去重且不采信未知权限点', () => {
    const repos = createRepositories(handle.db)
    repos.userProfiles.upsert('u1')
    repos.users.create({ id: 'u1', username: 'alice' })
    const reviewer = repos.roles.create({
      name: '评审员',
      permissionsJson: JSON.stringify(['room.create', 'room.export', 'not-a-permission']),
    })
    const staff = repos.roles.create({
      name: '行政',
      permissionsJson: JSON.stringify(['room.export', 'admin.accounts']),
    })

    expect(repos.roles.assign('u1', reviewer.id)).toBe(true)
    expect(repos.roles.assign('u1', reviewer.id)).toBe(false)
    repos.roles.assign('u1', staff.id)
    expect(repos.roles.listByUser('u1').map((r) => r.id).sort()).toEqual(
      [reviewer.id, staff.id].sort(),
    )
    expect(repos.roles.permissionsOfUser('u1').sort()).toEqual([
      'admin.accounts',
      'room.create',
      'room.export',
    ])
    expect(repos.roles.findByName('行政')?.id).toBe(staff.id)
    expect(() => repos.roles.create({ name: '行政' })).toThrow(UniqueViolationError)

    expect(repos.roles.revoke('u1', reviewer.id)).toBe(true)
    expect(repos.roles.revoke('u1', reviewer.id)).toBe(false)
    expect(repos.roles.permissionsOfUser('u1').sort()).toEqual(['admin.accounts', 'room.export'])
  })

  test('内置角色幂等补齐且不可删除；自定义角色可删；账号删除级联清绑定', () => {
    const repos = createRepositories(handle.db)
    repos.roles.ensureBuiltinRoles()
    repos.roles.ensureBuiltinRoles()
    const admin = repos.roles.findByName('admin')!
    const member = repos.roles.findByName('member')!
    expect(repos.roles.list()).toHaveLength(2)
    expect(admin.isBuiltin).toBe(true)
    expect(JSON.parse(member.permissionsJson)).toEqual([
      'room.create',
      'room.invite',
      'room.export',
      'workspace.models',
      'workspace.personas',
      'workspace.skills',
      'workspace.mcp',
    ])
    expect(repos.roles.remove(admin.id)).toBe(false)
    expect(repos.roles.remove('missing')).toBe(false)

    const custom = repos.roles.create({ name: '临时' })
    expect(repos.roles.remove(custom.id)).toBe(true)

    repos.userProfiles.upsert('u1')
    repos.users.create({ id: 'u1', username: 'alice' })
    repos.roles.assign('u1', member.id)
    handle.raw.query('DELETE FROM users WHERE id = ?1').run('u1')
    expect(repos.roles.listByUser('u1')).toEqual([])
  })
})

describe('SystemSettingRepository', () => {
  test('缺键回落默认值；写入生效可覆盖；非法值拒写且不动已存值', () => {
    const repos = createRepositories(handle.db)
    expect(repos.systemSettings.get('registration.selfServeEnabled')).toBe(false)
    expect(repos.systemSettings.get('invite.defaultTtlMinutes')).toBe(1440)
    expect(repos.systemSettings.get('session.accountTtlDays')).toBe(30)
    expect(repos.systemSettings.get('room.defaults')).toEqual({
      budgetTokens: null,
      budgetCost: null,
      maxRounds: null,
    })
    expect(repos.systemSettings.list()).toHaveLength(0)

    expect(repos.systemSettings.set('registration.selfServeEnabled', true)?.key).toBe(
      'registration.selfServeEnabled',
    )
    expect(repos.systemSettings.get('registration.selfServeEnabled')).toBe(true)
    repos.systemSettings.set('invite.defaultTtlMinutes', 60)
    repos.systemSettings.set('invite.defaultTtlMinutes', 30)
    expect(repos.systemSettings.list()).toHaveLength(2)
    expect(repos.systemSettings.get('invite.defaultTtlMinutes')).toBe(30)

    // 越界 / 类型不符 / 缺键一律拒写
    expect(repos.systemSettings.set('invite.defaultTtlMinutes', 1)).toBeNull()
    expect(repos.systemSettings.set('session.accountTtlDays', 0)).toBeNull()
    expect(repos.systemSettings.set('room.defaults', { budgetTokens: 'x' })).toBeNull()
    expect(repos.systemSettings.get('invite.defaultTtlMinutes')).toBe(30)

    expect(repos.systemSettings.remove('invite.defaultTtlMinutes')).toBe(true)
    expect(repos.systemSettings.remove('invite.defaultTtlMinutes')).toBe(false)
    expect(repos.systemSettings.get('invite.defaultTtlMinutes')).toBe(1440)
  })

  test('snapshot 汇总全部键；库中值损坏时该键回落默认且不影响其他键', () => {
    const repos = createRepositories(handle.db)
    repos.systemSettings.set('session.accountTtlDays', 15)
    handle.raw
      .query('UPDATE system_settings SET value_json = ?1 WHERE key = ?2')
      .run('{坏 JSON', 'session.accountTtlDays')

    expect(repos.systemSettings.get('session.accountTtlDays')).toBe(30)
    expect(repos.systemSettings.snapshot()).toEqual({
      'registration.selfServeEnabled': false,
      'invite.defaultTtlMinutes': 1440,
      'session.accountTtlDays': 30,
      'room.defaults': { budgetTokens: null, budgetCost: null, maxRounds: null },
      'server.port': 45321,
      'skills.defaultsSeeded': false,
    })
  })
})

function makeOllamaConfig(
  repos: ReturnType<typeof createRepositories>,
  workspaceId: string,
) {
  return repos.modelConfigs.create({
    workspaceId,
    name: `cfg-${randomUUID().slice(0, 8)}`,
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'm',
  })
}
