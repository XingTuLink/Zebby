import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { ensureAuthBootstrap, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { hashPassword, hashSessionToken } from '../src/auth/session.js'
import { seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-wiring-${randomUUID()}.db`)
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

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}

/** 直落一个可登录账号（带口令），返回用户名 */
async function seedLoginUser(repos: Repositories, username: string): Promise<void> {
  const id = randomUUID()
  repos.userProfiles.upsert(id, { displayName: username })
  repos.users.create({
    id,
    username,
    passwordHash: await hashPassword('member-pass'),
    orgRole: 'member',
    status: 'active',
    departmentId: null,
  })
}

async function createRoom(
  app: AppType,
  cookie: string,
  body: Record<string, unknown>,
): Promise<{ status: number; room: any }> {
  const res = await app.request('/api/rooms', {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify({ title: '圆桌', personaIds: [], ...body }),
  })
  const parsed: any = await res.json()
  return { status: res.status, room: parsed.room }
}

describe('系统配置接线', () => {
  test('自助注册：默认关闭 → 403；开启后注册成功、可登录且为 member', async () => {
    const { app, repos } = setup()

    // 默认关闭
    const off = await app.request('/api/auth/register', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'newcomer', password: 'fresh-pass' }),
    })
    expect(off.status).toBe(403)
    expect(((await off.json()) as any).error.code).toBe('registration_disabled')

    // 开关开启后放行
    repos.systemSettings.set('registration.selfServeEnabled', true)
    const status = await app.request('/api/auth/status')
    expect(((await status.json()) as any).selfServeRegistrationEnabled).toBe(true)

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'newcomer', password: 'fresh-pass', displayName: '新人' }),
    })
    expect(reg.status).toBe(201)
    const regBody: any = await reg.json()
    expect(regBody.username).toBe('newcomer')
    expect(regBody.orgRole).toBe('member')
    expect(JSON.stringify(regBody)).not.toContain('password')
    // 新账号挂 member 内置角色
    const created = repos.users.findByUsername('newcomer')!
    expect(repos.roles.listByUser(created.id).map((r) => r.name)).toContain('member')

    // 重名注册 → 409
    const dup = await app.request('/api/auth/register', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'newcomer', password: 'fresh-pass' }),
    })
    expect(dup.status).toBe(409)

    // 注册即登录：带 cookie 能取到本人信息
    const me = await app.request('/api/auth/me', { headers: { cookie: cookieOf(reg) } })
    expect(me.status).toBe(200)
    expect(((await me.json()) as any).username).toBe('newcomer')
  })

  test('账号会话有效期随 session.accountTtlDays 配置（默认 30 天）', async () => {
    const { app, repos } = setup()
    await seedLoginUser(repos, 'member-a')

    // 默认 30 天
    const base = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'member-a', password: 'member-pass' }),
    })
    expect(base.status).toBe(200)
    const baseToken = cookieOf(base).split('=')[1]!
    const baseRow = repos.sessions.get(hashSessionToken(baseToken))!
    const baseDays = Math.round(
      (baseRow.expiresAt.getTime() - baseRow.createdAt.getTime()) / (24 * 60 * 60 * 1000),
    )
    expect(baseDays).toBe(30)

    // 改为 7 天
    repos.systemSettings.set('session.accountTtlDays', 7)
    const tuned = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'member-a', password: 'member-pass' }),
    })
    expect(tuned.status).toBe(200)
    expect(tuned.headers.get('set-cookie') ?? '').toContain(`Max-Age=${7 * 24 * 60 * 60}`)
    const tunedToken = cookieOf(tuned).split('=')[1]!
    const tunedRow = repos.sessions.get(hashSessionToken(tunedToken))!
    const tunedDays = Math.round(
      (tunedRow.expiresAt.getTime() - tunedRow.createdAt.getTime()) / (24 * 60 * 60 * 1000),
    )
    expect(tunedDays).toBe(7)
  })

  test('邀请链接默认 TTL 随 invite.defaultTtlMinutes，手填则覆盖并钳制', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const { room } = await createRoom(app, host, {})
    repos.systemSettings.set('invite.defaultTtlMinutes', 30)

    // 不填 ttlMinutes → 用配置缺省 30 分钟
    const def = await app.request(`/api/rooms/${room.id}/invite-links`, {
      method: 'POST',
      headers: { cookie: host, ...jsonHeaders },
      body: JSON.stringify({ kind: 'ttl' }),
    })
    expect(def.status).toBe(201)
    const defLink: any = await def.json()
    const defMinutes = Math.round((defLink.expiresAt - Date.now()) / 60_000)
    expect(defMinutes).toBe(30)

    // 手填 120 分钟 → 覆盖默认
    const custom = await app.request(`/api/rooms/${room.id}/invite-links`, {
      method: 'POST',
      headers: { cookie: host, ...jsonHeaders },
      body: JSON.stringify({ kind: 'ttl', ttlMinutes: 120 }),
    })
    const customLink: any = await custom.json()
    expect(Math.round((customLink.expiresAt - Date.now()) / 60_000)).toBe(120)

    // 手填 1 分钟 → 钳制到下限 5 分钟
    const clamped = await app.request(`/api/rooms/${room.id}/invite-links`, {
      method: 'POST',
      headers: { cookie: host, ...jsonHeaders },
      body: JSON.stringify({ kind: 'ttl', ttlMinutes: 1 }),
    })
    const clampedLink: any = await clamped.json()
    expect(Math.round((clampedLink.expiresAt - Date.now()) / 60_000)).toBe(5)
  })

  test('建房未指定上限时回落 room.defaults，显式传值（含 null）覆盖', async () => {
    const { app, repos } = setup()
    const host = sessionCookieHeader(seedAccountSession(repos, 'local'))
    repos.systemSettings.set('room.defaults', {
      budgetTokens: 5000,
      budgetCost: 3.5,
      maxRounds: 4,
    })

    // 全不传 → 三项取默认
    const fallback = await createRoom(app, host, {})
    expect(fallback.status).toBe(201)
    expect(fallback.room.budgetTokens).toBe(5000)
    expect(fallback.room.budgetCost).toBe(3.5)
    expect(fallback.room.maxRounds).toBe(4)

    // 部分传值 → 传的覆盖、未传的回落
    const partial = await createRoom(app, host, { budgetTokens: 100 })
    expect(partial.room.budgetTokens).toBe(100)
    expect(partial.room.budgetCost).toBe(3.5)
    expect(partial.room.maxRounds).toBe(4)

    // 显式 null → 覆盖为不限
    const cleared = await createRoom(app, host, { budgetTokens: null, maxRounds: null })
    expect(cleared.room.budgetTokens).toBeNull()
    expect(cleared.room.maxRounds).toBeNull()
    expect(cleared.room.budgetCost).toBe(3.5)
  })
})
