import { randomUUID } from 'node:crypto'
import type { Hono } from 'hono'
import {
  INVITE_TTL_MAX_MINUTES,
  INVITE_TTL_MIN_MINUTES,
  inviteLinkCreateSchema,
  invitePreviewSchema,
  joinInviteRequestSchema,
  joinInviteResponseSchema,
  inviteLinkListSchema,
} from '@zebby/shared'
import type { Repositories, RoomRow } from '@zebby/db'
import { ResponseError, errorEnvelope, readJson } from '../http.js'
import { requireUserId, type AuthVariables } from '../auth/middleware.js'
import {
  hashSessionToken,
  issueVisitorSession,
  newSessionToken,
  sessionCookie,
} from '../auth/session.js'
import { inviteRejectReason, requireRoomPermission } from '../domain/access.js'
import { toInviteLinkDto, toRoomDto, toRoomMemberDto } from '../serializers.js'
import type { RoomSessionManager } from '../session/room-session.js'

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/**
 * 挂载准入相关路由：
 * - 房主管理本房邀请链接（创建 / 列出 / 作废）
 * - 公开预览邀请链接可用性
 * - 访客凭链接自命名进场，换取访客会话
 */
export function registerInviteRoutes(
  app: Hono<{ Variables: AuthVariables }>,
  repos: Repositories,
  requireRoom: (id: string) => RoomRow,
  manager?: RoomSessionManager,
): void {
  app.post('/api/rooms/:id/invite-links', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomPermission(repos, room, c, 'room.invite')
    if (room.status !== 'open') throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    const parsed = inviteLinkCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const now = new Date()
    const token = newSessionToken()
    // 未手填 ttl 时取系统配置缺省，再统一钳制到允许区间
    const ttlMinutes = clamp(
      parsed.data.ttlMinutes ?? repos.systemSettings.get('invite.defaultTtlMinutes'),
      INVITE_TTL_MIN_MINUTES,
      INVITE_TTL_MAX_MINUTES,
    )
    const row = repos.inviteLinks.create({
      roomId: room.id,
      tokenHash: hashSessionToken(token),
      kind: parsed.data.kind,
      expiresAt: parsed.data.kind === 'ttl' ? new Date(now.getTime() + ttlMinutes * 60_000) : null,
      usedBy: null,
      revokedAt: null,
      createdBy: requireUserId(c),
      createdAt: now,
    })
    // 明文 token 仅此一次返回，库内只有哈希
    return c.json(toInviteLinkDto(row, now, token), 201)
  })

  app.get('/api/rooms/:id/invite-links', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomPermission(repos, room, c, 'room.invite')
    const now = new Date()
    return c.json(
      inviteLinkListSchema.parse({
        links: repos.inviteLinks.listByRoom(room.id).map((r) => toInviteLinkDto(r, now)),
      }),
    )
  })

  app.delete('/api/rooms/:id/invite-links/:linkId', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomPermission(repos, room, c, 'room.invite')
    const link = repos.inviteLinks.get(c.req.param('linkId'))
    if (!link || link.roomId !== room.id) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    return c.json(toInviteLinkDto(repos.inviteLinks.revoke(link.id)!, new Date()))
  })

  app.get('/api/invite/:token', (c) => {
    const link = repos.inviteLinks.findByTokenHash(hashSessionToken(c.req.param('token')))
    const room = link ? repos.rooms.get(link.roomId) : null
    if (!link || !room) return errorEnvelope(c, 404, 'not_found', 'invite.notFound')
    const reason = inviteRejectReason(link, room)
    return c.json(
      invitePreviewSchema.parse({
        roomId: room.id,
        roomTitle: room.title,
        mode: room.mode,
        kind: link.kind,
        valid: reason === null,
        reason,
      }),
    )
  })

  app.post('/api/invite/:token/join', async (c) => {
    const link = repos.inviteLinks.findByTokenHash(hashSessionToken(c.req.param('token')))
    const room = link ? repos.rooms.get(link.roomId) : null
    if (!link || !room) throw new ResponseError(404, 'not_found', 'invite.notFound')
    const reason = inviteRejectReason(link, room)
    if (reason) throw new ResponseError(409, reason, `invite.${reason}`)

    // 已登录账号不降级为访客、不重复建席位：仅回房间详情，席位取既有
    const session = c.get('session')
    if (session?.kind === 'account' && session.userId) {
      const seat = repos.roomMembers.listByRoom(room.id).find((m) => m.userId === session.userId)
      return c.json(
        joinInviteResponseSchema.parse({
          room: toRoomDto(room),
          members: repos.roomMembers.listByRoom(room.id).map(toRoomMemberDto),
          memberId: seat?.id ?? null,
        }),
      )
    }

    const parsed = joinInviteRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const memberId = randomUUID()
    // 一次性链接先原子消费占位：并发进场时只有首位拿到席位
    if (link.kind === 'one_time') {
      const consumed = repos.inviteLinks.consumeOneTime(link.id, memberId)
      if (!consumed) throw new ResponseError(409, 'used', 'invite.used')
    }
    repos.roomMembers.create({
      id: memberId,
      roomId: room.id,
      memberKind: 'human',
      personaId: null,
      userId: null,
      displayName: parsed.data.displayName,
      seatRole: null,
      isTempVisitor: true,
      online: false,
      costOwnerKind: 'config',
      costOwnerRef: '',
    })
    manager?.broadcastMembers(room.id)
    c.header(
      'set-cookie',
      sessionCookie(issueVisitorSession(repos, { roomId: room.id, memberId })),
    )
    return c.json(
      joinInviteResponseSchema.parse({
        room: toRoomDto(room),
        members: repos.roomMembers.listByRoom(room.id).map(toRoomMemberDto),
        memberId,
      }),
      201,
    )
  })
}
