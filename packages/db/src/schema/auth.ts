import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { InviteLinkKind, OrgRole, SessionKind, UserStatus } from '@zebby/shared'
import { userProfiles } from './workspace.js'
import { departments } from './org.js'
import { rooms, roomMembers } from './room.js'

/** 账号：id 与资料行 1:1，密码为空表示尚未设置（首启引导账号） */
export const users = sqliteTable(
  'users',
  {
    id: text('id')
      .primaryKey()
      .references(() => userProfiles.id, { onDelete: 'cascade' }),
    username: text('username').notNull(),
    /** null = 未设密码，无法登录，等待首启 setup 设置 */
    passwordHash: text('password_hash'),
    orgRole: text('org_role', { enum: ['admin', 'member'] }).$type<OrgRole>().notNull().default('member'),
    status: text('status', { enum: ['active', 'disabled'] })
      .$type<UserStatus>()
      .notNull()
      .default('active'),
    /** 所属部门：可空即未分配，不参与权限，仅决定可见房间范围 */
    departmentId: text('department_id').references(() => departments.id),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('users_username_uq').on(t.username), index('users_department_idx').on(t.departmentId)],
)

/** 会话：主键为随机 token 的 sha256，账号会话与访客会话共用 */
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ['account', 'visitor'] }).$type<SessionKind>().notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    roomId: text('room_id').references(() => rooms.id, { onDelete: 'cascade' }),
    /** 访客会话对应的房间成员席位 */
    memberId: text('member_id').references(() => roomMembers.id, { onDelete: 'cascade' }),
    /** 本会话已解锁的房间 id 列表（JSON 数组）；只对账号会话有意义 */
    unlockedRoomsJson: text('unlocked_rooms_json').notNull().default('[]'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }).notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('sessions_user_idx').on(t.userId), index('sessions_room_idx').on(t.roomId)],
)

/** 邀请链接：只存 token 的哈希；一次性链接用后记 used_by，可撤销的记 revoked_at */
export const inviteLinks = sqliteTable(
  'invite_links',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    kind: text('kind', { enum: ['one_time', 'ttl'] }).$type<InviteLinkKind>().notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
    /** 一次性链接的消耗者席位 id；可重复使用的链接保持为空 */
    usedBy: text('used_by'),
    revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    uniqueIndex('invite_links_token_uq').on(t.tokenHash),
    index('invite_links_room_idx').on(t.roomId),
  ],
)
