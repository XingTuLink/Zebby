import type { Db } from '../client.js'
import { WorkspaceRepository } from './workspace.repo.js'
import { UserProfileRepository } from './user-profile.repo.js'
import { ModelConfigRepository } from './model-config.repo.js'
import { PersonaRepository } from './persona.repo.js'
import { RoomRepository } from './room.repo.js'

export interface Repositories {
  workspaces: WorkspaceRepository
  userProfiles: UserProfileRepository
  modelConfigs: ModelConfigRepository
  personas: PersonaRepository
  rooms: RoomRepository
}

export function createRepositories(db: Db): Repositories {
  return {
    workspaces: new WorkspaceRepository(db),
    userProfiles: new UserProfileRepository(db),
    modelConfigs: new ModelConfigRepository(db),
    personas: new PersonaRepository(db),
    rooms: new RoomRepository(db),
  }
}

export { WorkspaceRepository } from './workspace.repo.js'
export { UserProfileRepository } from './user-profile.repo.js'
export { ModelConfigRepository, toSafeModelConfig } from './model-config.repo.js'
export { PersonaRepository, normalizePersonaName } from './persona.repo.js'
export { RoomRepository } from './room.repo.js'
export { UniqueViolationError, ForeignKeyViolationError } from './errors.js'
export type * from './types.js'
