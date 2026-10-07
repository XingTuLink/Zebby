import type {
  ModelConfig,
  Persona,
  Profile,
} from '@zebby/shared'
import type {
  ModelConfigRow,
  PersonaRow,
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
