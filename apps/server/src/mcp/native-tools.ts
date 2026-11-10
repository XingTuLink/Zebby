import type { ToolCallSpec, ToolDefinitionSpec } from '@zebby/core'
import type { PersonaRow, Repositories, RoomRow } from '@zebby/db'
import { parseRoomSettingsJson } from '../serializers.js'
import { BUILTIN_SERVER_NAME, BUILTIN_TOOLS } from '../tools/builtin.js'
import { TOOL_CATALOG_MAX } from './tool-catalog.js'
import type { ToolRequest } from './tool-block.js'

/** 原生工具描述在请求体里的长度上限：太长会持续挤占上下文 */
const NATIVE_DESCRIPTION_MAX = 300
/** 未命中映射的调用记到这个名字下，执行器按未绑定处理并给出可见失败说明 */
export const NATIVE_UNKNOWN_SERVER = 'native'

/** 原生函数名映射回宿主语义：server 为'内置工具'时表示内置工具 */
export interface NativeToolTarget {
  server: string
  tool: string
}

export interface NativeToolSet {
  definitions: ToolDefinitionSpec[]
  /** 原生函数名 → 宿主 (server, tool)；调用回来时据此还原 */
  resolve: Map<string, NativeToolTarget>
  /**
   * 工具名 token → 宿主工具：函数名里的序号会随绑定顺序变化而漂移，
   * 模型沿用历史里的旧函数名时按 token 兜底还原；同名工具无法区分时记 null。
   */
  aliases: Map<string, NativeToolTarget | null>
}

/**
 * 函数名归一：OpenAI 只接受字母数字下划线与短横。
 * 中文服务器名会被折成下划线，因此 MCP 工具用「序号 + 工具名」命名，
 * 服务器与工具的归属写在描述里，保证模型还能分清是哪一个。
 */
function asciiToken(raw: string, fallback: string): string {
  const token = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return token.length > 0 ? token : fallback
}

/** 内置工具的 parameters 已是对象；MCP 的 inputSchemaJson 需要解析并兜底为空对象 */
function parseParameters(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const schema = parsed as Record<string, unknown>
      if (typeof schema.type === 'string') return schema
    }
  } catch {
    // 坏 schema 不阻断调用：给空对象，模型仍可凭描述判断参数
  }
  return { type: 'object', properties: {} }
}

/**
 * 构建本轮的原生工具声明（与文本围栏清单同一套可用性规则）：
 * - 房间总开关关闭时返回 null；
 * - 内置工具按 shell / config 可用性过滤；
 * - MCP 只取未归档且启用、且该分身真实绑定过的工具；
 * - 最多 TOOL_CATALOG_MAX 条，与提示层清单口径一致。
 */
export function buildNativeTools(
  repos: Repositories,
  room: RoomRow,
  persona: PersonaRow,
  opts: { configAccess?: boolean; allowConfig?: boolean } = {},
): NativeToolSet | null {
  const settings = parseRoomSettingsJson(room.settingsJson)
  if (settings.toolsEnabled === false) return null

  const shellEnabled = settings.shell?.enabled === true && process.env.ZEBBY_SHELL !== '0'
  const shellAvailable = process.env.ZEBBY_SHELL !== '0'
  // 生图/生视频工具只在配了对应默认模型时声明，未配置就不给模型空转的机会
  const imageReady = repos.modelConfigs.getDefault(room.workspaceId, 'image') !== null
  const videoReady = repos.modelConfigs.getDefault(room.workspaceId, 'video') !== null
  const definitions: ToolDefinitionSpec[] = []
  const resolve = new Map<string, NativeToolTarget>()
  const aliases = new Map<string, NativeToolTarget | null>()
  const usedNames = new Set<string>()

  const claimName = (base: string): string => {
    let name = base.slice(0, 64)
    let suffix = 2
    while (usedNames.has(name)) {
      name = `${base.slice(0, 60)}_${suffix}`
      suffix += 1
    }
    usedNames.add(name)
    return name
  }

  for (const def of BUILTIN_TOOLS) {
    if (definitions.length >= TOOL_CATALOG_MAX) break
    if (
      opts.allowConfig === false &&
      (def.name.startsWith('config.') || def.name.startsWith('log.'))
    ) {
      continue
    }
    if (def.availability === 'shell' && !shellEnabled) continue
    if (def.availability === 'shell-disabled' && (shellEnabled || !shellAvailable)) continue
    if (def.availability === 'image' && !imageReady) continue
    if (def.availability === 'video' && !videoReady) continue
    if (def.availability === 'config' && opts.configAccess !== true) continue
    if (
      def.availability === 'diagnostics' &&
      (settings.diagnostics?.enabled !== true || opts.configAccess !== true)
    ) {
      continue
    }
    const name = claimName(`zebby_${asciiToken(def.name, 'tool')}`)
    definitions.push({
      name,
      description: def.description.slice(0, NATIVE_DESCRIPTION_MAX),
      parameters: def.inputSchema as unknown as Record<string, unknown>,
    })
    resolve.set(name, { server: BUILTIN_SERVER_NAME, tool: def.name })
  }

  const bindings = repos.mcpServers.listBindings(persona.id)
  const available = new Map(
    repos.mcpServers
      .listActiveWithTools(persona.workspaceId)
      .map(({ server, tools }) => [server.id, { server, tools }]),
  )

  let mcpIndex = 0
  for (const binding of bindings) {
    if (definitions.length >= TOOL_CATALOG_MAX) break
    const entry = available.get(binding.serverId)
    if (!entry || !entry.server.enabled) continue
    const tool = entry.tools.find((item) => item.name === binding.toolName)
    if (!tool) continue
    mcpIndex += 1
    const token = asciiToken(tool.name, 'tool')
    const name = claimName(`mcp_${mcpIndex}_${token}`)
    const description = `【${entry.server.name} / ${tool.name}】${tool.description}`
    definitions.push({
      name,
      description: description.slice(0, NATIVE_DESCRIPTION_MAX),
      parameters: parseParameters(tool.inputSchemaJson),
    })
    const target: NativeToolTarget = { server: entry.server.name, tool: tool.name }
    resolve.set(name, target)
    // 同一个 token 对应多个服务器/工具时无法唯一还原，置空表示「不猜」
    aliases.set(token, aliases.has(token) ? null : target)
  }

  if (definitions.length === 0) return null
  return { definitions, resolve, aliases }
}

/** 模型回传的 arguments 是 JSON 字符串；容错解析成对象，失败时按空参数执行 */
function parseCallArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * 旧函数名兜底：绑定顺序变化后 mcp_<序号>_<工具名> 的序号会漂移，
 * 模型可能沿用历史里的旧序号。按工具名 token 唯一命中时还原，歧义则维持未绑定。
 */
function recoverTarget(set: NativeToolSet, name: string): NativeToolTarget | undefined {
  const match = /^mcp_\d+_(.+)$/.exec(name)
  if (!match) return undefined
  return set.aliases.get(match[1]!) ?? undefined
}

/**
 * 原生调用 → 宿主工具请求。
 * 未命中声明的调用仍保留（记成未绑定），让模型在下一轮看到失败说明而不是被静默丢弃；
 * 超过单轮额度的调用按文本围栏同样的口径截断。
 */
export function resolveNativeToolCalls(
  set: NativeToolSet,
  calls: ToolCallSpec[],
  maxCalls: number,
): { requests: ToolRequest[]; dropped: number } {
  const requests: ToolRequest[] = []
  let dropped = 0
  for (const call of calls) {
    if (requests.length >= maxCalls) {
      dropped += 1
      continue
    }
    const target = set.resolve.get(call.name) ?? recoverTarget(set, call.name)
    requests.push({
      id: call.id,
      nativeName: call.name,
      server: target?.server ?? NATIVE_UNKNOWN_SERVER,
      tool: target?.tool ?? call.name,
      arguments: parseCallArguments(call.arguments),
    })
  }
  return { requests, dropped }
}
