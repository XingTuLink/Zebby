import type { Context, MiddlewareHandler } from 'hono'
import type {
  InviteLinkRow,
  Repositories,
  RoomMemberRow,
  RoomRow,
  SessionRow,
  UserRow,
} from '@zebby/db'
import type { InviteRejectReason, PermissionKey, SessionKind } from '@zebby/shared'
import { ResponseError } from '../http.js'
import { requireUser, type AuthVariables } from '../auth/middleware.js'

type AuthContext = Context<{ Variables: AuthVariables }>

/** 房间级身份：房主 > 在席成员 > 临时访客 > 无 */
export type RoomRole = 'host' | 'member' | 'visitor' | 'none'

/**
 * 账号对单房的可见判定：组织管理员全量；无归属房间全组织可见；
 * 其余按部门精确匹配（不沿部门树继承）；房主与在席账号始终可见自己在席的房间。
 */
function accountRoomVisible(
  repos: Repositories,
  room: RoomRow,
  user: UserRow,
  seatedRoomIds?: ReadonlySet<string>,
): boolean {
  if (user.orgRole === 'admin') return true
  if (room.createdBy === user.id) return true
  if (room.departmentId === null) return true
  if (room.departmentId === user.departmentId) return true
  const seated = seatedRoomIds ?? new Set(repos.roomMembers.listActiveRoomIdsByUser(user.id))
  return seated.has(room.id)
}

/** 会话对房间是否可见：访客仅其绑定房间，账号按部门与在席关系判定 */
export function canSeeRoom(
  repos: Repositories,
  room: RoomRow,
  session: SessionRow,
  user: UserRow | null,
): boolean {
  if (session.kind === 'visitor') return session.roomId === room.id
  if (!user || user.status !== 'active') return false
  return accountRoomVisible(repos, room, user)
}

/** 列表批量过滤：账号在席房间只查一次；无有效账号返回空表 */
export function filterVisibleRooms(
  repos: Repositories,
  rooms: RoomRow[],
  session: SessionRow,
  user: UserRow | null,
): RoomRow[] {
  if (session.kind === 'visitor') {
    return rooms.filter((r) => r.id === session.roomId)
  }
  if (!user || user.status !== 'active') return []
  const seated = new Set(repos.roomMembers.listActiveRoomIdsByUser(user.id))
  return rooms.filter((r) => accountRoomVisible(repos, r, user, seated))
}

/**
 * 房间存在性与可见范围统一闸：房间不存在或不可见一律 404，
 * 不向前端暴露房间是否存在。访客越界由前置的 visitorRoomScope 判 403。
 */
export function requireRoomVisible(
  repos: Repositories,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const session = c.get('session')
    const roomId = c.req.param('id')
    const room = roomId ? repos.rooms.get(roomId) : null
    if (!session || !room || !canSeeRoom(repos, room, session, c.get('user'))) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    await next()
  }
}

/**
 * 会话是否已解锁该房间：读会话上的解锁清单，坏数据视为未解锁。
 * 供 HTTP 闸与 WS 握手共用同一判定。
 */
export function roomUnlocked(session: SessionRow, roomId: string): boolean {
  try {
    const value: unknown = JSON.parse(session.unlockedRoomsJson)
    return Array.isArray(value) && value.includes(roomId)
  } catch {
    return false
  }
}

/**
 * 房间入口口令闸：账号会话在房间已设密码且未解锁时一律 403。
 * 访客凭邀请链接进场不重复要求；房主对自己的房间豁免；
 * 验密端点自身放行，否则前端无从提交口令。
 */
export function requireRoomUnlocked(
  repos: Repositories,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const session = c.get('session')
    const roomId = c.req.param('id')
    const room = roomId ? repos.rooms.get(roomId) : null
    if (session && room && session.kind === 'account' && room.passwordHash) {
      const isHost = session.userId !== null && room.createdBy === session.userId
      const bypass = isHost || roomUnlocked(session, room.id)
      if (!bypass && c.req.path !== `/api/rooms/${room.id}/password/verify`) {
        throw new ResponseError(403, 'password_required', 'room.passwordRequired')
      }
    }
    await next()
  }
}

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

/** 账号权限点判定：组织角色 admin 短路为全量，其余取所挂角色的权限并集 */
export function hasPermission(repos: Repositories, user: UserRow, key: PermissionKey): boolean {
  if (user.orgRole === 'admin') return true
  return repos.roles.permissionsOfUser(user.id).includes(key)
}

/**
 * 房间级权限点闸：房主对自己房间豁免，其余账号需持有指定权限点；
 * 访客与无账号会话一律拒绝。用于邀请管理、纪要导出等房主天然可做、
 * 同时允许组织授权角色代行的动作。
 */
export function requireRoomPermission(
  repos: Repositories,
  room: RoomRow,
  c: AuthContext,
  key: PermissionKey,
): UserRow {
  const user = requireAccountUser(c)
  if (room.createdBy !== user.id && !hasPermission(repos, user, key)) {
    throw new ResponseError(403, 'forbidden', 'auth.forbidden')
  }
  return user
}

/** 权限点闸：访客 403、无账号 401、权限不足 403 */
export function requirePermission(
  repos: Repositories,
  key: PermissionKey,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const user = requireAccountUser(c)
    if (!hasPermission(repos, user, key)) {
      throw new ResponseError(403, 'forbidden', 'auth.forbidden')
    }
    await next()
  }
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
