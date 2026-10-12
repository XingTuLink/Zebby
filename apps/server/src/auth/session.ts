import { createHash, randomBytes } from 'node:crypto'
import type { Repositories, SessionRow } from '@zebby/db'

/** 会话 cookie 名；明文 token 只存在于 cookie，库内主键为其哈希 */
export const SESSION_COOKIE = 'zebby_session'

/** 会话有效期缺省 30 天；访客会话固定取此值，账号会话以 session.accountTtlDays 配置为准 */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** 账号会话有效期（毫秒）：读取系统配置，缺省 30 天 */
export function accountSessionTtlMs(repos: Repositories): number {
  return repos.systemSettings.get('session.accountTtlDays') * 24 * 60 * 60 * 1000
}

/** 生成会话 token（URL 安全的随机串） */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** 从 Cookie 头按名取值；同名多次出现取最后一个 */
export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null
  let found: string | null = null
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    if (part.slice(0, idx).trim() === name) found = part.slice(idx + 1).trim()
  }
  return found
}

/** 校验会话：不存在、已撤销、已过期一律视为无效 */
export function resolveSession(
  repos: Repositories,
  token: string | null,
  at = new Date(),
): SessionRow | null {
  if (!token) return null
  const row = repos.sessions.get(hashSessionToken(token))
  if (!row || row.revokedAt) return null
  if (row.expiresAt.getTime() <= at.getTime()) return null
  return row
}

export function sessionCookie(token: string, maxAgeSeconds = SESSION_TTL_MS / 1000): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`
}

/** 登出响应头：立即失效客户端 cookie */
export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

/** 建立一条账号会话；返回明文 token（仅此一次可见）与本次有效期，供 cookie 对齐 */
export function issueAccountSession(
  repos: Repositories,
  userId: string,
  at = new Date(),
): { token: string; ttlMs: number } {
  const ttlMs = accountSessionTtlMs(repos)
  const token = newSessionToken()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'account',
    userId,
    roomId: null,
    memberId: null,
    createdAt: at,
    lastSeenAt: at,
    expiresAt: new Date(at.getTime() + ttlMs),
    revokedAt: null,
  })
  return { token, ttlMs }
}

/** 建立一条访客会话：仅绑定单一房间内的临时席位，有效期固定 30 天 */
export function issueVisitorSession(
  repos: Repositories,
  input: { roomId: string; memberId: string },
  at = new Date(),
): string {
  const token = newSessionToken()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'visitor',
    userId: null,
    roomId: input.roomId,
    memberId: input.memberId,
    createdAt: at,
    lastSeenAt: at,
    expiresAt: new Date(at.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return token
}

/** argon2id 口令哈希（Bun 内建，零外部依赖） */
export function hashPassword(plain: string): Promise<string> {
  return Bun.password.hash(plain, { algorithm: 'argon2id' })
}

/** 口令校验：哈希损坏等异常一律判为不匹配 */
export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await Bun.password.verify(plain, hash)
  } catch {
    return false
  }
}
