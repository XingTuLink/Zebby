import {
  messagePayloadSchema,
  roomSettingsSchema,
  summaryBodySchema,
  type AdminAccount,
  type AdminRoom,
  type AuthUser,
  type BoardItemDto,
  type DecisionDto,
  type Department,
  type InviteLink,
  type MessageDto,
  type MessagePayload,
  type ModelConfig,
  type Persona,
  type Profile,
  type Role,
  type RoomDto,
  type RoomMemberDto,
  type RoomDocDto,
  type RoomDocMime,
  type RoomSummaryDto,
  type SummaryVersionDto,
} from '@zebby/shared'
import { parseRolePermissions } from '@zebby/db'
import type {
  BoardItemRow,
  DecisionRow,
  DepartmentRow,
  InviteLinkRow,
  MessageRow,
  ModelConfigRow,
  PersonaRow,
  Repositories,
  RoleRow,
  RoomDocRow,
  RoomMemberRow,
  RoomRow,
  SummaryVersionRow,
  UserProfileRow,
  UserRow,
} from '@zebby/db'

export function toProfileDto(row: UserProfileRow): Profile {
  return {
    id: row.id,
    displayName: row.displayName,
    avatarKind: row.avatarKind,
    avatarRef: row.avatarRef,
    bio: row.bio,
    contact: row.contact,
    contactVisibility: row.contactVisibility,
  }
}

/** 账号投影：展示名与头像取自资料行（缺失则回落到用户名/空头像） */
export function toAuthUserDto(repos: Repositories, row: UserRow): AuthUser {
  const profile = repos.userProfiles.upsert(row.id)
  return {
    id: row.id,
    username: row.username,
    orgRole: row.orgRole,
    displayName: profile.displayName,
    avatarRef: profile.avatarRef,
  }
}

export function toModelConfigDto(row: Omit<ModelConfigRow, 'apiKeyEncrypted'>): ModelConfig {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    modelName: row.modelName,
    priceInputPerMtok: row.priceInputPerMtok,
    priceOutputPerMtok: row.priceOutputPerMtok,
    numCtx: row.numCtx,
    enabled: row.enabled,
    isDefault: row.isDefault,
    createdAt: row.createdAt.getTime(),
  }
}

export function toPersonaDto(row: PersonaRow): Persona {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    modelConfigId: row.modelConfigId,
    name: row.name,
    nameKey: row.nameKey,
    avatarKind: row.avatarKind,
    avatarRef: row.avatarRef,
    personality: row.personality,
    archivedAt: row.archivedAt ? row.archivedAt.getTime() : null,
  }
}

/* --------------------------------- 房间 --------------------------------- */

/** settings 口袋容忍未来版本写入的未知键：解析失败降级为空设置 */
export function parseRoomSettingsJson(json: string): RoomDto['settings'] {
  try {
    return roomSettingsSchema.parse(JSON.parse(json))
  } catch {
    return {}
  }
}

export function toRoomDto(row: RoomRow): RoomDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    mode: row.mode,
    template: (row.template as RoomDto['template']) ?? null,
    status: row.status,
    enabledClerk: row.enabledClerk,
    enabledFacilitator: row.enabledFacilitator,
    enabledDraftsperson: row.enabledDraftsperson,
    facilitatorPersonaId: row.facilitatorPersonaId,
    draftspersonPolicy: row.draftspersonPolicy,
    budgetTokens: row.budgetTokens,
    budgetCost: row.budgetCost,
    maxRounds: row.maxRounds,
    settings: parseRoomSettingsJson(row.settingsJson),
    departmentId: row.departmentId,
    passwordSet: row.passwordHash !== null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.getTime(),
    closedAt: row.closedAt ? row.closedAt.getTime() : null,
    archivedAt: row.archivedAt ? row.archivedAt.getTime() : null,
  }
}

export function toRoomSummaryDto(row: RoomRow): RoomSummaryDto {
  return {
    id: row.id,
    title: row.title,
    mode: row.mode,
    template: (row.template as RoomSummaryDto['template']) ?? null,
    status: row.status,
    departmentId: row.departmentId,
    passwordSet: row.passwordHash !== null,
    createdAt: row.createdAt.getTime(),
    closedAt: row.closedAt ? row.closedAt.getTime() : null,
  }
}

export function toRoomMemberDto(row: RoomMemberRow): RoomMemberDto {
  return {
    id: row.id,
    roomId: row.roomId,
    memberKind: row.memberKind,
    personaId: row.personaId,
    userId: row.userId,
    displayName: row.displayName,
    seatRole: row.seatRole as RoomMemberDto['seatRole'],
    isTempVisitor: row.isTempVisitor,
    online: row.online,
  }
}

/* --------------------------------- 看板 --------------------------------- */

export function toBoardItemDto(row: BoardItemRow): BoardItemDto {
  return {
    id: row.id,
    content: row.content,
    sourceMessageId: row.sourceMessageId,
    raisedBy: row.raisedBy,
    raisedAt: row.raisedAt.getTime(),
    status: row.status,
    assigneeKind: row.assigneeKind,
    assigneeRef: row.assigneeRef,
    decidedAt: row.decidedAt ? row.decidedAt.getTime() : null,
    note: row.note,
  }
}

/* --------------------------------- 摘要 --------------------------------- */

/** 摘要正文落库/读取边界：坏 JSON 不应出现，出现时抛错由压缩流程保留旧版 */
export function toSummaryVersionDto(row: SummaryVersionRow): SummaryVersionDto {
  const body = summaryBodySchema.parse(JSON.parse(row.bodyJson))
  const pinnedIds = JSON.parse(row.pinnedIdsJson)
  return {
    id: row.id,
    version: row.version,
    source: row.source,
    body,
    pinnedIds: Array.isArray(pinnedIds) ? pinnedIds.filter((x): x is string => typeof x === 'string') : [],
    createdBy: row.createdBy,
    createdAt: row.createdAt.getTime(),
    supersededAt: row.supersededAt ? row.supersededAt.getTime() : null,
  }
}

/** 摘要正文渲染为 ContextBuilder 注入文本（三段） */
export function summaryBodyToText(dto: SummaryVersionDto): string {
  const b = dto.body
  const lines: string[] = []
  if (b.facts.length > 0) lines.push('已确认事实：', ...b.facts.map((f) => `- ${f}`))
  if (b.disagreements.length > 0) {
    lines.push(
      '未决分歧（不得写成共识）：',
      ...b.disagreements.map((d) => `- ${d.party}：${d.claim}`),
    )
  }
  if (b.openQuestions.length > 0) {
    lines.push('待验证问题：', ...b.openQuestions.map((q) => `- ${q}`))
  }
  return lines.join('\n')
}

/* ------------------------------ 房间工作区 ------------------------------ */

/** 工作区文档投影：字节大小取自资产行，上传者展示名取自资料行 */
export function toRoomDocDto(repos: Repositories, row: RoomDocRow): RoomDocDto {
  const asset = row.assetId ? repos.fileAssets.get(row.assetId) : null
  return {
    id: row.id,
    roomId: row.roomId,
    title: row.title,
    mime: row.mime as RoomDocMime,
    size: asset?.size ?? 0,
    pinned: row.pinned,
    uploaderId: row.uploaderId,
    uploaderName: repos.userProfiles.upsert(row.uploaderId).displayName,
    status: row.status,
    createdAt: row.createdAt.getTime(),
  }
}

/* -------------------------------- 决议 -------------------------------- */

/** 装载决议 DTO：异议原文逐条附后，异议人展示名解析到席位/分身 */
export function loadDecisionDto(repos: Repositories, row: DecisionRow, roomId: string): DecisionDto {
  const members = repos.roomMembers.listByRoom(roomId)
  const objections = repos.decisions.listObjections(row.id).map((o) => ({
    id: o.id,
    raiserKind: o.raiserKind,
    raiserId: o.raiserId,
    raiserName:
      o.raiserKind === 'persona'
        ? (repos.personas.get(o.raiserId)?.name ?? o.raiserId)
        : (members.find((m) => m.userId === o.raiserId)?.displayName ?? o.raiserId),
    content: o.content,
    createdAt: o.createdAt.getTime(),
  }))
  return {
    id: row.id,
    roomId,
    body: row.body,
    status: row.status,
    windowExpiresAt: row.windowExpiresAt ? row.windowExpiresAt.getTime() : null,
    signedBy: row.signedBy,
    signedAt: row.signedAt ? row.signedAt.getTime() : null,
    createdAt: row.createdAt.getTime(),
    objections,
  }
}

/* --------------------------------- 消息 --------------------------------- */

/** 落库载荷必须始终是合法判别联合；此处 parse 是存储边界的最后一道闸 */
export function toMessageDto(row: MessageRow): MessageDto {
  const payload = messagePayloadSchema.parse(JSON.parse(row.payloadJson)) as MessagePayload
  return {
    id: row.id,
    roomId: row.roomId,
    senderKind: row.senderKind,
    senderId: row.senderId,
    personaId: row.personaId,
    type: row.type,
    payload,
    status: row.status,
    pinned: row.pinned,
    threadRootId: row.threadRootId,
    replyToId: row.replyToId,
    tokensIn: row.tokensIn,
    tokensOut: row.tokensOut,
    cost: row.cost,
    costEstimated: row.costEstimated,
    modelConfigId: row.modelConfigId,
    createdAt: row.createdAt.getTime(),
  }
}

/* -------------------------------- 邀请链接 -------------------------------- */

/** 链接状态：撤销 > 已用 > 过期 > 生效（按此优先级判定） */
export function inviteLinkStatus(row: InviteLinkRow, now = new Date()): InviteLink['status'] {
  if (row.revokedAt) return 'revoked'
  if (row.kind === 'one_time' && row.usedBy) return 'used'
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return 'expired'
  return 'active'
}

/** 邀请链接投影：明文 token 仅由调用方在创建响应中传入一次 */
export function toInviteLinkDto(
  row: InviteLinkRow,
  now = new Date(),
  token: string | null = null,
): InviteLink {
  return {
    id: row.id,
    roomId: row.roomId,
    kind: row.kind,
    status: inviteLinkStatus(row, now),
    token,
    usedBy: row.usedBy,
    expiresAt: row.expiresAt ? row.expiresAt.getTime() : null,
    revokedAt: row.revokedAt ? row.revokedAt.getTime() : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.getTime(),
  }
}

/* ------------------------------- 管理后台 ------------------------------- */

/** 后台账号投影：展示名取自资料行、角色取所挂角色 id 列表 */
export function toAdminAccountDto(repos: Repositories, row: UserRow): AdminAccount {
  return {
    id: row.id,
    username: row.username,
    displayName: repos.userProfiles.upsert(row.id).displayName,
    orgRole: row.orgRole,
    status: row.status,
    departmentId: row.departmentId,
    roleIds: repos.roles.listByUser(row.id).map((r) => r.id),
    createdAt: row.createdAt.getTime(),
  }
}

export function toDepartmentDto(row: DepartmentRow): Department {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parentId,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.getTime(),
  }
}

export function toRoleDto(row: RoleRow): Role {
  return {
    id: row.id,
    name: row.name,
    isBuiltin: row.isBuiltin,
    permissions: parseRolePermissions(row.permissionsJson),
    createdAt: row.createdAt.getTime(),
  }
}

export function toAdminRoomDto(row: RoomRow): AdminRoom {
  return {
    id: row.id,
    title: row.title,
    mode: row.mode,
    status: row.status,
    departmentId: row.departmentId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.getTime(),
    closedAt: row.closedAt ? row.closedAt.getTime() : null,
  }
}
