import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'bun'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { RoomHub, type WSData } from '../src/ws/room-channel.js'
import {
  SESSION_TTL_MS,
  hashSessionToken,
  newSessionToken,
} from '../src/auth/session.js'
import { seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories; hub: RoomHub } {
  dbPath = join(tmpdir(), `zebby-visibility-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const app = createApp({ repos, cipher, avatarsDir: join(tmpdir(), `av-${randomUUID()}`) })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
  return { app, repos, hub }
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟释放：清理失败不影响结论
    }
  }
})

const jsonHeaders = { 'content-type': 'application/json' }

function seedDepartment(repos: Repositories, id: string, parentId: string | null = null): void {
  repos.departments.create({ id, name: `部门-${id}`, parentId, sortOrder: 0 })
}

function seedMember(repos: Repositories, id: string, departmentId: string | null): void {
  repos.userProfiles.upsert(id)
  repos.users.create({
    id,
    username: id,
    passwordHash: null,
    orgRole: 'member',
    status: 'active',
    departmentId,
    createdAt: new Date(),
  })
  // 普通成员默认挂内置 member 角色（与真实注册/建号路径一致），持有 room.create 等三枚权限点
  const memberRole = repos.roles.findByName('member')
  if (memberRole) repos.roles.assign(id, memberRole.id)
}

/** 直落一条会话并返回 cookie 头值 */
function issueSession(
  repos: Repositories,
  identity: { kind: 'account'; userId: string } | { kind: 'visitor'; roomId: string; memberId: string },
): string {
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: identity.kind,
    userId: identity.kind === 'account' ? identity.userId : null,
    roomId: identity.kind === 'visitor' ? identity.roomId : null,
    memberId: identity.kind === 'visitor' ? identity.memberId : null,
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
  departmentId: string | null,
  createdBy = 'room-owner',
): void {
  repos.rooms.create({
    id,
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: `房间-${id}`,
    mode: 'free',
    departmentId,
    createdBy,
  })
}

function seatHuman(
  repos: Repositories,
  roomId: string,
  userId: string,
  leftAt: Date | null = null,
): void {
  repos.roomMembers.create({
    roomId,
    memberKind: 'human',
    personaId: null,
    userId,
    displayName: userId,
    seatRole: null,
    isTempVisitor: false,
    online: false,
    costOwnerKind: 'config',
    costOwnerRef: '',
    ...(leftAt ? { leftAt } : {}),
  })
}

function seedVisitor(repos: Repositories, roomId: string): string {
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
  return issueSession(repos, { kind: 'visitor', roomId, memberId: member.id })
}

async function listIds(app: AppType, cookie: string): Promise<string[]> {
  const res = await app.request('/api/rooms', { headers: { cookie } })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { rooms: Array<{ id: string }> }
  return body.rooms.map((r) => r.id)
}

async function createRoomApi(
  app: AppType,
  cookie: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.request('/api/rooms', { method: 'POST', headers: { cookie, ...jsonHeaders }, body: JSON.stringify(body) })
}

/** 不真正监听端口：可见性被拒时直接拿到拒绝 Response，通过时假 server 接受升级 */
function fakeServer(): Server<WSData> {
  return { upgrade: () => true } as unknown as Server<WSData>
}

describe('部门可见范围', () => {
  test('无归属房全组织可见；部门房仅同部门可见，不可见详情与子资源 404', async () => {
    const { app, repos } = setup()
    seedDepartment(repos, 'dept-a')
    seedDepartment(repos, 'dept-b')
    seedMember(repos, 'u-a', 'dept-a')
    seedMember(repos, 'u-b', 'dept-b')
    seedMember(repos, 'u-none', null)
    seedRoom(repos, 'room-all', null)
    seedRoom(repos, 'room-a', 'dept-a')
    seedRoom(repos, 'room-b', 'dept-b')

    const cookieA = issueSession(repos, { kind: 'account', userId: 'u-a' })
    const cookieB = issueSession(repos, { kind: 'account', userId: 'u-b' })
    const cookieN = issueSession(repos, { kind: 'account', userId: 'u-none' })
    const cookieAdmin = sessionCookieHeader(seedAccountSession(repos))

    expect(await listIds(app, cookieA)).toEqual(['room-all', 'room-a'])
    expect(await listIds(app, cookieB)).toEqual(['room-all', 'room-b'])
    expect(await listIds(app, cookieN)).toEqual(['room-all'])
    expect(await listIds(app, cookieAdmin)).toEqual(['room-all', 'room-a', 'room-b'])

    // 异部门：详情与消息子资源统一 404
    expect((await app.request('/api/rooms/room-b', { headers: { cookie: cookieA } })).status).toBe(404)
    expect((await app.request('/api/rooms/room-b/messages', { headers: { cookie: cookieA } })).status).toBe(404)
    expect((await app.request('/api/rooms/room-b/board', { headers: { cookie: cookieN } })).status).toBe(404)
    // 同部门 200
    expect((await app.request('/api/rooms/room-a', { headers: { cookie: cookieA } })).status).toBe(200)
  })

  test('精确部门匹配，不沿部门树继承', async () => {
    const { app, repos } = setup()
    seedDepartment(repos, 'dept-p', null)
    seedDepartment(repos, 'dept-c', 'dept-p')
    seedMember(repos, 'u-child', 'dept-c')
    seedRoom(repos, 'room-parent', 'dept-p')
    const cookie = issueSession(repos, { kind: 'account', userId: 'u-child' })

    expect(await listIds(app, cookie)).toEqual([])
    expect((await app.request('/api/rooms/room-parent', { headers: { cookie } })).status).toBe(404)
  })

  test('房主与在席账号即使部门不匹配仍可见；已退席不豁免', async () => {
    const { app, repos } = setup()
    seedDepartment(repos, 'dept-a')
    seedDepartment(repos, 'dept-b')
    seedMember(repos, 'u-a', 'dept-a')
    seedMember(repos, 'u-left', 'dept-a')
    seedMember(repos, 'u-host', 'dept-b')
    // 房主原属 B 部门，房间归属 B
    seedRoom(repos, 'room-b', 'dept-b', 'u-host')
    seatHuman(repos, 'room-b', 'u-a')
    seatHuman(repos, 'room-b', 'u-left', new Date())
    const cookieA = issueSession(repos, { kind: 'account', userId: 'u-a' })
    const cookieLeft = issueSession(repos, { kind: 'account', userId: 'u-left' })

    // 在席成员跨部门可见；已退席成员回落到纯部门口径
    expect(await listIds(app, cookieA)).toEqual(['room-b'])
    expect(await listIds(app, cookieLeft)).toEqual([])

    // 房主被改挂到 A 部门：仍可见自己创建的房间
    repos.users.patch('u-host', { departmentId: 'dept-a' })
    const cookieHost = issueSession(repos, { kind: 'account', userId: 'u-host' })
    expect(await listIds(app, cookieHost)).toEqual(['room-b'])
  })

  test('建房写入归属部门：DTO 回显、可见性即时生效、非法部门 400', async () => {
    const { app, repos } = setup()
    seedDepartment(repos, 'dept-a')
    seedMember(repos, 'u-a', 'dept-a')
    seedMember(repos, 'u-b', null)
    const cookieA = issueSession(repos, { kind: 'account', userId: 'u-a' })
    const cookieB = issueSession(repos, { kind: 'account', userId: 'u-b' })

    const ok = await createRoomApi(app, cookieA, { title: '部门房', departmentId: 'dept-a' })
    expect(ok.status).toBe(201)
    const okBody = (await ok.json()) as { room: { id: string; departmentId: string | null } }
    expect(okBody.room.departmentId).toBe('dept-a')
    expect((await listIds(app, cookieA))).toContain(okBody.room.id)
    expect((await listIds(app, cookieB))).not.toContain(okBody.room.id)

    const bad = await createRoomApi(app, cookieA, { title: '黑户部门', departmentId: 'nope' })
    expect(bad.status).toBe(400)
    expect((await bad.json() as { error: { messageKey: string } }).error.messageKey).toBe(
      'room.departmentNotFound',
    )

    const unset = await createRoomApi(app, cookieA, { title: '无归属房' })
    expect(unset.status).toBe(201)
    const unsetBody = (await unset.json()) as {
      room: { id: string; departmentId: string | null }
    }
    expect(unsetBody.room.departmentId).toBeNull()
    expect((await listIds(app, cookieB))).toContain(unsetBody.room.id)
  })

  test('部门简表账号可读；访客 403 且只能看到与访问自己绑定的房间', async () => {
    const { app, repos } = setup()
    seedDepartment(repos, 'dept-a')
    seedDepartment(repos, 'dept-b')
    seedMember(repos, 'u-a', 'dept-a')
    seedRoom(repos, 'room-a', 'dept-a', 'u-a')
    seedRoom(repos, 'room-b', 'dept-b')
    const cookie = issueSession(repos, { kind: 'account', userId: 'u-a' })
    const visitor = seedVisitor(repos, 'room-a')

    const deptRes = await app.request('/api/departments', { headers: { cookie } })
    expect(deptRes.status).toBe(200)
    const deptBody = (await deptRes.json()) as { departments: Array<{ id: string }> }
    expect(deptBody.departments.map((d) => d.id).sort()).toEqual(['dept-a', 'dept-b'])

    expect((await app.request('/api/departments', { headers: { cookie: visitor } })).status).toBe(403)
    expect(await listIds(app, visitor)).toEqual(['room-a'])
    expect((await app.request('/api/rooms/room-a', { headers: { cookie: visitor } })).status).toBe(200)
    // 访客越界房间由访客作用域闸先判 403
    expect((await app.request('/api/rooms/room-b', { headers: { cookie: visitor } })).status).toBe(403)
  })

  test('WS 握手与 REST 同口径：无会话 401、异部门 404、绑内房间可升级', async () => {
    const { repos, hub } = setup()
    seedDepartment(repos, 'dept-a')
    seedDepartment(repos, 'dept-b')
    seedMember(repos, 'u-a', 'dept-a')
    seedRoom(repos, 'room-a', 'dept-a', 'u-a')
    seedRoom(repos, 'room-b', 'dept-b')
    const cookie = issueSession(repos, { kind: 'account', userId: 'u-a' })
    const visitor = seedVisitor(repos, 'room-a')
    const server = fakeServer()
    const upgrade = (roomId: string, cookieValue: string = cookie) =>
      hub.handleUpgrade(
        new Request(`http://127.0.0.1/ws/room/${roomId}`, { headers: { cookie: cookieValue } }),
        server,
        roomId,
      )

    expect(
      hub.handleUpgrade(
        new Request('http://127.0.0.1/ws/room/room-a'),
        server,
        'room-a',
      )?.status,
    ).toBe(401)
    expect(upgrade('room-b')?.status).toBe(404)
    expect(
      hub.handleUpgrade(
        new Request('http://127.0.0.1/ws/room/missing', { headers: { cookie } }),
        server,
        'missing',
      )?.status,
    ).toBe(404)
    // 访客连接非绑定房间
    expect(
      hub.handleUpgrade(
        new Request('http://127.0.0.1/ws/room/room-b', { headers: { cookie: visitor } }),
        server,
        'room-b',
      )?.status,
    ).toBe(404)
    // 同部门账号升级被接受
    expect(upgrade('room-a')).toBeUndefined()
  })
})
