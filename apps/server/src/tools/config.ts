import type { Repositories, RoomRow } from '@zebby/db'
import type { SecretCipher } from '@zebby/model-gateway'
import { builtinError, type BuiltinToolResult } from './common.js'
import {
  CONFIG_SECTIONS,
  ConfigActionError,
  OPEN_FOR_ALL_TURNS,
  buildConfigSnapshot,
  previewConfigProposal,
  toConfigProposalDto,
  type ConfigSection,
} from '../domain/config-center.js'
import {
  SECRET_MASK,
  configProposalDtoSchema,
  type ConfigProposalDto,
} from '@zebby/shared'

/** 允许携带密钥的配置动作：这些动作的 apiKey 会脱敏成 ***，真值单独加密落库 */
const SECRET_ACTIONS = new Set(['model.create', 'model.patch'])

/**
 * 区段别名：模型常把复数写成单数、或照着中文工具描述直接填中文区段，
 * 这里统一归一，避免一次叫法偏差就让整轮对话报废。
 */
const SECTION_ALIASES: Record<string, ConfigSection> = {
  model: 'models',
  模型: 'models',
  模型配置: 'models',
  embedding: 'embedding',
  向量化: 'embedding',
  向量化配置: 'embedding',
  嵌入: 'embedding',
  system: 'system',
  setting: 'system',
  settings: 'system',
  config: 'system',
  系统: 'system',
  系统配置: 'system',
  系统设置: 'system',
  设置: 'system',
  全局: 'system',
  member: 'members',
  user: 'members',
  users: 'members',
  成员: 'members',
  成员配置: 'members',
  部门: 'members',
  角色: 'members',
  账号: 'members',
  用户: 'members',
  persona: 'personas',
  分身: 'personas',
  分身配置: 'personas',
  room: 'rooms',
  房间: 'rooms',
  房间配置: 'rooms',
  会话: 'rooms',
  skill: 'skills',
  技能: 'skills',
  技能配置: 'skills',
  mcpserver: 'mcp',
  mcps: 'mcp',
  mcp: 'mcp',
  tool: 'mcp',
  tools: 'mcp',
  外部工具: 'mcp',
  外部工具服务器: 'mcp',
  工具: 'mcp',
  工具服务器: 'mcp',
  服务器: 'mcp',
  action: 'actions',
  动作: 'actions',
  动作清单: 'actions',
  可用动作: 'actions',
  可提议动作: 'actions',
  可提议动作清单: 'actions',
}

/** 单个 key 查表：先查规范区段，再查别名 */
function resolveSectionKey(key: string): ConfigSection | null {
  if ((CONFIG_SECTIONS as readonly string[]).includes(key)) return key as ConfigSection
  return SECTION_ALIASES[key] ?? null
}

/** 归一区段名：忽略大小写与分隔符，接受单数/中英文/带「配置、清单」等后缀的写法 */
function normalizeSection(raw: string): ConfigSection | null {
  const key = raw.trim().toLowerCase().replace(/[_\-\s]/g, '')
  if (!key) return null
  const direct = resolveSectionKey(key)
  if (direct) return direct
  // 「分身配置」「房间列表」「可提议动作清单」这类说法去掉尾部修饰再试一次
  return resolveSectionKey(key.replace(/(配置|信息|列表|清单)+$/, ''))
}

/** config.get：读取全局配置与可提议动作，供模型决定改什么 */
export function configGet(
  repos: Repositories,
  room: RoomRow,
  args: Record<string, unknown>,
  opts: { limited?: boolean } = {},
): BuiltinToolResult {
  // 非管理员回合只开放模型与分身目录：够用来替用户配模型、找具备能力的分身补人
  const raw = typeof args.section === 'string' ? args.section : opts.limited ? 'models' : 'actions'
  const section = normalizeSection(raw)
  if (!section) {
    return builtinError(
      `未知的配置区段：${raw}（可用：${CONFIG_SECTIONS.join(' / ')}；` +
        '单数 persona / room / skill 与中文「分身 / 房间 / 技能 / 成员 / 外部工具 / 动作」都接受）',
    )
  }
  if (opts.limited && section !== 'models' && section !== 'personas') {
    return builtinError('未获授权：这个回合只能读取模型与分身区段（models / personas），其余配置请让管理员发起')
  }
  const detailId = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined
  const text = buildConfigSnapshot(repos, room.workspaceId, section, room, detailId, opts)
  return { text: text.slice(0, 12_000), isError: false }
}

/** config.requestApproval：创建审批卡并即时推送到房间，不直接写库 */
export function configApply(
  repos: Repositories,
  room: RoomRow,
  personaId: string,
  messageId: string,
  args: Record<string, unknown>,
  onProposed?: (room: RoomRow, proposal: ConfigProposalDto) => void,
  cipher?: SecretCipher,
  opts: { limited?: boolean } = {},
): BuiltinToolResult {
  const action = typeof args.action === 'string' ? args.action.trim() : ''
  if (!action) return builtinError('缺少 action（要执行的配置动作 id）')
  // 非管理员回合只允许提议模型、分身与补人：审批卡仍只对持配置权限的真人展示，确认后才落库
  if (opts.limited && !OPEN_FOR_ALL_TURNS.has(action)) {
    return builtinError(
      `未获授权：这个回合只能提议 ${[...OPEN_FOR_ALL_TURNS].join(' / ')}，不能提议 ${action}；` +
        '其余变更请让管理员直接发起',
    )
  }
  const payload = args.args
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return builtinError('args 必须是对象')
  }
  if (repos.configProposals.findPendingByMessage(room.id, messageId)) {
    return builtinError('本条消息已有一条待审批的配置变更，请等待管理员处理后再说')
  }
  // 密钥不进 inputJson：审批卡、日志与前端只能看到 ***，真值单独加密存放
  let secret: string | null = null
  let safePayload: Record<string, unknown> = payload as Record<string, unknown>
  if (SECRET_ACTIONS.has(action)) {
    const rawKey = (payload as Record<string, unknown>).apiKey
    if (typeof rawKey === 'string' && rawKey.length > 0) {
      if (!cipher) return builtinError('服务端缺少密钥加密能力，无法接收密钥')
      secret = rawKey
      safePayload = { ...(payload as Record<string, unknown>), apiKey: SECRET_MASK }
    }
  }
  try {
    const preview = previewConfigProposal(repos, room.workspaceId, action, safePayload, room.id)
    const inputJson = JSON.stringify(preview.args)
    // 同房同动作同参数的重复提议（多个分身各自发起）只保留第一张审批卡
    if (repos.configProposals.findPendingBySignature(room.id, action, inputJson)) {
      return builtinError('同样的配置变更已有一条待审批的提案，请等待管理员处理，不要重复提交')
    }
    const row = repos.configProposals.create({
      roomId: room.id,
      messageId,
      personaId,
      action,
      inputJson,
      secretsEncrypted: secret ? cipher!.encrypt(secret) : null,
      beforeJson: JSON.stringify(preview.before),
      changesJson: JSON.stringify(preview.changes),
    })
    const dto = configProposalDtoSchema.parse(toConfigProposalDto(row))
    onProposed?.(room, dto)
    const fields = preview.changes
      .map((c) => c.field)
      .slice(0, 6)
      .join('、')
    return {
      text:
        `审批卡已生成并推送到房间（动作 ${action}；涉及 ${fields}）。` +
        '卡片只对持配置管理权限的账号展示，管理员确认后才会真正写入；在收到确认前不要声称已生效。',
      isError: false,
    }
  } catch (err) {
    if (err instanceof ConfigActionError) return builtinError(err.message)
    return builtinError(err instanceof Error ? err.message : String(err))
  }
}
