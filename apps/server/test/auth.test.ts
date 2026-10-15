import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { ensureAuthBootstrap, ensureDefaults } from '../src/domain.js'
import { hashPassword } from '../src/auth/session.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: ReturnType<typeof createRepositories> } {
  dbPath = join(tmpdir(), `zebby-auth-${randomUUID()}.db`)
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

/** 只取 cookie 的 name=value 片段，供后续请求携带 */
function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}

async function doSetup(app: AppType, username = 'boss', password = 'secret-pass') {
  return app.request('/api/auth/setup', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ username, password, displayName: '老板' }),
  })
}

describe('认证与首启', () => {
  test('首启状态：未设密码 → needsSetup，未带 cookie → 未登录', async () => {
    const { app } = setup()
    const res = await app.request('/api/auth/status')
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.needsSetup).toBe(true)
    expect(body.authenticated).toBe(false)
    expect(body.user).toBeNull()
    expect(body.sessionKind).toBeNull()
    expect(body.roomId).toBeNull()
  })

  test('setup 建管理员并自动登入；cookie 为 httpOnly 且响应不含哈希', async () => {
    const { app } = setup()
    const res = await doSetup(app)
    expect(res.status).toBe(200)
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('HttpOnly')
    const body: any = await res.json()
    expect(body.username).toBe('boss')
    expect(body.orgRole).toBe('admin')
    expect(body.displayName).toBe('老板')
    expect(JSON.stringify(body)).not.toContain('password')

    const cookie = cookieOf(res)
    const me = await app.request('/api/auth/me', { headers: { cookie } })
    expect(me.status).toBe(200)
    expect(((await me.json()) as any).username).toBe('boss')

    const status = await app.request('/api/auth/status', { headers: { cookie } })
    const statusBody: any = await status.json()
    expect(statusBody.needsSetup).toBe(false)
    expect(statusBody.authenticated).toBe(true)
    expect(statusBody.sessionKind).toBe('account')
    expect(statusBody.roomId).toBeNull()
  })

  test('setup 二次调用 → 409；密码过短 → 400', async () => {
    const { app } = setup()
    expect((await doSetup(app)).status).toBe(200)
    expect((await doSetup(app, 'other', 'another-pass')).status).toBe(409)

    const { app: fresh } = setup()
    const short = await fresh.request('/api/auth/setup', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'x', password: 'short' }),
    })
    expect(short.status).toBe(400)
  })

  test('登录：口令正确发 cookie；错误 401；禁用账号 403', async () => {
    const { app, repos } = setup()
    await doSetup(app, 'boss', 'secret-pass')

    const bad = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'boss', password: 'wrong-pass' }),
    })
    expect(bad.status).toBe(401)

    const ok = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'boss', password: 'secret-pass' }),
    })
    expect(ok.status).toBe(200)
    expect((ok.headers.get('set-cookie') ?? '')).toContain('HttpOnly')

    repos.users.patch('local', { status: 'disabled' })
    const disabled = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'boss', password: 'secret-pass' }),
    })
    expect(disabled.status).toBe(403)
  })

  test('登出使会话失效', async () => {
    const { app } = setup()
    const cookie = cookieOf(await doSetup(app))
    const out = await app.request('/api/auth/logout', { method: 'POST', headers: { cookie } })
    expect(out.status).toBe(204)
    expect((out.headers.get('set-cookie') ?? '')).toContain('Max-Age=0')
    const me = await app.request('/api/auth/me', { headers: { cookie } })
    expect(me.status).toBe(401)
  })

  test('全站准入：业务路由无 cookie → 401；健康检查放行', async () => {
    const { app } = setup()
    const rooms = await app.request('/api/rooms')
    expect(rooms.status).toBe(401)
    expect(((await rooms.json()) as any).error.code).toBe('unauthorized')

    const health = await app.request('/api/health')
    expect(health.status).toBe(200)
  })

  test('修改密码：须登录、旧口令校验、强度与差异性校验，改后新口令可登录', async () => {
    const { app } = setup()
    const cookie = cookieOf(await doSetup(app, 'boss', 'secret-pass'))

    // 未登录 401
    const anon = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ currentPassword: 'secret-pass', newPassword: 'brand-new-pass' }),
    })
    expect(anon.status).toBe(401)

    // 旧口令错误 400
    const wrong = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { ...jsonHeaders, cookie },
      body: JSON.stringify({ currentPassword: 'nope-pass', newPassword: 'brand-new-pass' }),
    })
    expect(wrong.status).toBe(400)
    expect(((await wrong.json()) as any).error.code).toBe('bad_current_password')

    // 新口令过短 400
    const short = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { ...jsonHeaders, cookie },
      body: JSON.stringify({ currentPassword: 'secret-pass', newPassword: 'short' }),
    })
    expect(short.status).toBe(400)

    // 新旧相同 400
    const same = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { ...jsonHeaders, cookie },
      body: JSON.stringify({ currentPassword: 'secret-pass', newPassword: 'secret-pass' }),
    })
    expect(same.status).toBe(400)

    // 成功 204，当前会话不受影响
    const ok = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { ...jsonHeaders, cookie },
      body: JSON.stringify({ currentPassword: 'secret-pass', newPassword: 'brand-new-pass' }),
    })
    expect(ok.status).toBe(204)
    expect((await app.request('/api/auth/me', { headers: { cookie } })).status).toBe(200)

    // 旧口令登录失败，新口令成功
    const oldLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'boss', password: 'secret-pass' }),
    })
    expect(oldLogin.status).toBe(401)
    const newLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'boss', password: 'brand-new-pass' }),
    })
    expect(newLogin.status).toBe(200)
  })

  test('会话投影携带 avatarRef，默认 null；更新资料后随状态返回', async () => {
    const { app } = setup()
    const cookie = cookieOf(await doSetup(app))
    const status = await app.request('/api/auth/status', { headers: { cookie } })
    const body: any = await status.json()
    expect(body.user.avatarRef).toBeNull()

    const put = await app.request('/api/profile', {
      method: 'PUT',
      headers: { ...jsonHeaders, cookie },
      body: JSON.stringify({
        displayName: '老板',
        avatarKind: 'default',
        avatarRef: 'default:zebra-3',
      }),
    })
    expect(put.status).toBe(200)
    const after: any = await (
      await app.request('/api/auth/status', { headers: { cookie } })
    ).json()
    expect(after.user.avatarRef).toBe('default:zebra-3')
  })

  test('身份来自会话：不同账号拿到各自资料', async () => {
    const { app, repos } = setup()
    await doSetup(app, 'boss')
    // 手工造一个可登录成员账号，验证身份确由会话解析而非固定值
    repos.userProfiles.upsert('alice', { displayName: '爱丽丝' })
    repos.users.create({
      id: 'alice',
      username: 'alice',
      passwordHash: await hashPassword('alice-pass'),
      orgRole: 'member',
      status: 'active',
      createdAt: new Date(),
    })
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ username: 'alice', password: 'alice-pass' }),
    })
    expect(login.status).toBe(200)
    const res = await app.request('/api/profile', { headers: { cookie: cookieOf(login) } })
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.id).toBe('alice')
    expect(body.displayName).toBe('爱丽丝')
  })
})
