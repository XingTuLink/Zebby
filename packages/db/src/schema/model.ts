import { sql } from 'drizzle-orm'
import { sqliteTable, text, integer, real, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { workspaces } from './workspace.js'

/**
 * 能力类型：llm 对话 / asr 语音识别 / tts 语音合成 / image 生图 / video 生视频。
 * 五类共用同一张连接表：baseUrl、密钥、启停与默认值语义一致，只是调用端点不同。
 */
export const MODEL_CONFIG_KINDS = ['llm', 'asr', 'tts', 'image', 'video'] as const
export type ModelConfigKind = (typeof MODEL_CONFIG_KINDS)[number]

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
  /** 能力类型；默认 llm，保证存量行语义不变 */
  kind: text('kind', { enum: MODEL_CONFIG_KINDS }).notNull().default('llm'),
  /**
   * 接口方言。新增取值只影响 TypeScript 类型，SQLite 里是自由文本，
   * 因此加厂商不需要数据库迁移。
   */
  protocol: text('protocol', {
    enum: ['openai_compatible', 'ollama', 'dashscope_ws', 'custom_http'],
  }).notNull(),
  baseUrl: text('base_url').notNull(),
  modelName: text('model_name').notNull(),
  apiKeyEncrypted: text('api_key_encrypted'),
  /** 主密钥版本号，支持密钥轮换后无感重加密 */
  keyEncVersion: integer('key_enc_version').notNull().default(0),
  /** 每百万 token 的输入/输出价格，按调用时快照写入费用记录 */
  priceInputPerMtok: real('price_input_per_mtok').notNull().default(0),
  priceOutputPerMtok: real('price_output_per_mtok').notNull().default(0),
  /**
   * 模型真实上下文窗口（token）；null = 未知。
   * Ollama 会作为 num_ctx 下发，其他协议只用于推导文档预算与摘要阈值。
   * 默认窗口偏小时 Ollama 会静默截断 prompt，推理模型还会被思考过程吃光额度导致正文为空。
   */
  numCtx: integer('num_ctx'),
  /** 文档注入字符预算覆盖；null = 按模型窗口推导，窗口未知时用 16000 */
  contextBudget: integer('context_budget'),
  /**
   * 能力特有参数（JSON）：asr 存语言与时长上限，tts 存可用音色与默认音色。
   * 由 shared 的 zod 按 kind 校验，读取方必须按 kind 解析而不是直接信任形状。
   */
  capability: text('capability'),
  /** 供应商预设 id（只作表单回显，不参与调用） */
  providerPreset: text('provider_preset'),
  /**
   * 可读入模态（JSON 数组）：llm 声明 text/image/video/audio。
   * 未声明 image 的分身在群里收到图片时会被静默跳过，不会把图硬塞给它。
   */
  inputModalities: text('input_modalities'),
  /** 是否支持原生 function calling */
  supportsTools: integer('supports_tools', { mode: 'boolean' }).notNull().default(false),
  /** 是否为推理模型 */
  supportsReasoning: integer('supports_reasoning', { mode: 'boolean' }).notNull().default(false),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** 同一工作区内每种能力至多一个默认：设默认 ASR 不会顶掉默认 LLM */
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  /** 归档时间；非空即已归档。删除一律走归档：保留分身与计费记录的历史引用，可恢复 */
  archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
},
(t) => [
  uniqueIndex('model_configs_default_per_kind_uq')
    .on(t.workspaceId, t.kind)
    .where(sql`${t.isDefault} = 1`),
])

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
    /** TTS 音色 id（外部字符串，软引用）：null=跟随默认 TTS 配置 */
    voiceId: text('voice_id'),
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
