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
} from '../src/index.js'
import { openTempDatabase, type TempDatabase } from './helpers.js'

let handle: TempDatabase = openTempDatabase()
afterEach(() => {
  handle.close()
  handle = openTempDatabase()
})

describe('迁移与连接惯例', () => {
  test('WAL 与外键 pragma 生效，19 张业务表就位（不含 FTS 虚表与影子表）', () => {
    const mode = handle.raw.query('PRAGMA journal_mode').get() as { journal_mode: string }
    expect(mode.journal_mode.toLowerCase()).toBe('wal')
    const fk = handle.raw.query('PRAGMA foreign_keys').get() as { foreign_keys: number }
    expect(fk.foreign_keys).toBe(1)

    const tables = handle.raw
      .query(
        "SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' AND name NOT LIKE 'messages_fts%'",
      )
      .get() as { c: number }
    expect(tables.c).toBe(19)

    const fts = handle.raw
      .query("SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name = 'messages_fts'")
      .get() as { c: number }
    expect(fts.c).toBe(1)
  })

  test('无待应用迁移时重开不产生备份', () => {
    const backupDir = join(tmpdir(), `zebby-bak-${randomUUID()}`)
    handle.close()
    const reopened = openDatabase({ path: handle.dbPath, backupDir })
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
    const baseline = handle.raw.query('SELECT count(*) AS c FROM __drizzle_migrations').get() as {
      c: number
    }
    handle.close()
    const reopened = openDatabase({
      path: handle.dbPath,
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
