import type { Repositories } from '@zebby/db'
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  hashSessionToken,
  newSessionToken,
} from '../../src/auth/session.js'

/**
 * 测试专用：直接落一条账号会话，免去走 setup/login 的 argon2 开销。
 * 会补齐目标账号所需的资料行与 users 行，使 FK 约束成立。
 */
export function seedAccountSession(
  repos: Repositories,
  userId = 'local',
  orgRole: 'admin' | 'member' = 'admin',
): string {
  if (!repos.userProfiles.get(userId)) repos.userProfiles.upsert(userId)
  if (!repos.users.get(userId)) {
    repos.users.create({
      id: userId,
      username: userId,
      passwordHash: null,
      orgRole,
      status: 'active',
      createdAt: new Date(),
    })
  }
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
  return token
}

/** 给请求头补上会话 cookie（已有 cookie 时不覆盖） */
export function withSessionCookie(init: RequestInit | undefined, token: string): RequestInit {
  const headers = new Headers(init?.headers)
  if (!headers.has('cookie')) headers.set('cookie', `${SESSION_COOKIE}=${token}`)
  return { ...init, headers }
}

/** cookie 头片段，供 WS 建连等处使用 */
export function sessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE}=${token}`
}

/**
 * 包装 createApp 产物：request 自动带上会话 cookie，其余成员（如 fetch）原样转发。
 * 让既有用例无需逐条改动即可通过全站准入闸。
 */
export function asAuthedApp<T extends object>(app: T, token: string): T {
  return new Proxy(app, {
    get(target, prop, receiver) {
      if (prop === 'request') {
        return (input: string | URL | Request, init?: RequestInit, ...rest: unknown[]) =>
          (target as { request: (...args: unknown[]) => Response }).request(
            input,
            withSessionCookie(init, token),
            ...rest,
          )
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
