import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { ensureAuthBootstrap, ensureDefaults } from '../src/domain.js'
import { hashSessionToken, newSessionToken } from '../src/auth/session.js'
import { seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-invite-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const app = createApp({ repos, cipher, avatarsDir: join(tmpdir(), `av-${randomUUID()}`) })
  ensureDefaults(repos)
  ensureAuthBootstrap(repos)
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

const jsonHeaders = { 'content-type': 'application/json' }

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}

async function createRoom(app: AppType, cookie: string, title = '圆桌'): Promise<string> {
  const res = await app.request('/api/rooms', {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify({ title, personaIds: [] }),
  })
  const body: any = await res.json()
  return body.room.id
}

/** 直插一条链接（绕过房主流程），用于覆盖预览的各类失效状态 */
function seedLink(
  repos: Repositories,
  roomId: string,
  opts: {
    kind?: 'one_time' | 'ttl'
    expiresAt?: Date | null
    usedBy?: string | null
    revokedAt?: Date | null
  } = {},
): { token: string } {
  const token = newSessionToken()
  repos.inviteLinks.create({
    roomId,
    tokenHash: hashSessionToken(token),
    kind: opts.kind ?? 'ttl',
    expiresAt: opts.expiresAt ?? null,
    usedBy: opts.usedBy ?? null,
    revokedAt: opts.revokedAt ?? null,
    createdBy: 'local',
    createdAt: new Date(),
  })
  return { token }
}

async function preview(app: AppType, token: string): Promise<{ status: number; body: any }> {
  const res = await app.request(`/api/invite/${token}`)
  return { status: res.status, body: await res.json() }
}

async function joinWithInvite(app: AppType, token: string, displayName: string, cookie?: string) {
  return app.request(`/api/invite/${token}/join`, {
    method: 'POST',
    headers: cookie ? { cookie, ...jsonHeaders } : jsonHeaders,
    body: JSON.stringify({ displayName }),
  })
}

describe('邀请链接与访客准入', () => {
  test('房主创建：明文 token 仅创建响应一次；列表与库内均无明文', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const roomId = await createRoom(app, host)

    const created = await app.request(`/api/rooms/${roomId}/invite-links`, {
      method: 'POST',
      headers: { cookie: host, ...jsonHeaders },
      body: JSON.stringify({ kind: 'ttl', ttlMinutes: 60 }),
    })
    expect(created.status).toBe(201)
    const link: any = await created.json()
    expect(link.kind).toBe('ttl')
    expect(link.status).toBe('active')
    expect(typeof link.token).toBe('string')
    expect(link.token.length).toBeGreaterThan(10)
    // 库内只存哈希
    expect(repos.inviteLinks.listByRoom(roomId)[0]!.tokenHash).toBe(hashSessionToken(link.token))

    const list = await app.request(`/api/rooms/${roomId}/invite-links`, { headers: { cookie: host } })
    expect(list.status).toBe(200)
    const listBody: any = await list.json()
    expect(listBody.links).toHaveLength(1)
    expect(listBody.links[0].token).toBeNull()
    expect(JSON.stringify(listBody)).not.toContain(link.token)

    const del = await app.request(`/api/rooms/${roomId}/invite-links/${link.id}`, {
      method: 'DELETE',
      headers: { cookie: host },
    })
    expect(del.status).toBe(200)
    expect(((await del.json()) as any).status).toBe('revoked')
  })

  test('非房主且无 room.invite 权限 → 403', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    // 普通成员、不挂任何角色：非房主且无 room.invite 权限点
    repos.userProfiles.upsert('alice', { displayName: 'alice' })
    repos.users.create({
      id: 'alice',
      username: 'alice',
      passwordHash: null,
      orgRole: 'member',
      status: 'active',
      createdAt: new Date(),
    })
    const other = sessionCookieHeader(seedAccountSession(repos, 'alice'))
    const roomId = await createRoom(app, host)
    const res = await app.request(`/api/rooms/${roomId}/invite-links`, {
      method: 'POST',
      headers: { cookie: other, ...jsonHeaders },
      body: JSON.stringify({ kind: 'ttl' }),
    })
    expect(res.status).toBe(403)
  })

  test('公开预览：有效 / 撤销 / 过期 / 已用 / 房已关', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const roomId = await createRoom(app, host)

    const active = await preview(app, seedLink(repos, roomId).token)
    expect(active.status).toBe(200)
    expect(active.body.valid).toBe(true)
    expect(active.body.reason).toBeNull()
    expect(active.body.roomTitle).toBe('圆桌')

    const revoked = await preview(app, seedLink(repos, roomId, { revokedAt: new Date() }).token)
    expect(revoked.body.valid).toBe(false)
    expect(revoked.body.reason).toBe('revoked')

    const expired = await preview(
      app,
      seedLink(repos, roomId, { expiresAt: new Date(Date.now() - 1000) }).token,
    )
    expect(expired.body.reason).toBe('expired')

    const used = await preview(app, seedLink(repos, roomId, { kind: 'one_time', usedBy: 'seat' }).token)
    expect(used.body.reason).toBe('used')

    const closedRoomId = await createRoom(app, host, '将关闭')
    await app.request(`/api/rooms/${closedRoomId}`, {
      method: 'PATCH',
      headers: { cookie: host, ...jsonHeaders },
      body: JSON.stringify({ status: 'closed' }),
    })
    const closed = await preview(app, seedLink(repos, closedRoomId).token)
    expect(closed.body.reason).toBe('room_closed')

    expect((await app.request('/api/invite/not-a-real-token')).status).toBe(404)
  })

  test('访客凭 ttl 链接进场：可发言，且受房间与账号作用域限制', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const roomId = await createRoom(app, host)
    const otherRoomId = await createRoom(app, host, '另一间')
    const { token } = seedLink(repos, roomId)

    const joinRes = await joinWithInvite(app, token, '过客')
    expect(joinRes.status).toBe(201)
    const visitorCookie = cookieOf(joinRes)
    expect(visitorCookie).toContain('zebby_session=')
    const joinBody: any = await joinRes.json()
    expect(joinBody.memberId).toBeTruthy()
    // 房主席位 + 新访客席位
    expect(joinBody.members).toHaveLength(2)

    // 可发言，senderId 记为席位 id
    const msg = await app.request(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { cookie: visitorCookie, ...jsonHeaders },
      body: JSON.stringify({ text: '大家好' }),
    })
    expect(msg.status).toBe(201)
    expect(((await msg.json()) as any).senderId).toBe(joinBody.memberId)

    // 状态接口如实回报访客会话与其绑定房间
    const status = await app.request('/api/auth/status', { headers: { cookie: visitorCookie } })
    const statusBody: any = await status.json()
    expect(statusBody.sessionKind).toBe('visitor')
    expect(statusBody.roomId).toBe(roomId)
    expect(statusBody.memberId).toBe(joinBody.memberId)
    expect(statusBody.authenticated).toBe(false)
    expect(statusBody.user).toBeNull()

    // 不可建房
    const create = await app.request('/api/rooms', {
      method: 'POST',
      headers: { cookie: visitorCookie, ...jsonHeaders },
      body: JSON.stringify({ title: 'x', personaIds: [] }),
    })
    expect(create.status).toBe(403)

    // 不可读组织级资源
    expect((await app.request('/api/personas', { headers: { cookie: visitorCookie } })).status).toBe(403)

    // 房间列表只含本房
    const list = await app.request('/api/rooms', { headers: { cookie: visitorCookie } })
    expect(((await list.json()) as any).rooms.map((r: any) => r.id)).toEqual([roomId])

    // 不可读他房
    expect(
      (await app.request(`/api/rooms/${otherRoomId}`, { headers: { cookie: visitorCookie } })).status,
    ).toBe(403)
  })

  test('一次性链接二次进场 → 409，首个席位保留', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const roomId = await createRoom(app, host)
    const { token } = seedLink(repos, roomId, { kind: 'one_time' })

    expect((await joinWithInvite(app, token, '甲')).status).toBe(201)
    const second = await joinWithInvite(app, token, '乙')
    expect(second.status).toBe(409)
    expect(((await second.json()) as any).error.code).toBe('used')
    expect(repos.roomMembers.listByRoom(roomId)).toHaveLength(2)
  })

  test('房间关闭后不可进场 → 409', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const roomId = await createRoom(app, host)
    const { token } = seedLink(repos, roomId)
    await app.request(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      headers: { cookie: host, ...jsonHeaders },
      body: JSON.stringify({ status: 'closed' }),
    })
    const res = await joinWithInvite(app, token, '过客')
    expect(res.status).toBe(409)
    expect(((await res.json()) as any).error.code).toBe('room_closed')
  })

  test('已登录账号凭链接进场：不新建席位、不下发访客 cookie', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const roomId = await createRoom(app, host)
    const { token } = seedLink(repos, roomId)

    const res = await joinWithInvite(app, token, '冒名', host)
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toBeNull()
    const body: any = await res.json()
    expect(body.memberId).not.toBeNull()
    // 未新增访客席位
    expect(body.members).toHaveLength(1)
  })
})
