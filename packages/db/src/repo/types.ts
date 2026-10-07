import type {
  workspaces,
  userProfiles,
  modelConfigs,
  personas,
  rooms,
  roomMembers,
  messages,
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

export type PersonaRow = typeof personas.$inferSelect
export type NewPersona = Omit<typeof personas.$inferInsert, 'id' | 'createdAt' | 'nameKey'>
export type PersonaPatch = Partial<
  Pick<PersonaRow, 'name' | 'avatarKind' | 'avatarRef' | 'personality' | 'modelConfigId'>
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
    'payloadJson' | 'status' | 'tokensIn' | 'tokensOut' | 'cost' | 'costEstimated'
  >
>
