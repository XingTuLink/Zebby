import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core'

export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  background: text('background'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
})

export const userProfiles = sqliteTable('user_profiles', {
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull(),
  avatarKind: text('avatar_kind', { enum: ['default', 'upload'] }).notNull().default('default'),
  avatarRef: text('avatar_ref'),
  bio: text('bio').notNull().default(''),
  contact: text('contact').notNull().default(''),
  contactVisibility: text('contact_visibility', { enum: ['workspace', 'private'] })
    .notNull()
    .default('workspace'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
})
