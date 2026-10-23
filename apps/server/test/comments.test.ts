import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp } from '../src/app.js'
import { ensureDefaults, DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { SESSION_TTL_MS, hashSessionToken, newSessionToken } from '../src/auth/session.js'
import type { RoomSessionManager } from '../src/session/room-session.js'
import { sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
const emitted: Array<{ event: string; payload: any }> = []

/** 只关心事件名的会话管理器桩：证明批注路由会向房间广播 */
function stubManager(): RoomSessionManager {
  return {
    get: () => ({ roomId: 'stub' }),
    sink: () => ({
      emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
    }),
  } as unknown as RoomSessionManager
}

function setup(): { app: ReturnType<typeof createApp>; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-comment-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const app = createApp({
    repos,
    cipher,
    avatarsDir: tmpdir(),
    roomFilesDir: join(tmpdir(), `files-${randomUUID()}`),
    manager: stubManager(),
  })
  ensureDefaults(repos)
  return { app, repos }
}

afterEach(() => {
  opened?.close()
  opened = null
  emitted.length = 0
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
})

function seedUser(repos: Repositories, id: string): void {
  repos.userProfiles.upsert(id, { displayName: id })
  repos.users.create({
    id,
    username: id,
    passwordHash: null,
    orgRole: 'member',
    status: 'active',
    departmentId: null,
    createdAt: new Date(),
  })
}

function issueAccountCookie(repos: Repositories, userId: string): string {
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'account',
    userId,
    roomId: null,
    memberId: null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return sessionCookieHeader(token)
}

function seedRoom(
  repos: Repositories,
  id: string,
  hostId: string,
  mode: 'free' | 'meeting' = 'meeting',
  status: 'open' | 'closed' = 'open',
): void {
  const ws = repos.workspaces.get(DEFAULT_WORKSPACE_ID) ?? repos.workspaces.create({ name: '本地' })
  repos.rooms.create({
    id,
    workspaceId: ws.id,
    title: `房间-${id}`,
    mode,
    departmentId: null,
    createdBy: hostId,
    status,
  })
}

/** 绑定到指定房间的访客会话与席位 */
function seedVisitorCookie(repos: Repositories, roomId: string): string {
  const member = repos.roomMembers.create({
    roomId,
    memberKind: 'human',
    personaId: null,
    userId: null,
    displayName: '访客甲',
    seatRole: null,
    isTempVisitor: true,
    online: false,
    costOwnerKind: 'config',
    costOwnerRef: '',
  })
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'visitor',
    userId: null,
    roomId,
    memberId: member.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return sessionCookieHeader(token)
}

const postJson = (cookie: string, body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify(body),
})

describe('旁观批注', () => {
  test('议事模式：房主可批注，落库带作者名并广播，不进时间线', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedRoom(repos, 'r1', 'host')
    const cookie = issueAccountCookie(repos, 'host')

    const res = await app.request('/api/rooms/r1/comments', postJson(cookie, { text: ' 补充一个背景 ' }))
    expect(res.status).toBe(201)
    const dto = (await res.json()) as any
    expect(dto.type).toBe('comment')
    expect(dto.payload).toEqual({ type: 'comment', text: '补充一个背景', authorName: 'host' })

    // 批注不进主时间线，只在独立查询里
    expect(repos.messages.listLatest('r1', 20)).toEqual([])
    expect(repos.messages.listComments('r1', 20).map((m) => m.id)).toEqual([dto.id])

    // 广播事件带同一条批注
    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.event).toBe('comment.created')
    expect(emitted[0]!.payload.comment.id).toBe(dto.id)
  })

  test('议事模式：在席访客可批注且作者名取席位名', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedRoom(repos, 'r1', 'host')
    const cookie = seedVisitorCookie(repos, 'r1')

    const res = await app.request('/api/rooms/r1/comments', postJson(cookie, { text: '访客旁注' }))
    expect(res.status).toBe(201)
    const dto = (await res.json()) as any
    expect(dto.payload.authorName).toBe('访客甲')
    expect(dto.senderKind).toBe('human')
  })

  test('自由模式拒绝批注', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedRoom(repos, 'r1', 'host', 'free')
    const res = await app.request(
      '/api/rooms/r1/comments',
      postJson(issueAccountCookie(repos, 'host'), { text: '不该收' }),
    )
    expect(res.status).toBe(409)
    expect(((await res.json()) as any).error.messageKey).toBe('room.commentMeetingOnly')
    expect(repos.messages.listComments('r1', 10)).toEqual([])
  })

  test('房间已散拒绝批注', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedRoom(repos, 'r1', 'host', 'meeting', 'closed')
    const res = await app.request(
      '/api/rooms/r1/comments',
      postJson(issueAccountCookie(repos, 'host'), { text: '散会后' }),
    )
    expect(res.status).toBe(409)
    expect(((await res.json()) as any).error.messageKey).toBe('room.notOpen')
  })

  test('不在席账号 403，空正文 400', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    seedRoom(repos, 'r1', 'host')

    const outsider = await app.request(
      '/api/rooms/r1/comments',
      postJson(issueAccountCookie(repos, 'other'), { text: '路过' }),
    )
    expect(outsider.status).toBe(403)

    const blank = await app.request(
      '/api/rooms/r1/comments',
      postJson(issueAccountCookie(repos, 'host'), { text: '   ' }),
    )
    expect(blank.status).toBe(400)
  })
})
