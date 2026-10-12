import type { Context, MiddlewareHandler } from 'hono'
import type { InviteLinkRow, Repositories, RoomMemberRow, RoomRow, UserRow } from '@zebby/db'
import type { InviteRejectReason, SessionKind } from '@zebby/shared'
import { ResponseError } from '../http.js'
import { requireUser, type AuthVariables } from '../auth/middleware.js'

type AuthContext = Context<{ Variables: AuthVariables }>

/** 房间级身份：房主 > 在席成员 > 临时访客 > 无 */
export type RoomRole = 'host' | 'member' | 'visitor' | 'none'

/** 当前请求在本室的身份；无会话、非本室访客、无席位账号一律 none */
export function roomRoleOf(repos: Repositories, room: RoomRow, c: AuthContext): RoomRole {
  const session = c.get('session')
  if (!session) return 'none'
  if (session.kind === 'visitor') {
    if (session.roomId !== room.id || !session.memberId) return 'none'
    const seat = repos.roomMembers.get(session.memberId)
    return seat && seat.roomId === room.id && !seat.leftAt ? 'visitor' : 'none'
  }
  const userId = session.userId
  if (!userId) return 'none'
  if (room.createdBy === userId) return 'host'
  return repos.roomMembers.listByRoom(room.id).some((m) => m.userId === userId) ? 'member' : 'none'
}

/**
 * 房间行动者：账号按 user 认席位，访客直接绑席位。
 * 消息落库与花茄投票据 voterKey 取行动者标识，账号为 userId、访客带前缀避免与账号 id 混淆。
 */
export interface RoomActor {
  kind: SessionKind
  userId: string | null
  memberId: string | null
  role: Exclude<RoomRole, 'none'>
  seat: RoomMemberRow | null
  voterKey: string
}

/** 取当前行动者；无会话 401，无本室权限 403 */
export function resolveRoomActor(repos: Repositories, room: RoomRow, c: AuthContext): RoomActor {
  const session = c.get('session')
  if (!session) throw new ResponseError(401, 'unauthorized', 'auth.unauthorized')
  const role = roomRoleOf(repos, room, c)
  if (role === 'none') throw new ResponseError(403, 'forbidden', 'auth.forbidden')
  if (session.kind === 'visitor') {
    const seat = repos.roomMembers.get(session.memberId!)!
    return {
      kind: 'visitor',
      userId: null,
      memberId: seat.id,
      role,
      seat,
      voterKey: `visitor:${seat.id}`,
    }
  }
  const seat =
    repos.roomMembers.listByRoom(room.id).find((m) => m.userId === session.userId!) ?? null
  return {
    kind: 'account',
    userId: session.userId,
    memberId: seat?.id ?? null,
    role,
    seat,
    voterKey: session.userId!,
  }
}

/** 仅房主可执行：关房、席位调整、摘要手改、起草签字、钉住 */
export function requireRoomHost(repos: Repositories, room: RoomRow, c: AuthContext): RoomActor {
  const actor = resolveRoomActor(repos, room, c)
  if (actor.role !== 'host') throw new ResponseError(403, 'forbidden', 'auth.forbidden')
  return actor
}

/** 在席者（房主/成员/访客）可执行：发言、投花扔番茄 */
export function requireRoomWriter(repos: Repositories, room: RoomRow, c: AuthContext): RoomActor {
  return resolveRoomActor(repos, room, c)
}

/** 账号专属：访客会话一律 403，无有效账号 401 */
export function requireAccountUser(c: AuthContext): UserRow {
  const session = c.get('session')
  if (!session) throw new ResponseError(401, 'unauthorized', 'auth.unauthorized')
  if (session.kind !== 'account') throw new ResponseError(403, 'forbidden', 'auth.forbidden')
  return requireUser(c)
}

/** 组织级资源（资料 / 模型配置 / 分身库）的账号闸 */
export function accountOnly(): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    if (c.get('session')?.kind === 'visitor') {
      throw new ResponseError(403, 'forbidden', 'auth.forbidden')
    }
    await next()
  }
}

/** 房间作用域闸：访客会话只能访问自己绑定的房间 */
export function visitorRoomScope(): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const session = c.get('session')
    const roomId = c.req.param('id')
    if (session?.kind === 'visitor' && roomId && session.roomId !== roomId) {
      throw new ResponseError(403, 'forbidden', 'auth.forbidden')
    }
    await next()
  }
}

/** 邀请链接可用性：返回拒绝原因，null 表示可用 */
export function inviteRejectReason(
  link: InviteLinkRow,
  room: RoomRow,
  now = new Date(),
): InviteRejectReason | null {
  if (link.revokedAt) return 'revoked'
  if (link.kind === 'one_time' && link.usedBy) return 'used'
  if (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) return 'expired'
  if (room.status !== 'open') return 'room_closed'
  return null
}
