import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import {
  SESSION_TTL_MS,
  hashSessionToken,
  newSessionToken,
} from '../src/auth/session.js'
import type { PermissionKey } from '@zebby/shared'
import { seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-room-perm-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const app = createApp({ repos, cipher, avatarsDir: join(tmpdir(), `av-${randomUUID()}`) })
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

const jsonHeaders = { 'content-type': 'application/json' }

/** 建一个不挂任何角色的普通成员（permissions 为空） */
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

/** 为账号挂一个只含指定权限点的自定义角色 */
function grantOnly(repos: Repositories, userId: string, permission: PermissionKey): void {
  const role = repos.roles.create({
    name: `role-${permission}`,
    isBuiltin: false,
    permissionsJson: JSON.stringify([permission]),
  })
  repos.roles.assign(userId, role.id)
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

/** 全组织可见的无归属房（departmentId=null），createdBy 指定房主 */
function seedSharedRoom(repos: Repositories, roomId: string, hostId: string): void {
  repos.rooms.create({
    id: roomId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: `房间-${roomId}`,
    mode: 'free',
    departmentId: null,
    createdBy: hostId,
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

async function createRoom(app: AppType, cookie: string): Promise<Response> {
  return app.request('/api/rooms', {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify({ title: '权限测试房', personaIds: [] }),
  })
}

const inviteList = (app: AppType, roomId: string, cookie: string) =>
  app.request(`/api/rooms/${roomId}/invite-links`, { headers: { cookie } })

async function createInviteLink(app: AppType, roomId: string, cookie: string): Promise<Response> {
  return app.request(`/api/rooms/${roomId}/invite-links`, {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify({ kind: 'ttl', ttlMinutes: 60 }),
  })
}

const exportMinutes = (app: AppType, roomId: string, cookie: string) =>
  app.request(`/api/rooms/${roomId}/export`, { headers: { cookie } })

describe('room.create · 建房权限点', () => {
  test('无角色成员 403；持 room.create 与管理员 201；访客 403', async () => {
    const { app, repos } = setup()

    seedUser(repos, 'bare')
    const bareCookie = issueAccountCookie(repos, 'bare')
    expect((await createRoom(app, bareCookie)).status).toBe(403)

    grantOnly(repos, 'bare', 'room.create')
    expect((await createRoom(app, bareCookie)).status).toBe(201)

    seedUser(repos, 'host2')
    grantOnly(repos, 'host2', 'room.invite')
    const inviteOnlyCookie = issueAccountCookie(repos, 'host2')
    // 仅持无关权限点不放行
    expect((await createRoom(app, inviteOnlyCookie)).status).toBe(403)

    const adminCookie = sessionCookieHeader(seedAccountSession(repos, 'local'))
    expect((await createRoom(app, adminCookie)).status).toBe(201)

    const room = repos.rooms.listByWorkspace(DEFAULT_WORKSPACE_ID)[0]!
    const visitorCookie = seedVisitorCookie(repos, room.id)
    expect((await createRoom(app, visitorCookie)).status).toBe(403)
  })
})

describe('room.invite · 邀请管理权限点（房主豁免）', () => {
  test('房主无权限点亦可管理；非房主需 room.invite；访客 403', async () => {
    const { app, repos } = setup()

    seedUser(repos, 'host')
    seedUser(repos, 'other')
    const hostCookie = issueAccountCookie(repos, 'host')
    const otherCookie = issueAccountCookie(repos, 'other')
    const roomId = 'room-1'
    seedSharedRoom(repos, roomId, 'host')
    const visitorCookie = seedVisitorCookie(repos, roomId)

    // 房主：无任何角色权限点，豁免通过
    const created = await createInviteLink(app, roomId, hostCookie)
    expect(created.status).toBe(201)
    const link: any = await created.json()
    expect((await inviteList(app, roomId, hostCookie)).status).toBe(200)

    // 非房主、无权限点：列表/创建/删除均 403
    expect((await inviteList(app, roomId, otherCookie)).status).toBe(403)
    expect((await createInviteLink(app, roomId, otherCookie)).status).toBe(403)
    const deleteOther = await app.request(`/api/rooms/${roomId}/invite-links/${link.id}`, {
      method: 'DELETE',
      headers: { cookie: otherCookie },
    })
    expect(deleteOther.status).toBe(403)

    // 非房主、仅持 room.export：仍 403
    grantOnly(repos, 'other', 'room.export')
    expect((await inviteList(app, roomId, otherCookie)).status).toBe(403)

    // 非房主、持 room.invite：放行
    grantOnly(repos, 'other', 'room.invite')
    expect((await inviteList(app, roomId, otherCookie)).status).toBe(200)
    expect((await createInviteLink(app, roomId, otherCookie)).status).toBe(201)

    // 管理员：全量短路
    const adminCookie = sessionCookieHeader(seedAccountSession(repos, 'local'))
    expect((await inviteList(app, roomId, adminCookie)).status).toBe(200)

    // 访客：一律 403
    expect((await inviteList(app, roomId, visitorCookie)).status).toBe(403)

    // 房主删除链接成功（豁免收尾）
    const deleteHost = await app.request(`/api/rooms/${roomId}/invite-links/${link.id}`, {
      method: 'DELETE',
      headers: { cookie: hostCookie },
    })
    expect(deleteHost.status).toBe(200)
  })
})

describe('room.export · 纪要导出权限点（房主豁免）', () => {
  test('房主无权限点可导出；非房主需 room.export；访客 403', async () => {
    const { app, repos } = setup()

    seedUser(repos, 'host')
    seedUser(repos, 'other')
    const hostCookie = issueAccountCookie(repos, 'host')
    const otherCookie = issueAccountCookie(repos, 'other')
    const roomId = 'room-2'
    seedSharedRoom(repos, roomId, 'host')
    const visitorCookie = seedVisitorCookie(repos, roomId)

    // 房主豁免
    expect((await exportMinutes(app, roomId, hostCookie)).status).toBe(200)

    // 非房主、无权限点 403
    expect((await exportMinutes(app, roomId, otherCookie)).status).toBe(403)

    // 非房主、仅持无关权限点仍 403
    grantOnly(repos, 'other', 'room.invite')
    expect((await exportMinutes(app, roomId, otherCookie)).status).toBe(403)

    // 非房主、持 room.export 放行
    grantOnly(repos, 'other', 'room.export')
    expect((await exportMinutes(app, roomId, otherCookie)).status).toBe(200)

    // 管理员放行
    const adminCookie = sessionCookieHeader(seedAccountSession(repos, 'local'))
    expect((await exportMinutes(app, roomId, adminCookie)).status).toBe(200)

    // 访客 403
    expect((await exportMinutes(app, roomId, visitorCookie)).status).toBe(403)
  })
})
