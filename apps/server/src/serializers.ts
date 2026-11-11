import {
  messagePayloadSchema,
  modelCapabilitySchema,
  modelModalitySchema,
  parseSkillPackageMeta,
  parseSkillRequires,
  roomSettingsSchema,
  summaryBodySchema,
  taskOutputSpecSchema,
  taskValidationSchema,
  type AdminAccount,
  type AdminRoom,
  type AuthUser,
  type BoardItemDto,
  type DecisionDto,
  type Department,
  type EmbeddingConfig,
  type EvidenceDto,
  type EvidenceItemDto,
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
  type SkillDto,
  type SummaryVersionDto,
  type TaskDto,
  type TaskRunDto,
  type WriteProposalDto,
} from '@zebby/shared'
import { parseRolePermissions } from '@zebby/db'
import { z } from 'zod'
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
  RoomEvidenceRow,
  RoomMemberRow,
  RoomRow,
  RoomTaskRow,
  RoomTaskRunRow,
  RoomWriteProposalRow,
  SafeEmbeddingConfig,
  SkillRow,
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

/**
 * 能力参数以 JSON 文本落库：损坏或形状不符一律当作无参数，
 * 不让一条脏配置打断整个列表。
 */
function parseCapability(raw: string | null): ModelConfig['capability'] {
  if (!raw) return null
  try {
    const parsed = modelCapabilitySchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** 模态数组以 JSON 文本落库；存量行没有该字段时按 kind 给默认值 */
export function parseInputModalities(
  raw: string | null,
  kind: ModelConfig['kind'],
): ModelConfig['inputModalities'] {
  if (!raw) return kind === 'llm' ? ['text'] : []
  try {
    const parsed = z.array(modelModalitySchema).safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : kind === 'llm' ? ['text'] : []
  } catch {
    return kind === 'llm' ? ['text'] : []
  }
}

export function toModelConfigDto(row: Omit<ModelConfigRow, 'apiKeyEncrypted'>): ModelConfig {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    kind: row.kind,
    capability: parseCapability(row.capability),
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    modelName: row.modelName,
    priceInputPerMtok: row.priceInputPerMtok,
    priceOutputPerMtok: row.priceOutputPerMtok,
    numCtx: row.numCtx,
    contextBudget: row.contextBudget,
    providerPreset: row.providerPreset,
    inputModalities: parseInputModalities(row.inputModalities, row.kind),
    supportsTools: row.supportsTools,
    supportsReasoning: row.supportsReasoning,
    enabled: row.enabled,
    isDefault: row.isDefault,
    createdAt: row.createdAt.getTime(),
    archivedAt: row.archivedAt ? row.archivedAt.getTime() : null,
  }
}

export function toEmbeddingConfigDto(row: SafeEmbeddingConfig): EmbeddingConfig {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    modelName: row.modelName,
    dims: row.dims,
    enabled: row.enabled,
    createdAt: row.createdAt.getTime(),
  }
}

/** 证据卡投影：itemsJson 解析失败时退化为空列表，不毁时间线 */
export function toEvidenceDto(row: RoomEvidenceRow): EvidenceDto {
  let items: EvidenceItemDto[] = []
  try {
    const raw = JSON.parse(row.itemsJson) as unknown
    if (Array.isArray(raw)) {
      items = raw.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return []
        const item = entry as Record<string, unknown>
        if (typeof item.docId !== 'string' || typeof item.content !== 'string') return []
        return [
          {
            chunkIds: Array.isArray(item.chunkIds)
              ? item.chunkIds.filter((id): id is string => typeof id === 'string')
              : [],
            docId: item.docId,
            docTitle: typeof item.docTitle === 'string' ? item.docTitle : '',
            headingPath: typeof item.headingPath === 'string' ? item.headingPath : '',
            seq: typeof item.seq === 'number' ? item.seq : 0,
            content: item.content,
            pageNo: typeof item.pageNo === 'number' ? item.pageNo : null,
            score: typeof item.score === 'number' ? item.score : 0,
          },
        ]
      })
    }
  } catch {
    items = []
  }
  return {
    id: row.id,
    roomId: row.roomId,
    triggerMessageId: row.triggerMessageId,
    query: row.query,
    items,
    createdAt: row.createdAt.getTime(),
  }
}

/** AI 写作提案投影：正文随快照下发，确认弹窗需要预览 */
export function toWriteProposalDto(row: RoomWriteProposalRow): WriteProposalDto {
  return {
    id: row.id,
    roomId: row.roomId,
    messageId: row.messageId,
    personaId: row.personaId,
    dirName: row.dirName,
    fileName: row.fileName,
    title: row.title,
    content: row.content,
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
    defaultSeatRole: row.defaultSeatRole,
    voiceId: row.voiceId,
    archivedAt: row.archivedAt ? row.archivedAt.getTime() : null,
  }
}

/** 技能投影：正文随列表下发，技能库规模小且编辑页需要原文 */
export function toSkillDto(row: SkillRow): SkillDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    body: row.body,
    enabled: row.enabled,
    alwaysInject: row.alwaysInject,
    requires: parseSkillRequires(row.requiresJson),
    builtin: row.builtin,
    packageMeta: parseSkillPackageMeta(row.packageMeta),
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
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

/**
 * 为成员 DTO 批量注入头像引用：分身席查 persona.avatarRef，
 * 真人席查 user_profile.avatarRef。访客会话无账号级 API，
 * snapshot / members.updated 必须把头像塞进 DTO，
 * 前端才能在 personaById 为空时兜底渲染。
 */
export function decorateMembersWithAvatars(
  rows: RoomMemberRow[],
  repos: Repositories,
): RoomMemberDto[] {
  // 先批量取出涉及的 personaId / userId
  const personaIds = new Set<string>()
  const userIds = new Set<string>()
  for (const r of rows) {
    if (r.personaId) personaIds.add(r.personaId)
    if (r.userId) userIds.add(r.userId)
  }
  const personaAvatars = new Map<string, string | null>()
  for (const id of personaIds) {
    personaAvatars.set(id, repos.personas.get(id)?.avatarRef ?? null)
  }
  const profileAvatars = new Map<string, string | null>()
  for (const id of userIds) {
    profileAvatars.set(id, repos.userProfiles.get(id)?.avatarRef ?? null)
  }
  return rows.map((r) => ({
    ...toRoomMemberDto(r),
    avatarRef:
      r.personaId != null
        ? personaAvatars.get(r.personaId) ?? null
        : r.userId != null
          ? profileAvatars.get(r.userId) ?? null
          : null,
  }))
}

/* --------------------------------- 看板 --------------------------------- */

export function toBoardItemDto(
  row: BoardItemRow,
  decidedBy: string | null = null,
): BoardItemDto {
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
    decidedBy,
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
  // AI 写入的文档以分身 id 记账，展示名先按分身解析，避免为其凭空造出用户资料行
  const persona = repos.personas.get(row.uploaderId)
  return {
    id: row.id,
    roomId: row.roomId,
    title: row.title,
    mime: row.mime as RoomDocMime,
    size: asset?.size ?? 0,
    pinned: row.pinned,
    uploaderId: row.uploaderId,
    uploaderName: persona ? persona.name : repos.userProfiles.upsert(row.uploaderId).displayName,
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

/** 载荷中的正文：工具记录、纯状态行没有可展示文本 */
function payloadTextOf(payload: MessagePayload): string | null {
  return 'text' in payload ? (payload.text ?? null) : null
}

/**
 * 搜索命中片段：空白折叠后围绕首个命中词截取，越界补省略号。
 * 仅输出纯文本，不插入任何高亮标记。
 */
export function messageSearchSnippet(
  message: MessageDto,
  query: string,
  radius = 40,
): string {
  const raw = payloadTextOf(message.payload)
  if (!raw) return ''
  const text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const lower = text.toLowerCase()
  let at = -1
  let termLength = 0
  for (const term of query.trim().split(/\s+/).filter(Boolean)) {
    const idx = lower.indexOf(term.toLowerCase())
    if (idx !== -1 && (at === -1 || idx < at)) {
      at = idx
      termLength = term.length
    }
  }
  if (at === -1) {
    return text.length <= radius * 2 ? text : `${text.slice(0, radius * 2)}…`
  }
  const start = Math.max(0, at - radius)
  const end = Math.min(text.length, at + termLength + radius)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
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

/** 任务配置 → DTO；产出要求按协议解析，损坏的 JSON 退回空要求 */
export function toTaskDto(row: RoomTaskRow): TaskDto {
  const parsed = taskOutputSpecSchema.safeParse(safeJson(row.outputSpecJson))
  return {
    id: row.id,
    roomId: row.roomId,
    name: row.name,
    description: row.description,
    cronExpr: row.cronExpr,
    timezone: row.timezone,
    executorPersonaId: row.executorPersonaId,
    reviewMode: row.reviewMode,
    reviewerPersonaId: row.reviewerPersonaId,
    catchUp: row.catchUp,
    outputSpec: parsed.success ? parsed.data : {},
    enabled: row.enabled,
    nextRunAt: row.nextRunAt ? row.nextRunAt.getTime() : null,
    lastRunAt: row.lastRunAt ? row.lastRunAt.getTime() : null,
    lastRunStatus: row.lastRunStatus,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  }
}

/** 运行记录 → DTO；校验结果按协议解析，损坏时置空 */
export function toTaskRunDto(row: RoomTaskRunRow): TaskRunDto {
  const parsed = row.validationJson
    ? taskValidationSchema.safeParse(safeJson(row.validationJson))
    : null
  return {
    id: row.id,
    taskId: row.taskId,
    roomId: row.roomId,
    status: row.status,
    trigger: row.trigger,
    scheduledFor: row.scheduledFor ? row.scheduledFor.getTime() : null,
    startedAt: row.startedAt ? row.startedAt.getTime() : null,
    finishedAt: row.finishedAt ? row.finishedAt.getTime() : null,
    summaryText: row.summaryText,
    reportPath: row.reportPath,
    messageId: row.messageId,
    validation: parsed?.success ? parsed.data : null,
    error: row.error,
    degradedReason: row.degradedReason,
    reviewNote: row.reviewNote,
    createdAt: row.createdAt.getTime(),
  }
}

/** JSON 文本解析失败时返回 null，交给调用方退回缺省值 */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
