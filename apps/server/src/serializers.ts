import {
  messagePayloadSchema,
  roomSettingsSchema,
  type MessageDto,
  type MessagePayload,
  type ModelConfig,
  type Persona,
  type Profile,
  type RoomDto,
  type RoomMemberDto,
  type RoomSummaryDto,
} from '@zebby/shared'
import type {
  MessageRow,
  ModelConfigRow,
  PersonaRow,
  RoomMemberRow,
  RoomRow,
  UserProfileRow,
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
    enabled: row.enabled,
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
function parseRoomSettings(json: string): RoomDto['settings'] {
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
    status: row.status,
    enabledClerk: row.enabledClerk,
    enabledFacilitator: row.enabledFacilitator,
    enabledDraftsperson: row.enabledDraftsperson,
    facilitatorPersonaId: row.facilitatorPersonaId,
    draftspersonPolicy: row.draftspersonPolicy,
    budgetTokens: row.budgetTokens,
    budgetCost: row.budgetCost,
    maxRounds: row.maxRounds,
    settings: parseRoomSettings(row.settingsJson),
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
    status: row.status,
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
