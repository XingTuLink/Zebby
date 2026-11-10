import { afterEach, describe, expect, test } from 'bun:test'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { SESSION_TTL_MS, hashSessionToken, newSessionToken } from '../src/auth/session.js'
import { seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
let filesDir = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-explorer-api-${randomUUID()}.db`)
  filesDir = join(tmpdir(), `zebby-explorer-files-${randomUUID()}`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const app = createApp({
    repos,
    cipher: createCipher(Buffer.from('k'.repeat(32))),
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    roomFilesDir: filesDir,
  })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
  repos.rooms.create({
    id: 'room-1',
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: '房间-1',
    mode: 'free',
    departmentId: null,
    createdBy: 'local',
  })
  return { app, repos }
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
  if (filesDir) {
    try {
      rmSync(assertSafeRemovalPath(filesDir), { recursive: true, force: true })
    } catch {
      // 同上
    }
  }
})

const jsonHeaders = (cookie: string) => ({ cookie, 'content-type': 'application/json' })

describe('房间文件资源管理器 API', () => {
  test('目录树、新建、保存、复制、重命名与删除', async () => {
    const { app, repos } = setup()
    const token = seedAccountSession(repos, 'local')
    const cookie = sessionCookieHeader(token)

    const tree = await app.request('/api/rooms/room-1/files', { headers: { cookie } })
    expect(tree.status).toBe(200)
    const list = (await tree.json()) as {
      entries: { type: string }[]
      mode: string
      rootPath?: string
    }
    expect(list.mode).toBe('managed')
    // 账号会话下发绝对根路径，供桌面端「在文件资源管理器中显示」
    expect(list.rootPath).toBe(join(filesDir, 'room-1'))
    // 工作区初始化会创建产物目录；初始状态没有任何文件
    expect(list.entries.filter((entry) => entry.type === 'file')).toEqual([])

    const created = await app.request('/api/rooms/room-1/files/create', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ path: 'notes.md', type: 'file' }),
    })
    expect(created.status).toBe(201)

    const saved = await app.request('/api/rooms/room-1/files/text', {
      method: 'PUT',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ path: 'notes.md', content: '# hello\n' }),
    })
    expect(saved.status).toBe(200)

    const read = await app.request('/api/rooms/room-1/files/text?path=notes.md', {
      headers: { cookie },
    })
    expect(read.status).toBe(200)
    expect((await read.json()) as { text: string }).toMatchObject({ text: '# hello\n' })

    const copied = await app.request('/api/rooms/room-1/files/copy', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ from: 'notes.md', to: 'notes.copy.md' }),
    })
    expect(copied.status).toBe(200)

    const renamed = await app.request('/api/rooms/room-1/files/rename', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ from: 'notes.copy.md', to: 'docs/notes.md' }),
    })
    expect(renamed.status).toBe(200)

    const removed = await app.request('/api/rooms/room-1/files?path=notes.md', {
      method: 'DELETE',
      headers: { cookie },
    })
    expect(removed.status).toBe(204)

    const after = (await (
      await app.request('/api/rooms/room-1/files', { headers: { cookie } })
    ).json()) as { entries: { path: string }[] }
    expect(after.entries.map((entry) => entry.path).sort()).toEqual([
      'docs',
      'docs/notes.md',
      '工具产物',
    ])
  })

  test('访客可看不可写；私有目录与越界拒绝', async () => {
    const { app, repos } = setup()
    const token = seedAccountSession(repos, 'host')
    const cookie = sessionCookieHeader(token)

    // 先放一个真实文件，验证树能映射到磁盘
    mkdirSync(join(filesDir, 'room-1'), { recursive: true })
    writeFileSync(join(filesDir, 'room-1', 'two-pages.html'), '<p>ok</p>')

    const member = repos.roomMembers.create({
      roomId: 'room-1',
      memberKind: 'human',
      personaId: null,
      userId: null,
      displayName: '访客',
      seatRole: null,
      isTempVisitor: true,
      online: false,
      costOwnerKind: 'config',
      costOwnerRef: '',
    })
    const visitorToken = newSessionToken()
    const now = new Date()
    repos.sessions.create({
      id: hashSessionToken(visitorToken),
      kind: 'visitor',
      userId: null,
      roomId: 'room-1',
      memberId: member.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      revokedAt: null,
    })
    const visitorCookie = sessionCookieHeader(visitorToken)

    const visitorTree = await app.request('/api/rooms/room-1/files', {
      headers: { cookie: visitorCookie },
    })
    expect(visitorTree.status).toBe(200)
    const payload = (await visitorTree.json()) as {
      rootLabel: string
      rootPath?: string
      entries: { path: string }[]
    }
    expect(payload.rootLabel).toBe('')
    // 访客不暴露宿主绝对路径
    expect(payload.rootPath).toBeUndefined()
    expect(payload.entries.some((entry) => entry.path === 'two-pages.html')).toBe(true)

    const visitorCreate = await app.request('/api/rooms/room-1/files/create', {
      method: 'POST',
      headers: jsonHeaders(visitorCookie),
      body: JSON.stringify({ path: 'x.txt', type: 'file' }),
    })
    expect(visitorCreate.status).toBe(403)
    expect(existsSync(join(filesDir, 'room-1', 'x.txt'))).toBe(false)

    const privateCreate = await app.request('/api/rooms/room-1/files/create', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ path: '.work/x.txt', type: 'file' }),
    })
    expect(privateCreate.status).toBe(400)

    const escapeCreate = await app.request('/api/rooms/room-1/files/create', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ path: '../x.txt', type: 'file' }),
    })
    expect(escapeCreate.status).toBe(400)
  })
})
