import { buildToolsDirective } from '@zebby/prompts'
import type { PersonaRow, Repositories, RoomRow } from '@zebby/db'
import { parseRoomSettingsJson } from '../serializers.js'
import { BUILTIN_SERVER_NAME, BUILTIN_TOOLS } from '../tools/builtin.js'
import { getCapabilityLine } from '../tools/capabilities.js'

/** 工具清单的字符预算：每轮都在 prompt 里，过大持续挤占上下文 */
export const TOOL_CATALOG_BUDGET = 2400
/** 单次最多列出的工具数 */
export const TOOL_CATALOG_MAX = 20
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

/**
 * 构建本轮可注入的工具清单：
 * - 房间总开关关闭时返回 null（不注入）；
 * - 内置工具（读写房间文件、受限脚本）始终列出，不依赖 MCP 绑定；
 * - MCP 侧只列未归档且启用的服务器、且缓存里真实存在的已绑定工具；
 * - 超过 20 个或 2400 字符时截断并显式说明还有多少未列出。
 */
export function buildToolsBlock(
  repos: Repositories,
  room: RoomRow,
  persona: PersonaRow,
  opts: { configAccess?: boolean } = {},
): string | null {
  const settings = parseRoomSettingsJson(room.settingsJson)
  if (settings.toolsEnabled === false) return null

  // 未开启 shell 的房间不列出 shell/fs 工具，避免挤占工具预算（行为零回归）
  const shellEnabled = settings.shell?.enabled === true && process.env.ZEBBY_SHELL !== '0'
  const defs = BUILTIN_TOOLS.filter(
    (def) =>
      (def.availability !== 'shell' || shellEnabled) &&
      (def.availability !== 'config' || opts.configAccess === true),
  )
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

  let omitted = 0
  for (const binding of bindings) {
    const entry = available.get(binding.serverId)
    if (!entry || !entry.server.enabled) continue
    const tool = entry.tools.find((item) => item.name === binding.toolName)
    if (!tool) continue
    if (lines.length >= TOOL_CATALOG_MAX) {
      omitted += 1
      continue
    }
    const schema = summarizeSchema(tool.inputSchemaJson)
    const description = neutralize(tool.description).slice(0, DESCRIPTION_MAX)
    const line = `- ${neutralize(entry.server.name)} / ${neutralize(tool.name)}：${description}${schema ? `（${schema}）` : ''}`
    if (used + line.length > TOOL_CATALOG_BUDGET) {
      omitted += 1
      continue
    }
    lines.push(line)
    used += line.length + 1
  }

  if (lines.length === 0) return null
  if (omitted > 0) {
    lines.push(`（另有 ${omitted} 个已绑定工具未列出，可在设置中减少绑定）`)
  }
  return buildToolsDirective(lines.join('\n'), settings.toolCallsPerRound ?? 3, shellEnabled)
}
