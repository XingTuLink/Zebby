import { sql } from 'drizzle-orm'
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import { workspaces } from './workspace.js'
import { personas } from './model.js'

/**
 * MCP 服务器（连接层）。
 * env / headers 只存整体密文，任何对外投影默认剔除这两个字段。
 */
export const mcpServers = sqliteTable(
  'mcp_servers',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    transport: text('transport', { enum: ['stdio', 'http', 'sse'] }).notNull(),
    /** stdio：可执行文件 */
    command: text('command'),
    /** stdio：参数数组的 JSON 文本 */
    argsJson: text('args_json').notNull().default('[]'),
    /** stdio：工作目录 */
    cwd: text('cwd'),
    /** stdio：环境变量的 JSON 密文 */
    envEncrypted: text('env_encrypted'),
    /** http：Streamable HTTP / SSE 端点 */
    url: text('url'),
    /** http：请求头的 JSON 密文 */
    headersEncrypted: text('headers_encrypted'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    connectTimeoutMs: integer('connect_timeout_ms').notNull().default(30_000),
    callTimeoutMs: integer('call_timeout_ms').notNull().default(30_000),
    lastProbeAt: integer('last_probe_at', { mode: 'timestamp_ms' }),
    lastProbeOk: integer('last_probe_ok', { mode: 'boolean' }),
    /** 只存错误 messageKey，不落原始错误细节 */
    lastProbeErrorKey: text('last_probe_error_key'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    // 唯一只约束未归档行：归档后同名可以重建，历史行仍保留
    uniqueIndex('mcp_servers_workspace_name_key_uq')
      .on(t.workspaceId, t.nameKey)
      .where(sql`${t.archivedAt} is null`),
    index('mcp_servers_workspace_idx').on(t.workspaceId),
  ],
)

/**
 * tools/list 的本地缓存：提示词与绑定校验只读这张表，不临时连服务器。
 * 一次刷新在事务内整组替换，失败不清空旧缓存。
 */
export const mcpTools = sqliteTable(
  'mcp_tools',
  {
    id: text('id').primaryKey(),
    serverId: text('server_id')
      .notNull()
      .references(() => mcpServers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** MCP inputSchema 原始 JSON */
    inputSchemaJson: text('input_schema_json').notNull().default('{}'),
    fetchedAt: integer('fetched_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    uniqueIndex('mcp_tools_server_name_uq').on(t.serverId, t.name),
    index('mcp_tools_server_idx').on(t.serverId),
  ],
)

/**
 * 分身与工具的绑定：逐工具授权，服务器新增工具不会自动获得权限。
 * 键用 (serverId, toolName) 而不是缓存行 id，缓存刷新不影响绑定。
 */
export const personaMcpTools = sqliteTable(
  'persona_mcp_tools',
  {
    personaId: text('persona_id')
      .notNull()
      .references(() => personas.id, { onDelete: 'cascade' }),
    serverId: text('server_id')
      .notNull()
      .references(() => mcpServers.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.personaId, t.serverId, t.toolName] }),
    index('persona_mcp_tools_server_idx').on(t.serverId),
  ],
)
