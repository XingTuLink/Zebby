import { buildToolsDirective } from '@zebby/prompts'
import type { PersonaRow, Repositories, RoomRow } from '@zebby/db'
import { parseRoomSettingsJson } from '../serializers.js'
import { TOOL_REQUESTS_PER_ROUND } from './tool-block.js'
import { BUILTIN_SERVER_NAME, BUILTIN_TOOLS } from '../tools/builtin.js'
import { getCapabilityLine } from '../tools/capabilities.js'

/** 工具清单的字符预算：每轮都在 prompt 里，过大持续挤占上下文 */
export const TOOL_CATALOG_BUDGET = 2800
/** 单次最多展开的工具数（含内置工具） */
export const TOOL_CATALOG_MAX = 20
/** 溢出工具紧凑行（服务器分组 + 必填参数）的字符上限 */
const TOOL_OVERFLOW_BUDGET = 600
/** 连接器目录（服务器名 + 工具数 + 已绑定数）的字符上限与最多展示台数 */
const TOOL_SERVERS_BUDGET = 640
const TOOL_SERVERS_MAX = 10
/** 工具描述截断长度 */
const DESCRIPTION_MAX = 120
/** 参数摘要截断长度 */
const SCHEMA_SUMMARY_MAX = 200

function neutralize(text: string): string {
  return text
    .replace(/```/g, "'''")
    .replace(/zebby[-_]?tool/gi, 'zebby tool')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 把 inputSchema 压成「key:type」摘要，避免整段 JSON 吃掉预算 */
function summarizeSchema(raw: string): string {
  try {
    const schema = JSON.parse(raw) as {
      properties?: Record<string, { type?: unknown }>
      required?: unknown
    }
    const properties = schema.properties
    if (!properties || typeof properties !== 'object') return ''
    const required = new Set(Array.isArray(schema.required) ? schema.required : [])
    const parts = Object.entries(properties).map(([key, value]) => {
      const type = typeof value?.type === 'string' ? value.type : 'any'
      return `${key}${required.has(key) ? '' : '?'}:${type}`
    })
    if (parts.length === 0) return ''
    return `参数：${parts.join(', ')}`.slice(0, SCHEMA_SUMMARY_MAX)
  } catch {
    return ''
  }
}

/** 紧凑行只保留必填参数（key:type）；没有必填参数时返回空串 */
function summarizeRequired(raw: string): string {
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

/** 溢出工具的紧凑行：按服务器分组省掉重复前缀，并保留必填参数，保证仍能直接调用 */
interface OverflowTool {
  server: string
  tool: string
  /** 必填参数摘要，如 query:string；没有必填参数时为空 */
  required: string
}

function buildOverflowItem(serverName: string, name: string, inputSchemaJson: string): OverflowTool {
  return {
    server: neutralize(serverName),
    tool: neutralize(name),
    required: summarizeRequired(inputSchemaJson),
  }
}

/**
 * 预算或条数耗尽的已绑定工具：按服务器分组列名字，并附必填参数。
 * 模型仍可直接调用这些工具；只给一句"减少了绑定"会让它以为工具根本不存在。
 */
function buildOverflowLine(items: OverflowTool[]): string | null {
  if (items.length === 0) return null
  const head = '（其余已绑定工具可直接调用，也可用 内置工具 / tool.search 检索；括号内为必填参数：'
  const tail = '）'
  /** 给末尾「 等 N 个」预留位置，避免补字数时超出预算 */
  const reserve = 8
  let body = ''
  let shown = 0
  let lastServer = ''
  for (const item of items) {
    const signature = item.required ? `${item.tool}(${item.required})` : item.tool
    const piece =
      shown === 0
        ? `${item.server} / ${signature}`
        : item.server === lastServer
          ? `、${signature}`
          : `；${item.server} / ${signature}`
    if (head.length + body.length + piece.length + tail.length + reserve > TOOL_OVERFLOW_BUDGET) {
      break
    }
    body += piece
    shown += 1
    lastServer = item.server
  }
  const hidden = items.length - shown
  return `${head}${body}${hidden > 0 ? ` 等 ${items.length} 个` : ''}${tail}`
}

/**
 * 构建本轮可注入的工具清单：
 * - 房间总开关关闭时返回 null（不注入）；
 * - 内置工具（读写房间文件、受限脚本、按需加载技能）始终列出，不依赖 MCP 绑定；
 * - MCP 侧只列未归档且启用的服务器、且缓存里真实存在的已绑定工具；
 * - 超过 20 条或 2800 字符时，其余工具进入紧凑行：按服务器分组并带必填参数，仍可直接调用。
 */
export function buildToolsBlock(
  repos: Repositories,
  room: RoomRow,
  persona: PersonaRow,
  opts: { configAccess?: boolean; allowConfig?: boolean } = {},
): string | null {
  const settings = parseRoomSettingsJson(room.settingsJson)
  if (settings.toolsEnabled === false) return null

  // 未开启 shell 的房间不列出 shell/fs 工具，避免挤占工具预算（行为零回归）
  const shellAvailable = process.env.ZEBBY_SHELL !== '0'
  const shellEnabled = settings.shell?.enabled === true && shellAvailable
  // 生图/生视频工具只在配置了对应默认模型时出现；没配置就不占工具预算
  const imageReady = repos.modelConfigs.getDefault(room.workspaceId, 'image') !== null
  const videoReady = repos.modelConfigs.getDefault(room.workspaceId, 'video') !== null
  const defs = BUILTIN_TOOLS.filter((def) => {
    // 定时任务等无人值守回合不提供配置/诊断工具，避免反复建无人确认的审批卡
    if (
      opts.allowConfig === false &&
      (def.name.startsWith('config.') || def.name.startsWith('log.'))
    ) {
      return false
    }
    switch (def.availability) {
      case 'shell':
        return shellEnabled
      case 'config':
        return opts.configAccess === true
      case 'diagnostics':
        // 日志诊断只对管理员回合、且房间显式开启时列出
        return settings.diagnostics?.enabled === true && opts.configAccess === true
      case 'image':
        return imageReady
      case 'video':
        return videoReady
      case 'shell-disabled':
        return shellAvailable && !shellEnabled
      default:
        return true
    }
  })
  const capabilityLine = shellEnabled ? getCapabilityLine() : null

  const lines: string[] = []
  let used = 0
  if (capabilityLine) {
    lines.push(capabilityLine)
    used += capabilityLine.length + 1
  }
  for (const def of defs) {
    const schema = summarizeSchema(JSON.stringify(def.inputSchema))
    const line = `- ${BUILTIN_SERVER_NAME} / ${def.name}：${neutralize(def.description)}${schema ? `（${schema}）` : ''}`
    if (used + line.length > TOOL_CATALOG_BUDGET) break
    lines.push(line)
    used += line.length + 1
  }

  const bindings = repos.mcpServers.listBindings(persona.id)
  const available = new Map(
    repos.mcpServers
      .listActiveWithTools(persona.workspaceId)
      .map(({ server, tools }) => [server.id, { server, tools }]),
  )

  const overflow: OverflowTool[] = []
  for (const binding of bindings) {
    const entry = available.get(binding.serverId)
    if (!entry || !entry.server.enabled) continue
    const tool = entry.tools.find((item) => item.name === binding.toolName)
    if (!tool) continue
    const label = `${neutralize(entry.server.name)} / ${neutralize(tool.name)}`
    const schema = summarizeSchema(tool.inputSchemaJson)
    const description = neutralize(tool.description).slice(0, DESCRIPTION_MAX)
    const line = `- ${label}：${description}${schema ? `（${schema}）` : ''}`
    if (lines.length >= TOOL_CATALOG_MAX || used + line.length > TOOL_CATALOG_BUDGET) {
      overflow.push(buildOverflowItem(entry.server.name, tool.name, tool.inputSchemaJson))
      continue
    }
    lines.push(line)
    used += line.length + 1
  }

  // 连接器目录：工具多的服务器不可能全量展开，这里只给服务器名、id、工具数与已绑定数，
  // 并明确指路 tool.search；否则模型会以为没展开的能力根本不存在。
  const active = [...available.values()].filter(({ server }) => server.enabled)
  if (active.length > 0) {
    const boundCount = new Map<string, number>()
    for (const binding of bindings) {
      boundCount.set(binding.serverId, (boundCount.get(binding.serverId) ?? 0) + 1)
    }
    const overview: string[] = []
    let overviewUsed = 0
    let overviewShown = 0
    for (const { server, tools } of active) {
      if (overviewShown >= TOOL_SERVERS_MAX) break
      const line =
        `- ${neutralize(server.name)}（id: ${server.id}）：${tools.length} 个工具，` +
        `已绑定 ${boundCount.get(server.id) ?? 0} 个`
      if (overviewUsed + line.length > TOOL_SERVERS_BUDGET) break
      overview.push(line)
      overviewUsed += line.length + 1
      overviewShown += 1
    }
    if (overview.length > 0) {
      lines.push(
        '【外部工具服务器】（未列出的工具用 内置工具 / tool.search 按关键词或服务器检索，tool.describe 看完整参数）',
      )
      lines.push(...overview)
      if (overviewShown < active.length) {
        lines.push('（其余服务器省略，同样可用 tool.search 检索）')
      }
    }
  }

  if (lines.length === 0) return null
  const overflowLine = buildOverflowLine(overflow)
  if (overflowLine) lines.push(overflowLine)
  return buildToolsDirective(lines.join('\n'), settings.toolCallsPerRound ?? TOOL_REQUESTS_PER_ROUND, shellEnabled)
}
