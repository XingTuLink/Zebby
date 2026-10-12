import { z } from 'zod'
import { inviteLinkKindSchema, roomModeSchema } from './enums.js'
import { NAME_MAX } from './settings.js'
import { roomDtoSchema, roomMemberDtoSchema } from './room.js'

/** 邀请链接状态：撤销 / 已用（一次性）/ 过期（ttl）/ 生效 */
export const inviteLinkStatusSchema = z.enum(['active', 'used', 'expired', 'revoked'])
export type InviteLinkStatus = z.infer<typeof inviteLinkStatusSchema>

/** 链接不可用原因；null 表示当前可用 */
export const inviteRejectReasonSchema = z.enum(['expired', 'revoked', 'used', 'room_closed'])
export type InviteRejectReason = z.infer<typeof inviteRejectReasonSchema>

/** 邀请链接对外投影：绝不携带 token 哈希；明文 token 仅创建响应返回一次 */
export const inviteLinkSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  kind: inviteLinkKindSchema,
  status: inviteLinkStatusSchema,
  /** 明文 token：仅创建响应出现一次；列表/预览恒为 null */
  token: z.string().nullable(),
  /** 一次性链接的消耗席位 id；未被消耗或 ttl 链接为 null */
  usedBy: z.string().nullable(),
  /** ttl 链接到期时间；one_time 为 null */
  expiresAt: z.number().int().nullable(),
  revokedAt: z.number().int().nullable(),
  createdBy: z.string(),
  createdAt: z.number().int(),
})
export type InviteLink = z.infer<typeof inviteLinkSchema>

export const inviteLinkCreateSchema = z
  .object({
    kind: inviteLinkKindSchema,
    /** ttl 有效分钟数（服务端钳制到 5..10080，缺省 1440）；one_time 忽略 */
    ttlMinutes: z.number().int().positive().max(1_000_000).optional(),
  })
  .strict()
export type InviteLinkCreate = z.infer<typeof inviteLinkCreateSchema>

export const inviteLinkListSchema = z.object({ links: z.array(inviteLinkSchema) })
export type InviteLinkList = z.infer<typeof inviteLinkListSchema>

/** 公开预览：不暴露房间内容，仅房间名与链接可用性 */
export const invitePreviewSchema = z.object({
  roomId: z.string(),
  roomTitle: z.string(),
  mode: roomModeSchema,
  kind: inviteLinkKindSchema,
  valid: z.boolean(),
  reason: inviteRejectReasonSchema.nullable(),
})
export type InvitePreview = z.infer<typeof invitePreviewSchema>

/** 访客进场请求：为临时席位取名 */
export const joinInviteRequestSchema = z
  .object({ displayName: z.string().trim().min(1).max(NAME_MAX) })
  .strict()
export type JoinInviteRequest = z.infer<typeof joinInviteRequestSchema>

/** 进场结果：房间详情 + 当前身份席位（账号在本室无席位时为 null） */
export const joinInviteResponseSchema = z.object({
  room: roomDtoSchema,
  members: z.array(roomMemberDtoSchema),
  memberId: z.string().nullable(),
})
export type JoinInviteResponse = z.infer<typeof joinInviteResponseSchema>
