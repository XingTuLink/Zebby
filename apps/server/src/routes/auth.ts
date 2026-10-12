import type { Hono } from 'hono'
import {
  authStatusResponseSchema,
  loginRequestSchema,
  setupRequestSchema,
} from '@zebby/shared'
import type { Repositories } from '@zebby/db'
import { ResponseError, errorEnvelope, mapConstraint, readJson } from '../http.js'
import { requireUser, type AuthVariables } from '../auth/middleware.js'
import {
  clearedSessionCookie,
  hashPassword,
  issueAccountSession,
  sessionCookie,
  verifyPassword,
} from '../auth/session.js'
import { toAuthUserDto } from '../serializers.js'

/** 挂载 /api/auth/*：状态、首启设置、登录、登出、当前账号 */
export function registerAuthRoutes(
  app: Hono<{ Variables: AuthVariables }>,
  repos: Repositories,
): void {
  app.get('/api/auth/status', (c) => {
    // 尚无任何已设密码的账号即需要首启设置
    const needsSetup = repos.users.list().every((u) => u.passwordHash === null)
    const user = c.get('user')
    const session = c.get('session')
    return c.json(
      authStatusResponseSchema.parse({
        needsSetup,
        authenticated: user !== null,
        user: user ? toAuthUserDto(repos, user) : null,
        sessionKind: session?.kind ?? null,
        roomId: session?.kind === 'visitor' ? session.roomId : null,
      }),
    )
  })

  app.post('/api/auth/setup', async (c) => {
    const parsed = setupRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (repos.users.list().some((u) => u.passwordHash !== null)) {
      throw new ResponseError(409, 'already_setup', 'auth.alreadySetup')
    }
    // 引导管理员由启动回填生成；优先给管理员设置，退化为首个账号
    const accounts = repos.users.list()
    const target = accounts.find((u) => u.orgRole === 'admin') ?? accounts[0]
    if (!target) throw new ResponseError(409, 'already_setup', 'auth.alreadySetup')

    const conflict = repos.users.findByUsername(parsed.data.username)
    if (conflict && conflict.id !== target.id) {
      throw new ResponseError(409, 'conflict', 'error.duplicate')
    }
    const passwordHash = await hashPassword(parsed.data.password)
    let updated
    try {
      updated = repos.users.patch(target.id, {
        username: parsed.data.username,
        passwordHash,
        status: 'active',
      })
    } catch (err) {
      throw mapConstraint(err)
    }
    if (!updated) throw new ResponseError(409, 'already_setup', 'auth.alreadySetup')
    if (parsed.data.displayName) {
      repos.userProfiles.upsert(target.id, { displayName: parsed.data.displayName })
    }
    c.header('set-cookie', sessionCookie(issueAccountSession(repos, target.id)))
    return c.json(toAuthUserDto(repos, updated))
  })

  app.post('/api/auth/login', async (c) => {
    const parsed = loginRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const user = repos.users.findByUsername(parsed.data.username)
    const matched =
      user?.passwordHash !== null && user?.passwordHash !== undefined
        ? await verifyPassword(parsed.data.password, user.passwordHash)
        : false
    if (!user || !matched) {
      throw new ResponseError(401, 'invalid_credentials', 'auth.invalidCredentials')
    }
    if (user.status !== 'active') {
      throw new ResponseError(403, 'account_disabled', 'auth.disabled')
    }
    c.header('set-cookie', sessionCookie(issueAccountSession(repos, user.id)))
    return c.json(toAuthUserDto(repos, user))
  })

  app.post('/api/auth/logout', (c) => {
    const session = c.get('session')
    if (session) repos.sessions.revoke(session.id)
    c.header('set-cookie', clearedSessionCookie())
    return c.body(null, 204)
  })

  app.get('/api/auth/me', (c) => c.json(toAuthUserDto(repos, requireUser(c))))
}
