import { sql } from 'drizzle-orm'
import { sqliteTable, text, integer, real, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { workspaces } from './workspace.js'

/**
 * 模型配置（连接层）。
 * apiKeyEncrypted 只存密文，任何对外投影默认剔除该字段。
 */
export const modelConfigs = sqliteTable('model_configs', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  name: text('name').notNull(),
  protocol: text('protocol', { enum: ['openai_compatible', 'ollama'] }).notNull(),
  baseUrl: text('base_url').notNull(),
  modelName: text('model_name').notNull(),
  apiKeyEncrypted: text('api_key_encrypted'),
  /** 主密钥版本号，支持密钥轮换后无感重加密 */
  keyEncVersion: integer('key_enc_version').notNull().default(0),
  /** 每百万 token 的输入/输出价格，按调用时快照写入费用记录 */
  priceInputPerMtok: real('price_input_per_mtok').notNull().default(0),
  priceOutputPerMtok: real('price_output_per_mtok').notNull().default(0),
  /**
   * Ollama 上下文窗口 token 数；null = 沿用 Ollama 默认。
   * 默认窗口偏小时 Ollama 会静默截断 prompt，推理模型还会被思考过程吃光额度导致正文为空。
   */
  numCtx: integer('num_ctx'),
  /** 工作区注入的字符预算覆盖；null = 跟随全局默认 16000 */
  contextBudget: integer('context_budget'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** 工作区内至多一个默认模型：新建分身等场景的显式预选，不依赖列表顺序 */
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
})

/**
 * 分身（性格层）：一个模型配置可养多个分身。
 * nameKey 为归一化后的名字，保证同工作区大小写不敏感唯一。
 */
export const personas = sqliteTable(
  'personas',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    modelConfigId: text('model_config_id')
      .notNull()
      .references(() => modelConfigs.id),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    avatarKind: text('avatar_kind', { enum: ['default', 'upload'] }).notNull().default('default'),
    avatarRef: text('avatar_ref'),
    personality: text('personality').notNull().default(''),
    /** 分身默认议事席位；一个工作区内同一角色只能有一个未归档分身 */
    defaultSeatRole: text('default_seat_role', {
      enum: ['facilitator', 'clerk', 'draftsperson'],
    }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    // 唯一只约束未归档分身：归档后同名可以重建，历史行仍保留
    uniqueIndex('personas_workspace_name_key_uq')
      .on(t.workspaceId, t.nameKey)
      .where(sql`${t.archivedAt} is null`),
    // 默认席位角色同样只约束未归档分身，归档后角色自动释放
    uniqueIndex('personas_default_seat_role_uq')
      .on(t.workspaceId, t.defaultSeatRole)
      .where(sql`${t.defaultSeatRole} is not null and ${t.archivedAt} is null`),
  ],
)
