export { openDatabase } from './client.js'
export type { Db, OpenedDatabase, OpenDatabaseOptions } from './client.js'
export { buildFtsMatch, searchRoomMessages, syncMessageFts, tokenizeForFts } from './search.js'
export type { MessageSearchHit } from './search.js'
export * as schema from './schema/index.js'
export { createRepositories } from './repo/index.js'
export {
  WorkspaceRepository,
  UserProfileRepository,
  ModelConfigRepository,
  PersonaRepository,
  RoomRepository,
  RoomMemberRepository,
  MessageRepository,
  toSafeModelConfig,
  normalizePersonaName,
  UniqueViolationError,
  ForeignKeyViolationError,
} from './repo/index.js'
export type {
  Repositories,
  WorkspaceRow,
  NewWorkspace,
  UserProfileRow,
  UserProfilePatch,
  ModelConfigRow,
  NewModelConfig,
  ModelConfigPatch,
  SafeModelConfig,
  PersonaRow,
  NewPersona,
  PersonaPatch,
  RoomRow,
  NewRoom,
  RoomPatch,
  RoomMemberRow,
  NewRoomMember,
  MessageRow,
  NewMessage,
  MessagePatch,
} from './repo/index.js'
