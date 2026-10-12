import type { Context, MiddlewareHandler } from 'hono'
import type { Repositories, SessionRow, UserRow } from '@zebby/db'
import { ResponseError } from '../http.js'
import { SESSION_COOKIE, parseCookie, resolveSession } from './session.js'

/** 请求级身份：会话（账号或访客）与账号用户；访客会话的 user 为 null */
export interface AuthVariables {
  session: SessionRow | null
  user: UserRow | null
}

type AuthContext = Context<{ Variables: AuthVariables }>

/** 解析 cookie 会话并注入身份；无 cookie/失效会话不报错，交由守卫判定 */
export function attachSession(repos: Repositories): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    c.set('session', null)
    c.set('user', null)
    const token = parseCookie(c.req.header('cookie') ?? null, SESSION_COOKIE)
    const session = resolveSession(repos, token)
    if (session) {
      c.set('session', session)
      if (session.kind === 'account' && session.userId) {
        const user = repos.users.get(session.userId)
        // 禁用账号的既有会话立即失效
        if (user && user.status === 'active') c.set('user', user)
      }
    }
    await next()
  }
}

/**
 * 全站准入闸：放行清单之外必须有有效会话（账号或访客）。
 * 需要账号的操作由各路由再调 requireUser 收口。
 */
export function requireSession(
  isPublicPath: (path: string) => boolean,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    if (!isPublicPath(c.req.path) && !c.get('session')) {
      throw new ResponseError(401, 'unauthorized', 'auth.unauthorized')
    }
    await next()
  }
}

/** 取当前账号；无有效账号会话时 401 */
export function requireUser(c: AuthContext): UserRow {
  const user = c.get('user')
  if (!user) throw new ResponseError(401, 'unauthorized', 'auth.unauthorized')
  return user
}

/** 取当前账号 id（绝大多数写入路由只用到 id） */
export function requireUserId(c: AuthContext): string {
  return requireUser(c).id
}

/** 组织级管理员校验 */
export function requireAdmin(c: AuthContext): UserRow {
  const user = requireUser(c)
  if (user.orgRole !== 'admin') throw new ResponseError(403, 'forbidden', 'auth.forbidden')
  return user
}
