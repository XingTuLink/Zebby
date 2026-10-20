import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { SESSION_TTL_MS, hashPassword, hashSessionToken, newSessionToken } from '../src/auth/session.js'
import { sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-roompw-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const app = createApp({
    repos,
    cipher,
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    roomFilesDir: join(tmpdir(), `files-${randomUUID()}`),
  })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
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
})

function seedUser(repos: Repositories, id: string, orgRole: 'admin' | 'member' = 'member'): void {
  repos.userProfiles.upsert(id, { displayName: id })
  repos.users.create({
    id,
    username: id,
    passwordHash: null,
    orgRole,
    status: 'active',
    departmentId: null,
    createdAt: new Date(),
  })
}

/** 落一条账号会话并回 cookie 头；同一账号可多次调用以拿到互不相通的两个会话 */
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

/** 全组织可见的无归属房；passwordHash 非空即为已设入口口令 */
async function seedRoom(
  repos: Repositories,
  roomId: string,
  hostId: string,
  password?: string,
): Promise<void> {
  repos.rooms.create({
    id: roomId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: `房间-${roomId}`,
    mode: 'free',
    departmentId: null,
    createdBy: hostId,
    passwordHash: password ? await hashPassword(password) : null,
  })
}

/** 绑定到指定房间的访客会话 */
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

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('房间入口口令', () => {
  test('未设密码时非房主账号可正常进入', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    const cookie = issueAccountCookie(repos, 'other')
    await seedRoom(repos, 'r1', 'host')

    const res = await app.request('/api/rooms/r1', { headers: { cookie } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).room.passwordSet).toBe(false)
  })

  test('已设密码：非房主 403，房主豁免', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    await seedRoom(repos, 'r1', 'host', 's3cret-pass')

    const other = await app.request('/api/rooms/r1', {
      headers: { cookie: issueAccountCookie(repos, 'other') },
    })
    expect(other.status).toBe(403)
    expect(((await other.json()) as any).error.messageKey).toBe('room.passwordRequired')

    const host = await app.request('/api/rooms/r1', {
      headers: { cookie: issueAccountCookie(repos, 'host') },
    })
    expect(host.status).toBe(200)
    expect(((await host.json()) as any).room.passwordSet).toBe(true)
  })

  test('验密通过后记在会话上，后续请求放行', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    await seedRoom(repos, 'r1', 'host', 's3cret-pass')
    const cookie = issueAccountCookie(repos, 'other')

    const bad = await app.request('/api/rooms/r1/password/verify', {
      ...jsonInit('POST', { password: 'wrong-pass' }),
      headers: { 'content-type': 'application/json', cookie },
    })
    expect(bad.status).toBe(403)
    expect(((await bad.json()) as any).error.messageKey).toBe('room.passwordInvalid')

    const ok = await app.request('/api/rooms/r1/password/verify', {
      ...jsonInit('POST', { password: 's3cret-pass' }),
      headers: { 'content-type': 'application/json', cookie },
    })
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as any).room.id).toBe('r1')

    const after = await app.request('/api/rooms/r1', { headers: { cookie } })
    expect(after.status).toBe(200)
  })

  test('解锁按会话记忆：另一会话仍需口令', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    await seedRoom(repos, 'r1', 'host', 's3cret-pass')
    const cookieA = issueAccountCookie(repos, 'other')
    const cookieB = issueAccountCookie(repos, 'other')

    await app.request('/api/rooms/r1/password/verify', {
      ...jsonInit('POST', { password: 's3cret-pass' }),
      headers: { 'content-type': 'application/json', cookie: cookieA },
    })
    expect((await app.request('/api/rooms/r1', { headers: { cookie: cookieA } })).status).toBe(200)
    expect((await app.request('/api/rooms/r1', { headers: { cookie: cookieB } })).status).toBe(403)
  })

  test('访客凭会话进场不受口令影响，且不能调用验密端点', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    await seedRoom(repos, 'r1', 'host', 's3cret-pass')
    const visitor = seedVisitorCookie(repos, 'r1')

    const res = await app.request('/api/rooms/r1', { headers: { cookie: visitor } })
    expect(res.status).toBe(200)

    const verify = await app.request('/api/rooms/r1/password/verify', {
      ...jsonInit('POST', { password: 's3cret-pass' }),
      headers: { 'content-type': 'application/json', cookie: visitor },
    })
    expect(verify.status).toBe(403)
  })

  test('房主改密后此前解锁立即失效，需用新口令重新解锁', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    await seedRoom(repos, 'r1', 'host', 'old-pass-1')
    const hostCookie = issueAccountCookie(repos, 'host')
    const otherCookie = issueAccountCookie(repos, 'other')

    await app.request('/api/rooms/r1/password/verify', {
      ...jsonInit('POST', { password: 'old-pass-1' }),
      headers: { 'content-type': 'application/json', cookie: otherCookie },
    })
    expect((await app.request('/api/rooms/r1', { headers: { cookie: otherCookie } })).status).toBe(200)

    const patched = await app.request('/api/rooms/r1', {
      ...jsonInit('PATCH', { password: 'new-pass-2' }),
      headers: { 'content-type': 'application/json', cookie: hostCookie },
    })
    expect(patched.status).toBe(200)

    expect((await app.request('/api/rooms/r1', { headers: { cookie: otherCookie } })).status).toBe(403)

    const re = await app.request('/api/rooms/r1/password/verify', {
      ...jsonInit('POST', { password: 'new-pass-2' }),
      headers: { 'content-type': 'application/json', cookie: otherCookie },
    })
    expect(re.status).toBe(200)
  })

  test('房主清除密码后放行；口令明文不出现在任何响应中', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    await seedRoom(repos, 'r1', 'host', 's3cret-pass')
    const hostCookie = issueAccountCookie(repos, 'host')
    const otherCookie = issueAccountCookie(repos, 'other')

    const listed = await app.request('/api/rooms', { headers: { cookie: otherCookie } })
    expect(JSON.stringify(await listed.json())).not.toContain('s3cret-pass')

    const patched = await app.request('/api/rooms/r1', {
      ...jsonInit('PATCH', { password: null }),
      headers: { 'content-type': 'application/json', cookie: hostCookie },
    })
    expect(patched.status).toBe(200)
    expect(((await patched.json()) as any).room.passwordSet).toBe(false)
    expect((await app.request('/api/rooms/r1', { headers: { cookie: otherCookie } })).status).toBe(200)
  })

  test('建房可带口令，响应只暴露有无；过短口令被拒', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host', 'admin')
    const hostCookie = issueAccountCookie(repos, 'host')

    const created = await app.request('/api/rooms', {
      ...jsonInit('POST', { title: '加密房', mode: 'free', personaIds: [], password: 'room-pass-8' }),
      headers: { 'content-type': 'application/json', cookie: hostCookie },
    })
    expect(created.status).toBe(201)
    const body = (await created.json()) as { room: { id: string; passwordSet: boolean } }
    expect(body.room.passwordSet).toBe(true)
    expect(JSON.stringify(body)).not.toContain('room-pass-8')

    const tooShort = await app.request('/api/rooms', {
      ...jsonInit('POST', { title: '短口令房', mode: 'free', personaIds: [], password: 'short' }),
      headers: { 'content-type': 'application/json', cookie: hostCookie },
    })
    expect(tooShort.status).toBe(400)
  })
})
