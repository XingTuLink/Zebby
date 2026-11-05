import type { Db } from '../client.js'
import { WorkspaceRepository } from './workspace.repo.js'
import { UserProfileRepository } from './user-profile.repo.js'
import { ModelConfigRepository } from './model-config.repo.js'
import { PersonaRepository } from './persona.repo.js'
import { RoomRepository } from './room.repo.js'
import { RoomMemberRepository } from './member.repo.js'
import { MessageRepository } from './message.repo.js'
import { EventLogRepository } from './event-log.repo.js'
import { BoardItemRepository } from './board.repo.js'
import { SummaryVersionRepository } from './summary.repo.js'
import { DecisionRepository } from './decision.repo.js'
import { FileAssetRepository } from './asset.repo.js'
import { RoomDocRepository } from './room-doc.repo.js'
import { DocChunkRepository } from './doc-chunk.repo.js'
import { RoomEvidenceRepository } from './room-evidence.repo.js'
import { RoomWriteProposalRepository } from './room-write-proposal.repo.js'
import { ConfigProposalRepository } from './config-proposal.repo.js'
import { SignalRepository } from './signal.repo.js'
import { UserRepository } from './user.repo.js'
import { SessionRepository } from './session.repo.js'
import { InviteLinkRepository } from './invite-link.repo.js'
import { DepartmentRepository } from './department.repo.js'
import { RoleRepository } from './role.repo.js'
import { SystemSettingRepository } from './system-setting.repo.js'
import { SkillRepository } from './skill.repo.js'
import { McpServerRepository } from './mcp-server.repo.js'
import { EmbeddingConfigRepository } from './embedding-config.repo.js'
import { DocChunkVectorRepository } from './doc-chunk-vector.repo.js'
import { RoomTaskRepository, RoomTaskRunRepository } from './task.repo.js'
import { PlanRepository } from './plan.repo.js'
import { TaskProposalRepository } from './task-proposal.repo.js'

export interface Repositories {
  workspaces: WorkspaceRepository
  userProfiles: UserProfileRepository
  modelConfigs: ModelConfigRepository
  personas: PersonaRepository
  rooms: RoomRepository
  roomMembers: RoomMemberRepository
  messages: MessageRepository
  eventLogs: EventLogRepository
  boardItems: BoardItemRepository
  summaryVersions: SummaryVersionRepository
  decisions: DecisionRepository
  fileAssets: FileAssetRepository
  roomDocs: RoomDocRepository
  docChunks: DocChunkRepository
  roomEvidences: RoomEvidenceRepository
  roomWriteProposals: RoomWriteProposalRepository
  configProposals: ConfigProposalRepository
  signals: SignalRepository
  users: UserRepository
  sessions: SessionRepository
  inviteLinks: InviteLinkRepository
  departments: DepartmentRepository
  roles: RoleRepository
  systemSettings: SystemSettingRepository
  skills: SkillRepository
  mcpServers: McpServerRepository
  embeddingConfigs: EmbeddingConfigRepository
  docChunkVectors: DocChunkVectorRepository
  roomTasks: RoomTaskRepository
  roomTaskRuns: RoomTaskRunRepository
  plans: PlanRepository
  taskProposals: TaskProposalRepository
}

export function createRepositories(db: Db): Repositories {
  return {
    workspaces: new WorkspaceRepository(db),
    userProfiles: new UserProfileRepository(db),
    modelConfigs: new ModelConfigRepository(db),
    personas: new PersonaRepository(db),
    rooms: new RoomRepository(db),
    roomMembers: new RoomMemberRepository(db),
    messages: new MessageRepository(db),
    eventLogs: new EventLogRepository(db),
    boardItems: new BoardItemRepository(db),
    summaryVersions: new SummaryVersionRepository(db),
    decisions: new DecisionRepository(db),
    fileAssets: new FileAssetRepository(db),
    roomDocs: new RoomDocRepository(db),
    docChunks: new DocChunkRepository(db),
    roomEvidences: new RoomEvidenceRepository(db),
    roomWriteProposals: new RoomWriteProposalRepository(db),
    configProposals: new ConfigProposalRepository(db),
    signals: new SignalRepository(db),
    users: new UserRepository(db),
    sessions: new SessionRepository(db),
    inviteLinks: new InviteLinkRepository(db),
    departments: new DepartmentRepository(db),
    roles: new RoleRepository(db),
    systemSettings: new SystemSettingRepository(db),
    skills: new SkillRepository(db),
    mcpServers: new McpServerRepository(db),
    embeddingConfigs: new EmbeddingConfigRepository(db),
    docChunkVectors: new DocChunkVectorRepository(db),
    roomTasks: new RoomTaskRepository(db),
    roomTaskRuns: new RoomTaskRunRepository(db),
    plans: new PlanRepository(db),
    taskProposals: new TaskProposalRepository(db),
  }
}

export { WorkspaceRepository } from './workspace.repo.js'
export { UserProfileRepository } from './user-profile.repo.js'
export { ModelConfigRepository, toSafeModelConfig } from './model-config.repo.js'
export { PersonaRepository, normalizePersonaName } from './persona.repo.js'
export { RoomRepository } from './room.repo.js'
export { RoomMemberRepository } from './member.repo.js'
export { MessageRepository } from './message.repo.js'
export { EventLogRepository } from './event-log.repo.js'
export { BoardItemRepository, ACTIVE_BOARD_STATUSES } from './board.repo.js'
export { SummaryVersionRepository } from './summary.repo.js'
export type { CreateVersionInput } from './summary.repo.js'
export { DecisionRepository } from './decision.repo.js'
export type { EventLogWithRowId, AppendEventInput } from './event-log.repo.js'
export type { NewMessageInput } from './message.repo.js'
export { FileAssetRepository } from './asset.repo.js'
export { RoomDocRepository } from './room-doc.repo.js'
export { DocChunkRepository } from './doc-chunk.repo.js'
export { RoomEvidenceRepository } from './room-evidence.repo.js'
export { RoomWriteProposalRepository } from './room-write-proposal.repo.js'
export { ConfigProposalRepository } from './config-proposal.repo.js'
export { SignalRepository } from './signal.repo.js'
export { UserRepository } from './user.repo.js'
export { SessionRepository } from './session.repo.js'
export { InviteLinkRepository } from './invite-link.repo.js'
export { DepartmentRepository } from './department.repo.js'
export { RoleRepository, parseRolePermissions } from './role.repo.js'
export { SystemSettingRepository } from './system-setting.repo.js'
export { SkillRepository } from './skill.repo.js'
export { McpServerRepository, toSafeMcpServer } from './mcp-server.repo.js'
export { EmbeddingConfigRepository, toSafeEmbeddingConfig } from './embedding-config.repo.js'
export {
  DocChunkVectorRepository,
  packVector,
  unpackVector,
} from './doc-chunk-vector.repo.js'
export { RoomTaskRepository, RoomTaskRunRepository } from './task.repo.js'
export { PlanRepository } from './plan.repo.js'
export { TaskProposalRepository } from './task-proposal.repo.js'
export type { TaskProposalRow, NewTaskProposal } from './task-proposal.repo.js'
export type { SemanticCandidate, PendingVectorChunk } from './doc-chunk-vector.repo.js'
export type { McpToolInput, McpServerWithTools } from './mcp-server.repo.js'
export type {
  MessageReactionCounts,
  PersonaTotals,
  TagWithVotes,
  ReactionChangeResult,
} from './signal.repo.js'
export { UniqueViolationError, ForeignKeyViolationError } from './errors.js'
export type * from './types.js'
export type { FileAssetRow, NewFileAsset } from './asset.repo.js'
export type { RoomDocRow, NewRoomDoc, RoomDocPatch } from './room-doc.repo.js'
export type { DocChunkRow, NewDocChunk, DocChunkHit } from './doc-chunk.repo.js'
export type { RoomEvidenceRow, NewRoomEvidence } from './room-evidence.repo.js'
export type {
  RoomWriteProposalRow,
  NewRoomWriteProposal,
} from './room-write-proposal.repo.js'
