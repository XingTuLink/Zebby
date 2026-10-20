import { sqliteTable, text, integer, real, index } from 'drizzle-orm/sqlite-core'
import type { RoomMode, RoomStatus } from '@zebby/shared'
import { workspaces } from './workspace.js'
import { departments } from './org.js'
import { personas } from './model.js'

export const rooms = sqliteTable('rooms', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  title: text('title').notNull(),
  mode: text('mode', { enum: ['free', 'meeting'] }).$type<RoomMode>().notNull(),
  template: text('template'),
  enabledClerk: integer('enabled_clerk', { mode: 'boolean' }).notNull().default(false),
  enabledFacilitator: integer('enabled_facilitator', { mode: 'boolean' }).notNull().default(false),
  enabledDraftsperson: integer('enabled_draftsperson', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['open', 'closed', 'archived'] })
    .$type<RoomStatus>()
    .notNull()
    .default('open'),
  /** 承担主持人职能的分身；自由模式为 null */
  facilitatorPersonaId: text('facilitator_persona_id').references(() => personas.id),
  draftspersonPolicy: text('draftsperson_policy', { enum: ['rotate', 'fixed'] })
    .notNull()
    .default('rotate'),
  budgetTokens: integer('budget_tokens'),
  budgetCost: real('budget_cost'),
  maxRounds: integer('max_rounds'),
  idleClosePolicy: text('idle_close_policy'),
  /** 其余房间设置（番茄策略、超时参数等）的 JSON 口袋 */
  settingsJson: text('settings_json').notNull().default('{}'),
  /** 房间入口口令的 argon2id 哈希；null=未设密码 */
  passwordHash: text('password_hash'),
  /** 当前生效摘要版本指针，原子切换 */
  currentSummaryVersionId: text('current_summary_version_id'),
  /** 归属部门：为空即不限定，全组织账号均可见 */
  departmentId: text('department_id').references(() => departments.id),
  createdBy: text('created_by').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  closedAt: integer('closed_at', { mode: 'timestamp_ms' }),
  archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
})

export const roomMembers = sqliteTable(
  'room_members',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    memberKind: text('member_kind', { enum: ['human', 'persona'] }).notNull(),
    personaId: text('persona_id').references(() => personas.id),
    /** 真人账号 id；无账号阶段为 null */
    userId: text('user_id'),
    displayName: text('display_name').notNull(),
    /** 会议职能或模板角色标记，无职能为 null */
    seatRole: text('seat_role'),
    isTempVisitor: integer('is_temp_visitor', { mode: 'boolean' }).notNull().default(false),
    online: integer('online', { mode: 'boolean' }).notNull().default(false),
    /** 费用归属：model_config（房主 key）或 user（BYOK，后续版本） */
    costOwnerKind: text('cost_owner_kind', { enum: ['config', 'user'] }).notNull(),
    costOwnerRef: text('cost_owner_ref').notNull(),
    joinedAt: integer('joined_at', { mode: 'timestamp_ms' }).notNull(),
    leftAt: integer('left_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('room_members_room_idx').on(t.roomId)],
)
