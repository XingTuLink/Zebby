import { sqliteTable, text, integer, index, primaryKey } from 'drizzle-orm/sqlite-core'
import { workspaces } from './workspace.js'
import { personas } from './model.js'

/** 提示层技能：一份人写的说明书，发言时注入 system prompt */
export const skills = sqliteTable(
  'skills',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    body: text('body').notNull(),
    /** 停用后仍保留绑定关系，重新启用即恢复注入 */
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /** 常驻：不分场合每轮都完整注入；否则按描述匹配命中后才展开正文 */
    alwaysInject: integer('always_inject', { mode: 'boolean' }).notNull().default(false),
    /** 技能依赖的 MCP 工具，JSON 数组，元素为 server/tool */
    requiresJson: text('requires_json').notNull().default('[]'),
    /** 系统内置技能：随工作区创建、不可改删，新分身自动绑定 */
    builtin: integer('builtin', { mode: 'boolean' }).notNull().default(false),
    /** 技能包解包目录（绝对路径），未随包导入时为 null */
    packagePath: text('package_path'),
    /** zip 原始字节的 sha256，用于判断房间物化缓存是否失效 */
    packageHash: text('package_hash'),
    /** JSON：{"files":N,"bytes":N,"runtimes":["python"]} */
    packageMeta: text('package_meta'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('skills_workspace_idx').on(t.workspaceId)],
)

/** 分身与技能的绑定：同一组合只允许一行 */
export const personaSkills = sqliteTable(
  'persona_skills',
  {
    personaId: text('persona_id')
      .notNull()
      .references(() => personas.id, { onDelete: 'cascade' }),
    skillId: text('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.personaId, t.skillId] }),
    index('persona_skills_skill_idx').on(t.skillId),
  ],
)
