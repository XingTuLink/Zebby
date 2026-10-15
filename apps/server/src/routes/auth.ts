import { randomUUID } from 'node:crypto'
import type { Hono } from 'hono'
import {
  ALL_PERMISSION_KEYS,
  authStatusResponseSchema,
  changePasswordSchema,
  loginRequestSchema,
  registerRequestSchema,
  setupRequestSchema,
  type PermissionKey,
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
    const permissions: PermissionKey[] =
      !user || session?.kind !== 'account'
        ? []
        : user.orgRole === 'admin'
          ? [...ALL_PERMISSION_KEYS]
          : repos.roles.permissionsOfUser(user.id)
    return c.json(
      authStatusResponseSchema.parse({
        needsSetup,
        authenticated: user !== null,
        user: user ? toAuthUserDto(repos, user) : null,
        sessionKind: session?.kind ?? null,
        roomId: session?.kind === 'visitor' ? session.roomId : null,
        memberId: session?.kind === 'visitor' ? session.memberId : null,
        selfServeRegistrationEnabled: repos.systemSettings.get('registration.selfServeEnabled'),
        permissions,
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
    const { token, ttlMs } = issueAccountSession(repos, target.id)
    c.header('set-cookie', sessionCookie(token, ttlMs / 1000))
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
    const { token, ttlMs } = issueAccountSession(repos, user.id)
    c.header('set-cookie', sessionCookie(token, ttlMs / 1000))
    return c.json(toAuthUserDto(repos, user))
  })

  // 自助注册：仅当系统配置开启时放行；新账号为 member 角色并挂 member 内置角色
  app.post('/api/auth/register', async (c) => {
    if (!repos.systemSettings.get('registration.selfServeEnabled')) {
      throw new ResponseError(403, 'registration_disabled', 'auth.registrationDisabled')
    }
    const parsed = registerRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (repos.users.findByUsername(parsed.data.username)) {
      throw new ResponseError(409, 'conflict', 'error.duplicate')
    }
    const id = randomUUID()
    const passwordHash = await hashPassword(parsed.data.password)
    repos.userProfiles.upsert(
      id,
      parsed.data.displayName ? { displayName: parsed.data.displayName } : undefined,
    )
    let user
    try {
      user = repos.users.create({
        id,
        username: parsed.data.username,
        passwordHash,
        orgRole: 'member',
        status: 'active',
        departmentId: null,
      })
    } catch (err) {
      throw mapConstraint(err)
    }
    const memberRole = repos.roles.findByName('member')
    if (memberRole) repos.roles.assign(id, memberRole.id)
    const { token, ttlMs } = issueAccountSession(repos, id)
    c.header('set-cookie', sessionCookie(token, ttlMs / 1000))
    return c.json(toAuthUserDto(repos, user), 201)
  })

  app.post('/api/auth/logout', (c) => {
    const session = c.get('session')
    if (session) repos.sessions.revoke(session.id)
    c.header('set-cookie', clearedSessionCookie())
    return c.body(null, 204)
  })

  // 修改自己的密码：须提供当前口令，新口令经强度校验后替换
  app.post('/api/auth/change-password', async (c) => {
    const user = requireUser(c)
    const parsed = changePasswordSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const matched =
      user.passwordHash !== null && user.passwordHash !== undefined
        ? await verifyPassword(parsed.data.currentPassword, user.passwordHash)
        : false
    if (!matched) {
      throw new ResponseError(400, 'bad_current_password', 'auth.badCurrentPassword')
    }
    const passwordHash = await hashPassword(parsed.data.newPassword)
    const updated = repos.users.patch(user.id, { passwordHash })
    if (!updated) throw new ResponseError(404, 'not_found', 'error.notFound')
    return c.body(null, 204)
  })

  app.get('/api/auth/me', (c) => c.json(toAuthUserDto(repos, requireUser(c))))
}
