import type {
  workspaces,
  userProfiles,
  modelConfigs,
  personas,
  rooms,
  roomMembers,
  messages,
  eventLogs,
  boardItems,
  summaryVersions,
  decisions,
  decisionObjections,
  personaTags,
  users,
  sessions,
  inviteLinks,
  departments,
  roles,
  userRoles,
  systemSettings,
  skills,
  mcpServers,
  mcpTools,
  personaMcpTools,
  embeddingConfigs,
  docChunkVectors,
  roomTasks,
  roomTaskRuns,
  roomPlans,
  planSteps,
} from '../schema/index.js'

export type WorkspaceRow = typeof workspaces.$inferSelect
export type NewWorkspace = typeof workspaces.$inferInsert

export type UserProfileRow = typeof userProfiles.$inferSelect
export type UserProfilePatch = Partial<
  Omit<typeof userProfiles.$inferInsert, 'id' | 'createdAt'>
>

export type ModelConfigRow = typeof modelConfigs.$inferSelect
export type NewModelConfig = typeof modelConfigs.$inferInsert
export type ModelConfigPatch = Partial<
  Omit<NewModelConfig, 'id' | 'workspaceId' | 'createdAt'>
>

/** 对外投影：任何 API 响应都不得携带密钥字段 */
export type SafeModelConfig = Omit<ModelConfigRow, 'apiKeyEncrypted'>

export type EmbeddingConfigRow = typeof embeddingConfigs.$inferSelect
export type NewEmbeddingConfig = typeof embeddingConfigs.$inferInsert
export type EmbeddingConfigPatch = Partial<
  Omit<NewEmbeddingConfig, 'id' | 'workspaceId' | 'createdAt'>
>
/** 对外投影：任何 API 响应都不得携带密钥字段 */
export type SafeEmbeddingConfig = Omit<EmbeddingConfigRow, 'apiKeyEncrypted'>

export type DocChunkVectorRow = typeof docChunkVectors.$inferSelect
export type NewDocChunkVector = typeof docChunkVectors.$inferInsert

export type RoomTaskRow = typeof roomTasks.$inferSelect
export type NewRoomTask = typeof roomTasks.$inferInsert
/** 调度配置可改列；id/roomId/createdAt 不可变 */
export type RoomTaskPatch = Partial<Omit<RoomTaskRow, 'id' | 'roomId' | 'createdAt'>>

export type RoomTaskRunRow = typeof roomTaskRuns.$inferSelect
export type NewRoomTaskRun = typeof roomTaskRuns.$inferInsert
export type RoomTaskRunPatch = Partial<
  Pick<
    RoomTaskRunRow,
    | 'status'
    | 'startedAt'
    | 'finishedAt'
    | 'summaryText'
    | 'reportPath'
    | 'messageId'
    | 'validationJson'
    | 'error'
    | 'degradedReason'
    | 'reviewNote'
  >
>

export type RoomPlanRow = typeof roomPlans.$inferSelect
export type NewRoomPlan = typeof roomPlans.$inferInsert
export type RoomPlanPatch = Partial<Pick<RoomPlanRow, 'status' | 'reason' | 'finishedAt'>>

export type PlanStepRow = typeof planSteps.$inferSelect
export type NewPlanStep = typeof planSteps.$inferInsert
export type PlanStepPatch = Partial<
  Pick<PlanStepRow, 'status' | 'outputSummary' | 'error' | 'startedAt' | 'finishedAt'>
>

export type PersonaRow = typeof personas.$inferSelect
export type NewPersona = Omit<typeof personas.$inferInsert, 'id' | 'createdAt' | 'nameKey'>
export type PersonaPatch = Partial<
  Pick<
    PersonaRow,
    'name' | 'avatarKind' | 'avatarRef' | 'personality' | 'modelConfigId' | 'defaultSeatRole'
  >
>

export type RoomRow = typeof rooms.$inferSelect
export type NewRoom = typeof rooms.$inferInsert
export type RoomPatch = Partial<
  Omit<RoomRow, 'id' | 'workspaceId' | 'createdAt'>
>

export type RoomMemberRow = typeof roomMembers.$inferSelect
export type NewRoomMember = typeof roomMembers.$inferInsert

export type MessageRow = typeof messages.$inferSelect
export type NewMessage = typeof messages.$inferInsert
/** 流式推进/完成时允许更新的消息列 */
export type MessagePatch = Partial<
  Pick<
    MessageRow,
    | 'type'
    | 'payloadJson'
    | 'status'
    | 'tokensIn'
    | 'tokensOut'
    | 'cachedInTokens'
    | 'cost'
    | 'costEstimated'
  >
>

export type McpServerRow = typeof mcpServers.$inferSelect
export type NewMcpServer = Omit<typeof mcpServers.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>
export type McpServerPatch = Partial<
  Omit<McpServerRow, 'id' | 'workspaceId' | 'createdAt'>
>
/** 对外投影：任何 API 响应都不得携带 env / headers 密文 */
export type SafeMcpServer = Omit<McpServerRow, 'envEncrypted' | 'headersEncrypted'>

export type McpToolRow = typeof mcpTools.$inferSelect
export type PersonaMcpToolRow = typeof personaMcpTools.$inferSelect

export type EventLogRow = typeof eventLogs.$inferSelect
export type NewEventLog = typeof eventLogs.$inferInsert

export type BoardItemRow = typeof boardItems.$inferSelect
export type NewBoardItem = typeof boardItems.$inferInsert
export type BoardItemPatch = Partial<
  Pick<
    BoardItemRow,
    'content' | 'status' | 'assigneeKind' | 'assigneeRef' | 'note' | 'decidedAt'
  >
>

export type SummaryVersionRow = typeof summaryVersions.$inferSelect
export type NewSummaryVersion = typeof summaryVersions.$inferInsert

export type DecisionRow = typeof decisions.$inferSelect
export type NewDecision = typeof decisions.$inferInsert
export type DecisionObjectionRow = typeof decisionObjections.$inferSelect
export type NewDecisionObjection = typeof decisionObjections.$inferInsert

export type PersonaTagRow = typeof personaTags.$inferSelect
/** 花/番茄（与 schema text 枚举同步） */
export type ReactionKind = 'flower' | 'tomato'

export type UserRow = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
export type UserPatch = Partial<
  Pick<UserRow, 'username' | 'passwordHash' | 'orgRole' | 'status' | 'departmentId'>
>

export type SessionRow = typeof sessions.$inferSelect
export type NewSession = typeof sessions.$inferInsert

export type InviteLinkRow = typeof inviteLinks.$inferSelect
export type NewInviteLink = typeof inviteLinks.$inferInsert

export type DepartmentRow = typeof departments.$inferSelect
export type NewDepartment = typeof departments.$inferInsert
export type DepartmentPatch = Partial<Pick<DepartmentRow, 'name' | 'parentId' | 'sortOrder'>>

export type RoleRow = typeof roles.$inferSelect
export type NewRole = typeof roles.$inferInsert
export type RolePatch = Partial<Pick<RoleRow, 'name' | 'permissionsJson'>>

export type UserRoleRow = typeof userRoles.$inferSelect

export type SystemSettingRow = typeof systemSettings.$inferSelect

export type SkillRow = typeof skills.$inferSelect
export type NewSkill = Omit<typeof skills.$inferInsert, 'id' | 'createdAt' | 'updatedAt' | 'archivedAt'>
export type SkillPatch = Partial<
  Pick<
    SkillRow,
    | 'name'
    | 'description'
    | 'body'
    | 'enabled'
    | 'alwaysInject'
    | 'requiresJson'
    | 'packagePath'
    | 'packageHash'
    | 'packageMeta'
  >
>
