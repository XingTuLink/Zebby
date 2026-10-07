import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import { workspaces } from './workspace.js'
import { rooms } from './room.js'

export const fileAssets = sqliteTable(
  'file_assets',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    roomId: text('room_id').references(() => rooms.id, { onDelete: 'set null' }),
    path: text('path').notNull(),
    kind: text('kind').notNull(),
    size: integer('size').notNull().default(0),
    sha256: text('sha256').notNull(),
    status: text('status', { enum: ['uploading', 'ready', 'failed'] })
      .notNull()
      .default('uploading'),
    uploadedAt: integer('uploaded_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('file_assets_workspace_idx').on(t.workspaceId)],
)
