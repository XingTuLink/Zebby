import type { Repositories } from '@zebby/db'
import { builtinError, type BuiltinToolContext, type BuiltinToolResult } from './common.js'

/** 单次检索返回的字符上限：目录查询不该把本轮上下文吃满 */
const SEARCH_TEXT_MAX = 12_000
const SEARCH_LIMIT_DEFAULT = 20
const SEARCH_LIMIT_MAX = 50
/** 检索结果里的说明摘要长度 */
const DESCRIPTION_MAX = 120
/** 必填参数摘要长度 */
const SCHEMA_SUMMARY_MAX = 200
/** tool.describe 返回的完整参数 schema 上限 */
const SCHEMA_DETAIL_MAX = 4_000

/** 一台服务器里的一条工具（含本分身是否已绑定） */
interface CatalogTool {
  serverId: string
  serverName: string
  serverTransport: string
  toolName: string
  description: string
  inputSchemaJson: string
  bound: boolean
}

function flatten(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function toInt(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

/** 把 inputSchema 的必填参数压成「key:type」摘要 */
function requiredSummary(raw: string): string {
  try {
    const schema = JSON.parse(raw) as {
      properties?: Record<string, { type?: unknown }>
      required?: unknown
    }
    const properties = schema.properties
    if (!properties || typeof properties !== 'object') return ''
    const required = new Set(Array.isArray(schema.required) ? schema.required : [])
    const parts = Object.entries(properties)
      .filter(([key]) => required.has(key))
      .map(([key, value]) => `${key}:${typeof value?.type === 'string' ? value.type : 'any'}`)
    return parts.join(', ').slice(0, SCHEMA_SUMMARY_MAX)
  } catch {
    return ''
  }
}

/** 完整参数：解析后压成一行；解析失败时回退原文 */
function fullSchema(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw)).slice(0, SCHEMA_DETAIL_MAX)
  } catch {
    return flatten(raw).slice(0, SCHEMA_DETAIL_MAX)
  }
}

/** 工作区全部启用中的外部工具；绑定与否按当前分身判定 */
function loadCatalog(repos: Repositories, context: BuiltinToolContext): CatalogTool[] {
  const bindings = new Set(
    repos.mcpServers
      .listBindings(context.personaId)
      .map((binding) => `${binding.serverId}\u0000${binding.toolName}`),
  )
  const items: CatalogTool[] = []
  for (const { server, tools } of repos.mcpServers.listActiveWithTools(context.room.workspaceId)) {
    if (server.archivedAt !== null || !server.enabled) continue
    for (const tool of tools) {
      items.push({
        serverId: server.id,
        serverName: server.name,
        serverTransport: server.transport,
        toolName: tool.name,
        description: tool.description,
        inputSchemaJson: tool.inputSchemaJson,
        bound: bindings.has(`${server.id}\u0000${tool.name}`),
      })
    }
  }
  return items
}

/** 关键词打分：工具名精确命中 > 工具名包含 > 服务器名包含 > 说明包含 */
function matchScore(item: CatalogTool, query: string): number {
  if (!query) return 1
  const name = item.toolName.toLowerCase()
  if (name === query) return 4
  if (name.includes(query)) return 3
  if (item.serverName.toLowerCase().includes(query)) return 2
  if (item.description.toLowerCase().includes(query)) return 1
  return 0
}

/**
 * tool.search：检索工作区的外部工具目录。
 * 提示层只展开前若干条工具，工具很多的服务器用它按关键词翻页查找；
 * 只暴露工具名、说明与参数，不触达任何外部进程，因此任何回合都可以调用。
 */
export function toolSearch(
  repos: Repositories,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
): BuiltinToolResult {
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  const serverFilter =
    typeof args.server === 'string' ? args.server.trim().toLowerCase() : ''
  const boundOnly = args.scope === 'bound'
  const limit = Math.min(SEARCH_LIMIT_MAX, Math.max(1, toInt(args.limit, SEARCH_LIMIT_DEFAULT)))
  const offset = Math.max(0, toInt(args.offset, 0))

  const catalog = loadCatalog(repos, context)
  if (catalog.length === 0) {
    return {
      text:
        '（工作区还没有可检索的外部工具：没有添加过 MCP 服务器，或服务器尚未连接并发现工具）',
      isError: false,
    }
  }
  const scoped = boundOnly ? catalog.filter((item) => item.bound) : catalog
  if (scoped.length === 0) {
    return {
      text: '（你当前没有绑定任何外部工具；去掉 scope 参数可以查看工作区里的全部工具）',
      isError: false,
    }
  }

  const serverNames = [...new Set(catalog.map((item) => item.serverName))]
  const matched = serverFilter
    ? scoped.filter(
        (item) =>
          item.serverId.toLowerCase() === serverFilter ||
          item.serverName.toLowerCase().includes(serverFilter),
      )
    : scoped
  if (matched.length === 0) {
    return builtinError(
      `没有名为「${serverFilter}」的外部工具服务器；现有服务器：${serverNames.join('、')}`,
    )
  }

  const hits = matched
    .map((item) => ({ item, score: matchScore(item, query) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      if (a.item.bound !== b.item.bound) return a.item.bound ? -1 : 1
      if (a.item.serverName !== b.item.serverName) {
        return a.item.serverName.localeCompare(b.item.serverName)
      }
      return a.item.toolName.localeCompare(b.item.toolName)
    })
    .map((hit) => hit.item)

  if (hits.length === 0) {
    return {
      text:
        `（没有匹配「${query}」的工具；可以省略 query 列出全部，或用 server 参数只看某台服务器。` +
        `现有服务器：${serverNames.join('、')}）`,
      isError: false,
    }
  }

  // 服务器维度的统计口径始终按全量工具算，避免翻页时「已绑定数」跟着页面漂移
  const stats = new Map<string, { name: string; total: number; bound: number }>()
  for (const item of catalog) {
    const entry = stats.get(item.serverId) ?? { name: item.serverName, total: 0, bound: 0 }
    entry.total += 1
    if (item.bound) entry.bound += 1
    stats.set(item.serverId, entry)
  }

  if (offset >= hits.length) {
    return {
      text: `（offset=${offset} 超出范围：共命中 ${hits.length} 个工具，从 0 开始翻页）`,
      isError: false,
    }
  }

  const page = hits.slice(offset, offset + limit)
  const rest = hits.length - offset - page.length
  const lines: string[] = [
    `## 工具检索${query ? `：关键词「${query}」` : '：全部工具'}`,
    `范围：${boundOnly ? '本分身已绑定' : '工作区全部服务器'}${
      serverFilter ? ` · 服务器「${serverFilter}」` : ''
    }；命中 ${hits.length} 个，本次返回 ${offset + 1}—${offset + page.length} 个` +
      (rest > 0 ? `（还有 ${rest} 个，用 offset=${offset + page.length} 继续）` : '') +
      '。',
    '（未绑定的工具无法直接调用：需要管理员在分身设置里勾选，或提议 persona.create 时带上；完整参数用 tool.describe 查看）',
  ]
  let used = lines.join('\n').length
  let lastServerId = ''
  for (const item of page) {
    if (item.serverId !== lastServerId) {
      const entry = stats.get(item.serverId)
      lines.push(
        `- ${flatten(item.serverName)}（id: ${item.serverId}；共 ${entry?.total ?? 0} 个工具，已绑定 ${entry?.bound ?? 0} 个）`,
      )
      lastServerId = item.serverId
    }
    const required = requiredSummary(item.inputSchemaJson)
    const description = flatten(item.description).slice(0, DESCRIPTION_MAX)
    const line =
      `  - ${flatten(item.toolName)}：${description || '（无描述）'}` +
      (required ? `（必填：${required}）` : '') +
      (item.bound && !boundOnly ? '｜已绑定' : '')
    used += line.length + 1
    if (used > SEARCH_TEXT_MAX) {
      lines.push('（内容过长已截断，用 offset 继续翻页）')
      break
    }
    lines.push(line)
  }
  return { text: lines.join('\n').slice(0, SEARCH_TEXT_MAX), isError: false }
}

/** tool.describe：按服务器 + 工具名返回完整说明与参数 schema */
export function toolDescribe(
  repos: Repositories,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
): BuiltinToolResult {
  const serverRaw = typeof args.server === 'string' ? args.server.trim() : ''
  const toolRaw = typeof args.tool === 'string' ? args.tool.trim() : ''
  if (!serverRaw) return builtinError('必须给出服务器名或 id（server）')
  if (!toolRaw) return builtinError('必须给出工具名（tool）')

  const catalog = loadCatalog(repos, context)
  if (catalog.length === 0) {
    return {
      text: '（工作区还没有可查询的外部工具：没有添加过 MCP 服务器，或服务器尚未连接并发现工具）',
      isError: false,
    }
  }
  const serverKey = serverRaw.toLowerCase()
  const exactServer = catalog.filter(
    (item) => item.serverId.toLowerCase() === serverKey || item.serverName.toLowerCase() === serverKey,
  )
  const pool =
    exactServer.length > 0
      ? exactServer
      : catalog.filter((item) => item.serverName.toLowerCase().includes(serverKey))
  if (pool.length === 0) {
    const names = [...new Set(catalog.map((item) => item.serverName))]
    return builtinError(`没有名为「${serverRaw}」的外部工具服务器；现有服务器：${names.join('、')}`)
  }
  const toolKey = toolRaw.toLowerCase()
  const hit =
    pool.find((item) => item.toolName === toolRaw) ??
    pool.find((item) => item.toolName.toLowerCase() === toolKey)
  if (!hit) {
    const names = [...new Set(pool.map((item) => item.toolName))]
    return builtinError(
      `服务器「${pool[0]!.serverName}」里没有名为「${toolRaw}」的工具；` +
        `可用工具共 ${names.length} 个：${names.slice(0, 30).join('、')}${names.length > 30 ? ' 等' : ''}` +
        '（工具多时先用 tool.search 按关键词检索）',
    )
  }

  const text = [
    '## 工具详情',
    `- 服务器：${flatten(hit.serverName)}（id: ${hit.serverId}；传输 ${hit.serverTransport}）`,
    `- 工具：${flatten(hit.toolName)}`,
    `- 绑定：${
      hit.bound
        ? '已绑定到本分身，可直接调用'
        : '未绑定，本分身当前无法调用（需要管理员在分身设置里勾选，或提议 persona.create 时带上）'
    }`,
    `- 说明：${flatten(hit.description) || '（无描述）'}`,
    `- 参数：${fullSchema(hit.inputSchemaJson) || '（无参数声明）'}`,
  ].join('\n')
  return { text: text.slice(0, SEARCH_TEXT_MAX), isError: false }
}
