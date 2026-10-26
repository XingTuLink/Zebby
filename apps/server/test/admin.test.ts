import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { ensureAuthBootstrap, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import {
  SESSION_TTL_MS,
  hashSessionToken,
  newSessionToken,
} from '../src/auth/session.js'
import { seedAccountSession } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-admin-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const app = createApp({ repos, cipher, avatarsDir: join(tmpdir(), `av-${randomUUID()}`) })
  ensureDefaults(repos)
  ensureAuthBootstrap(repos)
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

const get = (app: AppType, path: string, cookie: string) =>
  app.request(path, { headers: { cookie } })

const post = (app: AppType, path: string, cookie: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify(body),
  })

const patch = (app: AppType, path: string, cookie: string, body: unknown) =>
  app.request(path, {
    method: 'PATCH',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify(body),
  })

const del = (app: AppType, path: string, cookie: string) =>
  app.request(path, { method: 'DELETE', headers: { cookie } })

/** 造一个非管理员账号；roleIds 指定所挂角色，用于验证权限并集 */
function seedMember(repos: Repositories, id: string, roleIds: string[] = []): string {
  if (!repos.users.get(id)) {
    repos.userProfiles.upsert(id, { displayName: id })
    repos.users.create({
      id,
      username: id,
      passwordHash: null,
      orgRole: 'member',
      status: 'active',
      createdAt: new Date(),
    })
  }
  for (const roleId of roleIds) repos.roles.assign(id, roleId)
  return seedAccountSession(repos, id)
}

/** 裸造一条访客会话（无房间绑定），用于验证后台对访客一律 403 */
function seedVisitorSession(repos: Repositories): string {
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'visitor',
    userId: null,
    roomId: null,
    memberId: null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return token
}

describe('管理后台 · 鉴权与权限点', () => {
  test('无 cookie → 401；访客会话 → 403', async () => {
    const { app, repos } = setup()
    expect((await app.request('/api/admin/accounts')).status).toBe(401)
    const visitor = seedVisitorSession(repos)
    const res = await get(app, '/api/admin/accounts', `zebby_session=${visitor}`)
    expect(res.status).toBe(403)
    expect(((await res.json()) as any).error.code).toBe('forbidden')
  })

  test('管理员短路为全量：直接可访问且响应零凭据泄露', async () => {
    const { app, repos } = setup()
    const token = seedAccountSession(repos, 'boss')
    const res = await get(app, '/api/admin/accounts', `zebby_session=${token}`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(Array.isArray(body.accounts)).toBe(true)
    expect(JSON.stringify(body)).not.toContain('password')
    expect(JSON.stringify(body)).not.toContain('hash')
  })

  test('非管理员按所挂角色权限并集判定', async () => {
    const { app, repos } = setup()
    // 无角色成员：访问后台 403
    const bare = seedMember(repos, 'bare')
    expect((await get(app, '/api/admin/accounts', `zebby_session=${bare}`)).status).toBe(403)

    // 授予含 admin.accounts 的自定义角色后可访问
    const role = repos.roles.create({
      name: '审计',
      isBuiltin: false,
      permissionsJson: JSON.stringify(['admin.accounts']),
    })
    const auditor = seedMember(repos, 'auditor', [role.id])
    expect((await get(app, '/api/admin/accounts', `zebby_session=${auditor}`)).status).toBe(200)
    // 只有 admin.accounts 时，系统配置仍不可达
    expect((await get(app, '/api/admin/settings', `zebby_session=${auditor}`)).status).toBe(403)

    // member 内置角色可建房，但不含后台权限
    const memberRole = repos.roles.findByName('member')!
    const member = seedMember(repos, 'member1', [memberRole.id])
    expect(
      (
        await post(app, '/api/rooms', `zebby_session=${member}`, {
          title: '成员自建房',
          personaIds: [],
        })
      ).status,
    ).toBe(201)
    expect((await get(app, '/api/admin/accounts', `zebby_session=${member}`)).status).toBe(403)
  })

  test('/api/auth/status 回传生效权限点：admin 全量、成员取角色并集、访客与无会话为空', async () => {
    const { app, repos } = setup()

    const status = async (cookie?: string): Promise<{ permissions: string[] }> => {
      const res = await app.request(
        '/api/auth/status',
        cookie ? { headers: { cookie } } : {},
      )
      return (await res.json()) as { permissions: string[] }
    }

    const admin = seedAccountSession(repos, 'boss')
    expect((await status(`zebby_session=${admin}`)).permissions).toEqual([
      'room.create',
      'room.invite',
      'room.export',
      'workspace.models',
      'workspace.personas',
      'workspace.skills',
      'workspace.mcp',
      'admin.accounts',
      'admin.departments',
      'admin.roles',
      'admin.rooms',
      'admin.settings',
    ])

    const bare = seedMember(repos, 'bare')
    expect((await status(`zebby_session=${bare}`)).permissions).toEqual([])

    const role = repos.roles.create({
      name: '审计',
      isBuiltin: false,
      permissionsJson: JSON.stringify(['admin.accounts', 'admin.settings']),
    })
    const auditor = seedMember(repos, 'auditor', [role.id])
    expect((await status(`zebby_session=${auditor}`)).permissions.sort()).toEqual([
      'admin.accounts',
      'admin.settings',
    ])

    const visitor = seedVisitorSession(repos)
    expect((await status(`zebby_session=${visitor}`)).permissions).toEqual([])
    expect((await status()).permissions).toEqual([])
  })
})

describe('管理后台 · 账号', () => {
  test('创建账号：落库、可登录、响应不含口令哈希；重名 409', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`

    const created = await post(app, '/api/admin/accounts', cookie, {
      username: 'alice',
      password: 'alice-pass',
      displayName: '爱丽丝',
      orgRole: 'member',
    })
    expect(created.status).toBe(201)
    const createdBody: any = await created.json()
    expect(createdBody.username).toBe('alice')
    expect(createdBody.displayName).toBe('爱丽丝')
    expect(createdBody.status).toBe('active')
    expect(JSON.stringify(createdBody)).not.toContain('alice-pass')

    const dup = await post(app, '/api/admin/accounts', cookie, {
      username: 'alice',
      password: 'alice-pass',
    })
    expect(dup.status).toBe(409)

    const login = await post(app, '/api/auth/login', '', {
      username: 'alice',
      password: 'alice-pass',
    })
    expect(login.status).toBe(200)
  })

  test('禁用账号：登录 403，既有会话立即失效', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`
    const created = await post(app, '/api/admin/accounts', cookie, {
      username: 'bob',
      password: 'bobbbbbb',
    })
    const bobId = ((await created.json()) as any).id
    const bobLogin = await post(app, '/api/auth/login', '', {
      username: 'bob',
      password: 'bobbbbbb',
    })
    const bobCookie = (bobLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    expect((await get(app, '/api/auth/me', bobCookie)).status).toBe(200)

    const disabled = await patch(app, `/api/admin/accounts/${bobId}`, cookie, {
      status: 'disabled',
    })
    expect(disabled.status).toBe(200)
    expect(((await disabled.json()) as any).status).toBe('disabled')

    const relogin = await post(app, '/api/auth/login', '', {
      username: 'bob',
      password: 'bobbbbbb',
    })
    expect(relogin.status).toBe(403)
    // 既有 cookie 已失效
    expect((await get(app, '/api/auth/me', bobCookie)).status).toBe(401)
  })

  test('重置口令：旧口令失效、新口令可登录', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`
    const created = await post(app, '/api/admin/accounts', cookie, {
      username: 'carol',
      password: 'first-pass',
    })
    const id = ((await created.json()) as any).id

    const reset = await post(app, `/api/admin/accounts/${id}/password`, cookie, {
      password: 'second-pass',
    })
    expect(reset.status).toBe(200)
    expect(JSON.stringify(await reset.json())).not.toContain('second-pass')

    expect(
      (await post(app, '/api/auth/login', '', { username: 'carol', password: 'first-pass' }))
        .status,
    ).toBe(401)
    expect(
      (await post(app, '/api/auth/login', '', { username: 'carol', password: 'second-pass' }))
        .status,
    ).toBe(200)
  })

  test('改部门改角色：roleIds 整体覆盖', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`
    const dept = repos.departments.create({ name: '研发部', parentId: null, sortOrder: 0 })
    const role = repos.roles.create({
      name: '研发',
      isBuiltin: false,
      permissionsJson: JSON.stringify(['room.create']),
    })
    const created = await post(app, '/api/admin/accounts', cookie, {
      username: 'dave',
      password: 'dave-pass',
    })
    const id = ((await created.json()) as any).id

    const updated = await patch(app, `/api/admin/accounts/${id}`, cookie, {
      departmentId: dept.id,
      roleIds: [role.id],
    })
    expect(updated.status).toBe(200)
    const body: any = await updated.json()
    expect(body.departmentId).toBe(dept.id)
    expect(body.roleIds).toEqual([role.id])

    // 空数组清空全部角色
    const cleared = await patch(app, `/api/admin/accounts/${id}`, cookie, { roleIds: [] })
    expect(((await cleared.json()) as any).roleIds).toEqual([])
  })
})

describe('管理后台 · 部门树', () => {
  test('建父子、成环 409、有子部门删除受阻、空部门可删', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`

    const root = await post(app, '/api/admin/departments', cookie, { name: '总部' })
    const rootId = ((await root.json()) as any).id
    const child = await post(app, '/api/admin/departments', cookie, {
      name: '分部',
      parentId: rootId,
    })
    const childId = ((await child.json()) as any).id

    const list = await get(app, '/api/admin/departments', cookie)
    expect(((await list.json()) as any).departments.length).toBe(2)

    // 成环：总部挂到自己的下级 或 挂到自己
    expect(
      (await patch(app, `/api/admin/departments/${rootId}`, cookie, { parentId: childId })).status,
    ).toBe(409)
    expect(
      (await patch(app, `/api/admin/departments/${rootId}`, cookie, { parentId: rootId })).status,
    ).toBe(409)

    // 有子部门：删除被外键拒绝
    expect((await del(app, `/api/admin/departments/${rootId}`, cookie)).status).toBe(409)

    // 空部门可删
    expect((await del(app, `/api/admin/departments/${childId}`, cookie)).status).toBe(204)
    expect((await del(app, `/api/admin/departments/${rootId}`, cookie)).status).toBe(204)
  })
})

describe('管理后台 · 角色', () => {
  test('内置角色不可删不可改名；自建角色可增改删', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`

    const list = await get(app, '/api/admin/roles', cookie)
    const roles = ((await list.json()) as any).roles
    expect(roles.some((r: any) => r.name === 'admin' && r.isBuiltin)).toBe(true)
    const builtinId = roles.find((r: any) => r.name === 'member').id

    expect((await del(app, `/api/admin/roles/${builtinId}`, cookie)).status).toBe(409)
    expect(
      (await patch(app, `/api/admin/roles/${builtinId}`, cookie, { name: 'members' })).status,
    ).toBe(409)

    const created = await post(app, '/api/admin/roles', cookie, {
      name: '观察者',
      permissions: ['room.export'],
    })
    expect(created.status).toBe(201)
    const createdRole: any = await created.json()
    expect(createdRole.permissions).toEqual(['room.export'])
    const roleId = createdRole.id

    // 重名 409
    expect((await post(app, '/api/admin/roles', cookie, { name: '观察者' })).status).toBe(409)

    const updated = await patch(app, `/api/admin/roles/${roleId}`, cookie, {
      permissions: ['room.export', 'room.invite'],
    })
    expect(updated.status).toBe(200)
    expect(((await updated.json()) as any).permissions).toEqual(['room.export', 'room.invite'])

    expect((await del(app, `/api/admin/roles/${roleId}`, cookie)).status).toBe(204)
  })

  test('内置角色幂等补齐：重复调用不新增重复行', () => {
    const { repos } = setup()
    const before = repos.roles.list().length
    ensureOrgBootstrap(repos)
    ensureOrgBootstrap(repos)
    expect(repos.roles.list().length).toBe(before)
  })
})

describe('管理后台 · 房间与系统配置', () => {
  test('房间只读列表可读取', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`
    repos.rooms.create({
      workspaceId: 'default',
      title: '后台可见房',
      mode: 'free',
      enabledClerk: false,
      enabledFacilitator: false,
      enabledDraftsperson: false,
      facilitatorPersonaId: null,
      budgetTokens: null,
      budgetCost: null,
      maxRounds: null,
      settingsJson: '{}',
      createdBy: 'boss',
    })
    const res = await get(app, '/api/admin/rooms', cookie)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.rooms.length).toBe(1)
    expect(body.rooms[0].title).toBe('后台可见房')
  })

  test('删除一桌：级联清空成员，成员无权限 403，重复删除 404', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`
    const room = repos.rooms.create({
      workspaceId: 'default',
      title: '待删房',
      mode: 'free',
      enabledClerk: false,
      enabledFacilitator: false,
      enabledDraftsperson: false,
      facilitatorPersonaId: null,
      budgetTokens: null,
      budgetCost: null,
      maxRounds: null,
      settingsJson: '{}',
      createdBy: 'boss',
    })
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'human',
      personaId: null,
      userId: null,
      displayName: 'boss',
      seatRole: null,
      isTempVisitor: false,
      online: false,
      costOwnerKind: 'config',
      costOwnerRef: 'default',
      leftAt: null,
    })

    // 普通成员无 admin.rooms 权限
    const member = seedMember(repos, 'plain')
    const denied = await del(app, `/api/admin/rooms/${room.id}`, `zebby_session=${member}`)
    expect(denied.status).toBe(403)

    const res = await del(app, `/api/admin/rooms/${room.id}`, cookie)
    expect(res.status).toBe(204)
    expect(repos.rooms.get(room.id)).toBeNull()
    expect(repos.roomMembers.listByRoom(room.id).length).toBe(0)

    expect((await del(app, `/api/admin/rooms/${room.id}`, cookie)).status).toBe(404)
  })

  test('系统配置：读缺省、写生效、坏值 400', async () => {
    const { app, repos } = setup()
    const admin = seedAccountSession(repos, 'boss')
    const cookie = `zebby_session=${admin}`

    const initial = await get(app, '/api/admin/settings', cookie)
    const initialBody: any = await initial.json()
    expect(initialBody.settings['registration.selfServeEnabled']).toBe(false)
    expect(initialBody.settings['invite.defaultTtlMinutes']).toBe(1440)
    expect(initialBody.settings['server.port']).toBe(45321)

    const put = await app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { cookie, ...jsonHeaders },
      body: JSON.stringify({
        'registration.selfServeEnabled': true,
        'session.accountTtlDays': 7,
        'server.port': 45_500,
      }),
    })
    expect(put.status).toBe(200)
    const putBody: any = await put.json()
    expect(putBody.settings['registration.selfServeEnabled']).toBe(true)
    expect(putBody.settings['session.accountTtlDays']).toBe(7)
    expect(putBody.settings['server.port']).toBe(45_500)
    // 未给出的键保持缺省
    expect(putBody.settings['invite.defaultTtlMinutes']).toBe(1440)

    const bad = await app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { cookie, ...jsonHeaders },
      body: JSON.stringify({ 'invite.defaultTtlMinutes': 1 }),
    })
    expect(bad.status).toBe(400)

    const badPort = await app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { cookie, ...jsonHeaders },
      body: JSON.stringify({ 'server.port': 70_000 }),
    })
    expect(badPort.status).toBe(400)
  })
})
