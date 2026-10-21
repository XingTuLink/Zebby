import { describe, expect, test, afterEach } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import {
  deriveAiWriteTarget,
  isValidAiWriteFileName,
  isValidAiWriteName,
  persistAiDocument,
  prepareAiWritePath,
} from '../src/domain/ai-write.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
let filesDir = ''

function setup(): Repositories {
  dbPath = join(tmpdir(), `zebby-aiwrite-${randomUUID()}.db`)
  filesDir = join(tmpdir(), `zebby-aiwrite-files-${randomUUID()}`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  repos.userProfiles.upsert('host', { displayName: 'host' })
  repos.users.create({
    id: 'host',
    username: 'host',
    passwordHash: null,
    orgRole: 'member',
    status: 'active',
    departmentId: null,
    createdAt: new Date(),
  })
  return repos
}

/** 仅校验路径的用例不建库，但必须给 filesDir 一个真实临时目录 */
function useTempFiles(): void {
  filesDir = join(tmpdir(), `zebby-aiwrite-files-${randomUUID()}`)
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    if (!dbPath) break
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
  dbPath = ''
  // 空路径会让 rmSync 删除当前工作目录，必须显式跳过
  if (filesDir) {
    try {
      rmSync(filesDir, { recursive: true, force: true })
    } catch {
      // 同上
    }
    filesDir = ''
  }
})

function seedRoom(repos: Repositories, id: string): void {
  repos.rooms.create({
    id,
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: `房间-${id}`,
    mode: 'meeting',
    departmentId: null,
    createdBy: 'host',
  })
}

describe('AI 写作目标校验', () => {
  test('合法目录名与文件名', () => {
    expect(isValidAiWriteName('纪要', 60)).toBe(true)
    expect(isValidAiWriteFileName('讨论.md')).toBe(true)
    expect(isValidAiWriteFileName('v1.2-plan.MD')).toBe(true)
  })

  test('拒绝路径逃逸与非法字符', () => {
    for (const bad of ['..', '.', 'a/b', 'a\\b', 'C:', 'a?b', 'a*b', 'a\u0000b', '  x', 'x. ']) {
      expect(isValidAiWriteName(bad, 60)).toBe(false)
    }
  })

  test('拒绝 Windows 保留名', () => {
    for (const bad of ['CON', 'con', 'LPT1', 'nul']) {
      expect(isValidAiWriteName(bad, 60)).toBe(false)
      expect(isValidAiWriteFileName(`${bad}.md`)).toBe(false)
    }
  })

  test('文件名固定 .md 且主名非空', () => {
    expect(isValidAiWriteFileName('讨论.txt')).toBe(false)
    expect(isValidAiWriteFileName('.md')).toBe(false)
    expect(isValidAiWriteFileName('a.md.exe')).toBe(false)
    expect(isValidAiWriteFileName('a b.md')).toBe(true)
  })

  test('目标路径落在一级子目录内', () => {
    useTempFiles()
    const id = randomUUID()
    const prepared = prepareAiWritePath(filesDir, id, '纪要', '讨论.md')
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.path).toBe(join(filesDir, id, '纪要', '讨论.md'))
  })

  test('同名文件已存在时不覆盖', () => {
    useTempFiles()
    const id = randomUUID()
    const dir = join(filesDir, id, '纪要')
    mkdirSync(dir, { recursive: true })
    const target = join(dir, '讨论.md')
    writeFileSync(target, 'old')
    const prepared = prepareAiWritePath(filesDir, id, '纪要', '讨论.md')
    expect(prepared).toEqual({ ok: false, error: 'file_exists' })
  })
})

describe('AI 文档落盘', () => {
  test('写盘并登记文档、资产与切块索引', () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    const room = repos.rooms.get(roomId)!
    const result = persistAiDocument(repos, filesDir, room, {
      dir: '纪要',
      file: '讨论.md',
      title: '讨论纪要',
      content: '# 讨论纪要\n\n第一段内容。\n\n第二段内容。',
      uploaderId: 'persona-1',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(existsSync(result.path)).toBe(true)
    expect(readFileSync(result.path, 'utf8')).toContain('第一段内容')
    expect(result.doc.title).toBe('讨论纪要')
    expect(result.doc.uploaderId).toBe('persona-1')
    expect(repos.roomDocs.countByRoom(roomId)).toBe(1)
    expect(repos.docChunks.listByDoc(result.doc.id).length).toBeGreaterThan(0)
  })

  test('非法目标直接拒绝，不产生任何文档', () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    const room = repos.rooms.get(roomId)!
    const result = persistAiDocument(repos, filesDir, room, {
      dir: '..',
      file: 'x.md',
      content: '内容',
      uploaderId: 'persona-1',
    })
    expect(result).toEqual({ ok: false, error: 'invalid_target' })
    expect(repos.roomDocs.countByRoom(roomId)).toBe(0)
  })

  test('超出房间文档配额时拒绝', () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    const room = repos.rooms.get(roomId)!
    for (let i = 0; i < 20; i += 1) {
      repos.roomDocs.create({
        id: `doc-${i}`,
        roomId,
        assetId: null,
        title: `文档${i}`,
        mime: 'text/markdown',
        text: '内容',
        uploaderId: 'user-1',
      })
    }
    const result = persistAiDocument(repos, filesDir, room, {
      dir: '纪要',
      file: '讨论.md',
      content: '内容',
      uploaderId: 'persona-1',
    })
    expect(result).toEqual({ ok: false, error: 'doc_limit' })
  })

  test('空正文与超长正文被拒绝', () => {
    const repos = setup()
    const roomId = randomUUID()
    seedRoom(repos, roomId)
    const room = repos.rooms.get(roomId)!
    expect(
      persistAiDocument(repos, filesDir, room, {
        dir: '纪要',
        file: 'a.md',
        content: '   ',
        uploaderId: 'p',
      }),
    ).toEqual({ ok: false, error: 'empty_content' })
    expect(
      persistAiDocument(repos, filesDir, room, {
        dir: '纪要',
        file: 'b.md',
        content: 'x'.repeat(100_001),
        uploaderId: 'p',
      }),
    ).toEqual({ ok: false, error: 'content_too_large' })
  })
})

describe('标题推导目标', () => {
  test('标题中的非法字符被替换成短横', () => {
    const target = deriveAiWriteTarget('部署/回滚: 方案')
    expect(target).not.toBeNull()
    if (!target) return
    expect(target.dir).toBe('部署-回滚- 方案')
    expect(target.file).toBe('部署-回滚- 方案.md')
    expect(target.title).toBe('部署/回滚: 方案')
  })

  test('空白标题返回 null', () => {
    expect(deriveAiWriteTarget('   ')).toBeNull()
    expect(deriveAiWriteTarget('...')).toBeNull()
  })
})
