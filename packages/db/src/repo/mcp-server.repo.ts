import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, notInArray, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { mcpServers, mcpTools, personaMcpTools } from '../schema/index.js'
import type {
  McpServerPatch,
  McpServerRow,
  McpToolRow,
  NewMcpServer,
  PersonaMcpToolRow,
  SafeMcpServer,
} from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 剔除 env / headers 密文，供所有对外响应使用 */
export function toSafeMcpServer(row: McpServerRow): SafeMcpServer {
  const { envEncrypted: _env, headersEncrypted: _headers, ...safe } = row
  return safe
}

/** 工具缓存的一次刷新输入 */
export interface McpToolInput {
  name: string
  description: string
  inputSchemaJson: string
}

export interface McpServerWithTools {
  server: McpServerRow
  tools: McpToolRow[]
}

/** MCP 服务器与工具缓存仓储；绑定关系按 (serverId, toolName) 存 */
export class McpServerRepository {
  constructor(private readonly db: Db) {}

  create(input: NewMcpServer & { id?: string }): McpServerRow {
    const now = new Date()
    try {
      return this.db
        .insert(mcpServers)
        .values({
          id: input.id ?? randomUUID(),
          workspaceId: input.workspaceId,
          name: input.name,
          nameKey: input.nameKey,
          transport: input.transport,
          command: input.command ?? null,
          argsJson: input.argsJson ?? '[]',
          cwd: input.cwd ?? null,
          envEncrypted: input.envEncrypted ?? null,
          url: input.url ?? null,
          headersEncrypted: input.headersEncrypted ?? null,
          enabled: input.enabled ?? true,
          connectTimeoutMs: input.connectTimeoutMs ?? 30_000,
          callTimeoutMs: input.callTimeoutMs ?? 30_000,
          lastProbeAt: null,
          lastProbeOk: null,
          lastProbeErrorKey: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 读取含密文的完整行，仅限服务端建连使用 */
  get(id: string): McpServerRow | null {
    return this.db.select().from(mcpServers).where(eq(mcpServers.id, id)).get() ?? null
  }

  getSafe(id: string): SafeMcpServer | null {
    const row = this.get(id)
    return row ? toSafeMcpServer(row) : null
  }

  listByWorkspace(workspaceId: string, options: { includeArchived?: boolean } = {}): McpServerRow[] {
    const conditions = options.includeArchived
      ? [eq(mcpServers.workspaceId, workspaceId)]
      : [eq(mcpServers.workspaceId, workspaceId), isNull(mcpServers.archivedAt)]
    return this.db
      .select()
      .from(mcpServers)
      .where(and(...conditions))
      .orderBy(asc(mcpServers.createdAt), sql`mcp_servers.rowid`)
      .all()
  }

  countActive(workspaceId: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(mcpServers)
      .where(and(eq(mcpServers.workspaceId, workspaceId), isNull(mcpServers.archivedAt)))
      .get()
    return row?.count ?? 0
  }

  update(id: string, patch: McpServerPatch): McpServerRow | null {
    try {
      return (
        this.db
          .update(mcpServers)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(mcpServers.id, id))
          .returning()
          .get() ?? null
      )
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 归档而非物理删除；同时清掉该服务器的全部绑定，同名重建也不会继承 */
  archive(id: string, at = new Date()): McpServerRow | null {
    return this.db.transaction((tx) => {
      tx.delete(personaMcpTools).where(eq(personaMcpTools.serverId, id)).run()
      return (
        tx
          .update(mcpServers)
          .set({ archivedAt: at, updatedAt: at })
          .where(eq(mcpServers.id, id))
          .returning()
          .get() ?? null
      )
    })
  }

  listTools(serverId: string): McpToolRow[] {
    return this.db
      .select()
      .from(mcpTools)
      .where(eq(mcpTools.serverId, serverId))
      .orderBy(asc(mcpTools.name))
      .all()
  }

  /**
   * 整组替换缓存：先清空再写入；失败整体回滚，旧缓存不受影响。
   * 同一事务里删除「不在新清单里」的绑定，工具下线即真实解绑，不留失效态。
   */
  replaceTools(serverId: string, tools: McpToolInput[]): McpToolRow[] {
    const now = new Date()
    const unique = new Map<string, McpToolInput>()
    for (const tool of tools) {
      if (!unique.has(tool.name)) unique.set(tool.name, tool)
    }
    const names = [...unique.keys()]
    return this.db.transaction((tx) => {
      if (names.length === 0) {
        tx.delete(personaMcpTools).where(eq(personaMcpTools.serverId, serverId)).run()
      } else {
        tx.delete(personaMcpTools)
          .where(
            and(
              eq(personaMcpTools.serverId, serverId),
              notInArray(personaMcpTools.toolName, names),
            ),
          )
          .run()
      }
      tx.delete(mcpTools).where(eq(mcpTools.serverId, serverId)).run()
      if (names.length === 0) return []
      const rows = [...unique.values()].map((tool) => ({
        id: randomUUID(),
        serverId,
        name: tool.name,
        description: tool.description,
        inputSchemaJson: tool.inputSchemaJson,
        fetchedAt: now,
        createdAt: now,
      }))
      tx.insert(mcpTools).values(rows).run()
      return tx
        .select()
        .from(mcpTools)
        .where(eq(mcpTools.serverId, serverId))
        .orderBy(asc(mcpTools.name))
        .all()
    })
  }

  /** 工作区全部未归档服务器及其缓存工具（提示词构建与绑定校验用） */
  listActiveWithTools(workspaceId: string): McpServerWithTools[] {
    const servers = this.listByWorkspace(workspaceId)
    if (servers.length === 0) return []
    const tools = this.db
      .select()
      .from(mcpTools)
      .where(
        sql`${mcpTools.serverId} in (${sql.join(
          servers.map((server) => sql`${server.id}`),
          sql`, `,
        )})`,
      )
      .all()
    const grouped = new Map<string, McpToolRow[]>()
    for (const tool of tools) {
      const list = grouped.get(tool.serverId) ?? []
      list.push(tool)
      grouped.set(tool.serverId, list)
    }
    return servers.map((server) => ({ server, tools: grouped.get(server.id) ?? [] }))
  }

  listBindings(personaId: string): PersonaMcpToolRow[] {
    return this.db
      .select()
      .from(personaMcpTools)
      .where(eq(personaMcpTools.personaId, personaId))
      // createdAt 相同（同毫秒批量绑定）时按写入顺序兜底，否则原生函数名里的序号会抖动
      .orderBy(asc(personaMcpTools.createdAt), sql`persona_mcp_tools.rowid`)
      .all()
  }

  /** 全覆盖式绑定：先清空再写入，空数组即解除全部 */
  setBindings(personaId: string, bindings: Array<{ serverId: string; toolName: string }>): void {
    const seen = new Set<string>()
    const unique = bindings.filter((binding) => {
      const key = `${binding.serverId}\u0000${binding.toolName}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    // 保留原有绑定的创建时间：整体删除重写会打乱顺序，进而让原生函数名里的序号漂移
    const existing = new Map(
      this.listBindings(personaId).map((row) => [
        `${row.serverId}\u0000${row.toolName}`,
        row.createdAt,
      ]),
    )
    const now = new Date()
    this.db.transaction((tx) => {
      tx.delete(personaMcpTools).where(eq(personaMcpTools.personaId, personaId)).run()
      if (unique.length === 0) return
      tx.insert(personaMcpTools)
        .values(
          unique.map((binding) => {
            const key = `${binding.serverId}\u0000${binding.toolName}`
            return { personaId, ...binding, createdAt: existing.get(key) ?? now }
          }),
        )
        .run()
    })
  }
}
