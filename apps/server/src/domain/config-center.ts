import { z } from 'zod'
import { UniqueViolationError, parseRolePermissions } from '@zebby/db'
import type { PersonaRow, Repositories, RoomRow, SkillRow } from '@zebby/db'
import type { SecretCipher } from '@zebby/model-gateway'
import {
  MCP_ARGS_MAX,
  MCP_ARG_VALUE_MAX,
  MCP_BINDINGS_MAX,
  MCP_NAME_MAX,
  MCP_SERVERS_MAX,
  MCP_TIMEOUT_MAX_MS,
  MCP_TIMEOUT_MIN_MS,
  NAME_MAX,
  PERSONALITY_MAX,
  PERSONAS_MAX,
  PERSONA_SKILL_MAX,
  ROOM_TITLE_MAX,
  SECRET_MASK,
  SKILL_BODY_MAX,
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
  SKILL_REQUIRES_MAX,
  defaultInputModalities,
  mcpServerCreateSchema,
  modelConfigCreateSchema,
  modelConfigPatchSchema,
  permissionKeySchema,
  personaMcpBindingSchema,
  roomSettingsSchema,
  seatRoleSchema,
  skillRequireSchema,
  systemSettingValueSchemas,
  userStatusSchema,
  type ConfigChange,
  type ConfigProposalDto,
  type SystemSettingKey,
} from '@zebby/shared'
import { defaultSkillIds } from './default-skills.js'

/** 可由分身提议修改的系统配置键（端口改动需重启，不开放给模型） */
const AI_SYSTEM_KEYS = [
  'registration.selfServeEnabled',
  'invite.defaultTtlMinutes',
  'session.accountTtlDays',
  'room.defaults',
] as const
type AiSystemKey = (typeof AI_SYSTEM_KEYS)[number]

/** 读取区段：给出未知区段时由调用方回错 */
export const CONFIG_SECTIONS = [
  'models',
  'embedding',
  'system',
  'members',
  'personas',
  'rooms',
  'skills',
  'mcp',
  'actions',
] as const
export type ConfigSection = (typeof CONFIG_SECTIONS)[number]

/** 单房间在席分身上限（与建房 personaIds 的协议上限保持一致） */
const ROOM_SEAT_MAX = 50

/** 配置动作校验失败：文本直接回给模型，不落库 */
export class ConfigActionError extends Error {}

interface ConfigActionDef {
  id: string
  group: Exclude<ConfigSection, 'actions'>
  /** 给模型与审批卡的动作说明 */
  description: string
  /** 参数形状说明（注入 config.get 的"可用动作"清单） */
  usage: string
  schema: z.ZodTypeAny
  before(
    repos: Repositories,
    workspaceId: string,
    args: unknown,
    roomId: string | null,
  ): Record<string, unknown>
  after(
    repos: Repositories,
    workspaceId: string,
    args: unknown,
    roomId: string | null,
  ): Record<string, unknown>
  apply(
    repos: Repositories,
    workspaceId: string,
    args: unknown,
    roomId: string | null,
    cipher?: SecretCipher,
  ): Record<string, unknown>
}

/** 值转审批卡可读字符串；对象序列化为 JSON */
function fmt(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  return JSON.stringify(value)
}

function modelName(repos: Repositories, id: string | null | undefined): string | null {
  if (!id) return null
  return repos.modelConfigs.getSafe(id)?.name ?? null
}

function departmentName(repos: Repositories, id: string | null | undefined): string | null {
  if (!id) return null
  return repos.departments.get(id)?.name ?? null
}

function roleNames(repos: Repositories, ids: string[]): string | null {
  if (ids.length === 0) return null
  return ids.map((id) => repos.roles.get(id)?.name ?? id).join(', ')
}

function requireModel(repos: Repositories, id: string, workspaceId: string) {
  const config = repos.modelConfigs.getSafe(id)
  if (!config || config.workspaceId !== workspaceId) throw new ConfigActionError('该模型配置不存在')
  return config
}

/** 配置动作里要读写密钥，拿含密文的完整行；跨工作区与已归档配置一律拒绝 */
function requireWorkspaceModel(repos: Repositories, workspaceId: string, id: string) {
  const config = repos.modelConfigs.get(id)
  if (!config || config.workspaceId !== workspaceId || config.archivedAt)
    throw new ConfigActionError('该模型配置不存在')
  return config
}

/** 模态以 JSON 文本落库：损坏或非法值按 kind 给默认 */
function parseModalities(raw: string | null, kind: string): string[] {
  if (!raw) return kind === 'llm' ? ['text'] : []
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : kind === 'llm' ? ['text'] : []
  } catch {
    return kind === 'llm' ? ['text'] : []
  }
}

/** 模型配置在审批卡里的展示快照 */
function modelSnapshot(repos: Repositories, id: string): Record<string, unknown> {
  const config = repos.modelConfigs.get(id)
  if (!config) throw new ConfigActionError('模型配置不存在')
  return {
    name: config.name,
    kind: config.kind,
    protocol: config.protocol,
    baseUrl: config.baseUrl,
    modelName: config.modelName,
    apiKey: config.apiKeyEncrypted ? SECRET_MASK : null,
    inputModalities: parseModalities(config.inputModalities, config.kind).join('/'),
    priceInput: config.priceInputPerMtok,
    priceOutput: config.priceOutputPerMtok,
    enabled: config.enabled,
    isDefault: config.isDefault,
  }
}

const ACTIONS: Readonly<Record<string, ConfigActionDef>> = {
  'system.set': {
    id: 'system.set',
    group: 'system',
    description: '修改一项系统配置（注册、邀请时效、会话有效期、房间默认上限）',
    usage: 'key: 配置键；value: 对应的完整值（room.defaults 需要整个对象）',
    schema: z
      .object({ key: z.enum(AI_SYSTEM_KEYS), value: z.unknown() })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { key: AiSystemKey }
      return { [args.key]: repos.systemSettings.get(args.key) }
    },
    after(repos, _workspaceId, raw) {
      const args = raw as { key: AiSystemKey; value: unknown }
      return { [args.key]: args.value }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as { key: AiSystemKey; value: unknown }
      const parsed = systemSettingValueSchemas[args.key as SystemSettingKey].safeParse(args.value)
      if (!parsed.success) throw new ConfigActionError('配置值不符合约束')
      const row = repos.systemSettings.set(args.key, parsed.data)
      if (!row) throw new ConfigActionError('配置写入失败')
      return { [args.key]: repos.systemSettings.get(args.key) }
    },
  },
  'model.setDefault': {
    id: 'model.setDefault',
    group: 'models',
    description: '把某个模型设为该能力（对话/语音识别/语音合成）的默认',
    usage: 'modelConfigId: 模型配置 id',
    schema: z.object({ modelConfigId: z.string().min(1) }).strict(),
    before(repos, workspaceId, raw) {
      const args = raw as { modelConfigId: string }
      const config = requireModel(repos, args.modelConfigId, workspaceId)
      return { defaultModel: modelName(repos, repos.modelConfigs.getDefault(workspaceId, config.kind)?.id) }
    },
    after(repos, workspaceId, raw) {
      const args = raw as { modelConfigId: string }
      return { defaultModel: requireModel(repos, args.modelConfigId, workspaceId).name }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as { modelConfigId: string }
      const config = requireModel(repos, args.modelConfigId, workspaceId)
      if (!config.enabled) throw new ConfigActionError('停用的模型不能设为默认')
      const row = repos.modelConfigs.setDefault(workspaceId, config.id)
      if (!row) throw new ConfigActionError('设置默认模型失败')
      return { defaultModel: row.name }
    },
  },
  'model.setEnabled': {
    id: 'model.setEnabled',
    group: 'models',
    description: '启用或停用一个模型配置',
    usage: 'modelConfigId: 模型配置 id；enabled: true/false',
    schema: z.object({ modelConfigId: z.string().min(1), enabled: z.boolean() }).strict(),
    before(repos, workspaceId, raw) {
      const args = raw as { modelConfigId: string }
      const config = requireModel(repos, args.modelConfigId, workspaceId)
      return { model: config.name, enabled: config.enabled }
    },
    after(repos, workspaceId, raw) {
      const args = raw as { modelConfigId: string; enabled: boolean }
      return { model: requireModel(repos, args.modelConfigId, workspaceId).name, enabled: args.enabled }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as { modelConfigId: string; enabled: boolean }
      const config = requireModel(repos, args.modelConfigId, workspaceId)
      const row = repos.modelConfigs.update(config.id, { enabled: args.enabled })
      if (!row) throw new ConfigActionError('更新模型状态失败')
      return { model: row.name, enabled: row.enabled }
    },
  },
  'model.create': {
    id: 'model.create',
    group: 'models',
    description: '新增一个模型配置（对话 / 语音识别 / 语音合成 / 生图 / 生视频）',
    usage:
      'name、kind、protocol、baseUrl、modelName 必填；kind 取 llm/asr/tts/image/video；' +
      'apiKey 可选（审批卡里只显示 ***，管理员确认后才加密落库）；' +
      'inputModalities 可选（对话模型声明 text/image/video/audio，声明 image 后才能看图）；' +
      'priceInputPerMtok/priceOutputPerMtok 留空即 0，由用户后续填写',
    schema: modelConfigCreateSchema,
    before() {
      return {
        name: null,
        kind: null,
        baseUrl: null,
        modelName: null,
        apiKey: null,
        enabled: null,
        isDefault: null,
      }
    },
    after(_repos, _workspaceId, raw) {
      const d = raw as z.infer<typeof modelConfigCreateSchema>
      return {
        name: d.name,
        kind: d.kind,
        baseUrl: d.baseUrl,
        modelName: d.modelName,
        apiKey: d.apiKey ? SECRET_MASK : null,
        enabled: d.enabled,
        isDefault: d.isDefault ?? null,
      }
    },
    apply(repos, workspaceId, raw, _roomId, cipher) {
      const d = raw as z.infer<typeof modelConfigCreateSchema>
      if (d.apiKey && !cipher) throw new ConfigActionError('缺少密钥加密器，无法保存密钥')
      // 每种能力的首个配置自动成为该能力的默认
      const makeDefault =
        d.isDefault ?? !repos.modelConfigs.existsInWorkspace(workspaceId, d.kind)
      try {
        const row = repos.modelConfigs.create({
          workspaceId,
          name: d.name,
          kind: d.kind,
          capability: d.capability ? JSON.stringify(d.capability) : null,
          protocol: d.protocol,
          baseUrl: d.baseUrl,
          modelName: d.modelName,
          apiKeyEncrypted: d.apiKey ? cipher!.encrypt(d.apiKey) : null,
          keyEncVersion: d.apiKey ? cipher!.version : 0,
          priceInputPerMtok: d.priceInputPerMtok,
          priceOutputPerMtok: d.priceOutputPerMtok,
          numCtx: d.numCtx ?? null,
          contextBudget: d.contextBudget ?? null,
          providerPreset: d.providerPreset ?? null,
          inputModalities: JSON.stringify(d.inputModalities ?? defaultInputModalities(d.kind)),
          supportsTools: d.supportsTools ?? false,
          supportsReasoning: d.supportsReasoning ?? false,
          enabled: d.enabled,
          isDefault: makeDefault,
        })
        const saved = makeDefault
          ? repos.modelConfigs.setDefault(workspaceId, row.id) ?? row
          : row
        return modelSnapshot(repos, saved.id)
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('模型配置名已存在')
        throw err
      }
    },
  },
  'model.patch': {
    id: 'model.patch',
    group: 'models',
    description: '修改模型配置的地址、模型名、密钥、模态、价格或启停',
    usage:
      'modelConfigId 必填；其余字段按需给出。apiKey 传新值=更换（审批卡显示 ***），' +
      '传 null=清除密钥，不传=保持；kind 不可修改',
    schema: modelConfigPatchSchema.extend({ modelConfigId: z.string().min(1) }),
    before(repos, _workspaceId, raw) {
      return modelSnapshot(repos, (raw as { modelConfigId: string }).modelConfigId)
    },
    after(repos, workspaceId, raw) {
      const args = raw as z.infer<typeof modelConfigPatchSchema> & { modelConfigId: string }
      const current = requireWorkspaceModel(repos, workspaceId, args.modelConfigId)
      return {
        name: args.name ?? current.name,
        protocol: args.protocol ?? current.protocol,
        baseUrl: args.baseUrl ?? current.baseUrl,
        modelName: args.modelName ?? current.modelName,
        apiKey:
          args.apiKey === undefined
            ? (current.apiKeyEncrypted ? SECRET_MASK : null)
            : args.apiKey
              ? SECRET_MASK
              : null,
        inputModalities:
          args.inputModalities !== undefined
            ? args.inputModalities.join('/')
            : parseModalities(current.inputModalities, current.kind).join('/'),
        priceInput: args.priceInputPerMtok ?? current.priceInputPerMtok,
        priceOutput: args.priceOutputPerMtok ?? current.priceOutputPerMtok,
        enabled: args.enabled ?? current.enabled,
      }
    },
    apply(repos, workspaceId, raw, _roomId, cipher) {
      const args = raw as z.infer<typeof modelConfigPatchSchema> & { modelConfigId: string }
      const current = requireWorkspaceModel(repos, workspaceId, args.modelConfigId)
      const patch: Record<string, unknown> = {}
      if (args.name !== undefined) patch.name = args.name
      if (args.protocol !== undefined) patch.protocol = args.protocol
      if (args.baseUrl !== undefined) patch.baseUrl = args.baseUrl
      if (args.modelName !== undefined) patch.modelName = args.modelName
      if (args.priceInputPerMtok !== undefined) patch.priceInputPerMtok = args.priceInputPerMtok
      if (args.priceOutputPerMtok !== undefined) patch.priceOutputPerMtok = args.priceOutputPerMtok
      if (args.numCtx !== undefined) patch.numCtx = args.numCtx
      if (args.contextBudget !== undefined) patch.contextBudget = args.contextBudget
      if (args.capability !== undefined) {
        patch.capability = args.capability ? JSON.stringify(args.capability) : null
      }
      if (args.providerPreset !== undefined) patch.providerPreset = args.providerPreset
      if (args.inputModalities !== undefined) {
        patch.inputModalities = JSON.stringify(args.inputModalities)
      }
      if (args.supportsTools !== undefined) patch.supportsTools = args.supportsTools
      if (args.supportsReasoning !== undefined) patch.supportsReasoning = args.supportsReasoning
      if (args.enabled !== undefined) patch.enabled = args.enabled
      // apiKey：传 *** 表示沿用当前密钥；null 清除；新值加密后落库
      if (args.apiKey !== undefined && args.apiKey !== SECRET_MASK) {
        if (args.apiKey) {
          if (!cipher) throw new ConfigActionError('缺少密钥加密器，无法保存密钥')
          patch.apiKeyEncrypted = cipher.encrypt(args.apiKey)
          patch.keyEncVersion = cipher.version
        } else {
          patch.apiKeyEncrypted = null
          patch.keyEncVersion = 0
        }
      }
      try {
        const updated = repos.modelConfigs.update(current.id, patch)
        if (!updated) throw new ConfigActionError('更新模型配置失败')
        if (args.isDefault === true) {
          const row = repos.modelConfigs.setDefault(workspaceId, current.id)
          if (!row) throw new ConfigActionError('设置默认模型失败')
          return modelSnapshot(repos, row.id)
        }
        return modelSnapshot(repos, updated.id)
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('模型配置名已存在')
        throw err
      }
    },
  },
  'model.delete': {
    id: 'model.delete',
    group: 'models',
    description: '删除一个模型配置（仍被分身引用时会拒绝，需先改配分身）',
    usage: 'modelConfigId: 模型配置 id',
    schema: z.object({ modelConfigId: z.string().min(1) }).strict(),
    before(repos, workspaceId, raw) {
      const config = requireWorkspaceModel(repos, workspaceId, (raw as { modelConfigId: string }).modelConfigId)
      return { name: config.name, status: config.enabled ? '启用' : '停用' }
    },
    after(repos, workspaceId, raw) {
      const config = requireWorkspaceModel(repos, workspaceId, (raw as { modelConfigId: string }).modelConfigId)
      return { name: config.name, status: '已删除' }
    },
    apply(repos, workspaceId, raw) {
      const config = requireWorkspaceModel(repos, workspaceId, (raw as { modelConfigId: string }).modelConfigId)
      // 归档保留历史引用；仍有未归档分身绑着它时必须先换绑，否则活跃分身会指向不可用配置
      if (repos.personas.countByModelConfig(config.id) > 0) {
        throw new ConfigActionError('该模型仍被分身引用，请先给分身换模型')
      }
      if (!repos.modelConfigs.archive(config.id)) throw new ConfigActionError('模型配置不存在')
      return { 名称: config.name, 状态: '已删除' }
    },
  },

  'embedding.setEnabled': {
    id: 'embedding.setEnabled',
    group: 'embedding',
    description: '启用指定的向量化配置（同工作区至多一个启用中）',
    usage: 'embeddingConfigId: 向量化配置 id',
    schema: z.object({ embeddingConfigId: z.string().min(1) }).strict(),
    before(repos, workspaceId) {
      const current = repos.embeddingConfigs.getEnabled(workspaceId)
      return { embedding: current?.name ?? null }
    },
    after(repos, workspaceId, raw) {
      const args = raw as { embeddingConfigId: string }
      const target = repos.embeddingConfigs.getSafe(args.embeddingConfigId)
      if (!target || target.workspaceId !== workspaceId) throw new ConfigActionError('该向量化配置不存在')
      return { embedding: target.name }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as { embeddingConfigId: string }
      const target = repos.embeddingConfigs.getSafe(args.embeddingConfigId)
      if (!target || target.workspaceId !== workspaceId) throw new ConfigActionError('该向量化配置不存在')
      const row = repos.embeddingConfigs.setEnabled(workspaceId, target.id)
      if (!row) throw new ConfigActionError('启用向量化配置失败')
      return { embedding: row.name }
    },
  },
  'department.create': {
    id: 'department.create',
    group: 'members',
    description: '新建一个部门',
    usage: 'name: 部门名；parentId?: 上级部门 id（缺省为根）；sortOrder?: 排序值',
    schema: z
      .object({
        name: z.string().trim().min(1).max(NAME_MAX),
        parentId: z.string().nullable().optional(),
        sortOrder: z.number().int().optional(),
      })
      .strict(),
    before() {
      return { name: null, parent: null, sortOrder: null }
    },
    after(repos, _workspaceId, raw) {
      const args = raw as { name: string; parentId?: string | null; sortOrder?: number }
      if (args.parentId && !repos.departments.get(args.parentId)) {
        throw new ConfigActionError('上级部门不存在')
      }
      return {
        name: args.name,
        parent: departmentName(repos, args.parentId ?? null),
        sortOrder: args.sortOrder ?? 0,
      }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as { name: string; parentId?: string | null; sortOrder?: number }
      const row = repos.departments.create({
        name: args.name,
        parentId: args.parentId ?? null,
        sortOrder: args.sortOrder ?? 0,
      })
      return {
        name: row.name,
        parent: departmentName(repos, row.parentId),
        sortOrder: row.sortOrder,
      }
    },
  },
  'department.patch': {
    id: 'department.patch',
    group: 'members',
    description: '修改部门名称、上级或排序',
    usage: 'departmentId: 部门 id；name?/parentId?/sortOrder? 按需给出，parentId 用 null 移回根',
    schema: z
      .object({
        departmentId: z.string().min(1),
        name: z.string().trim().min(1).max(NAME_MAX).optional(),
        parentId: z.string().nullable().optional(),
        sortOrder: z.number().int().optional(),
      })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { departmentId: string }
      const row = repos.departments.get(args.departmentId)
      if (!row) throw new ConfigActionError('部门不存在')
      return {
        name: row.name,
        parent: departmentName(repos, row.parentId),
        sortOrder: row.sortOrder,
      }
    },
    after(repos, _workspaceId, raw) {
      const args = raw as {
        departmentId: string
        name?: string
        parentId?: string | null
        sortOrder?: number
      }
      const row = repos.departments.get(args.departmentId)
      if (!row) throw new ConfigActionError('部门不存在')
      if (args.parentId !== undefined) assertNoCycle(repos, row.id, args.parentId)
      return {
        name: args.name ?? row.name,
        parent:
          args.parentId === undefined ? departmentName(repos, row.parentId) : departmentName(repos, args.parentId),
        sortOrder: args.sortOrder ?? row.sortOrder,
      }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as {
        departmentId: string
        name?: string
        parentId?: string | null
        sortOrder?: number
      }
      const row = repos.departments.get(args.departmentId)
      if (!row) throw new ConfigActionError('部门不存在')
      if (args.parentId !== undefined) assertNoCycle(repos, row.id, args.parentId)
      const updated = repos.departments.patch(row.id, {
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.parentId !== undefined ? { parentId: args.parentId } : {}),
        ...(args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
      })
      if (!updated) throw new ConfigActionError('更新部门失败')
      return {
        name: updated.name,
        parent: departmentName(repos, updated.parentId),
        sortOrder: updated.sortOrder,
      }
    },
  },
  'role.patch': {
    id: 'role.patch',
    group: 'members',
    description: '修改自定义角色的名称或权限点（内置角色不可改）',
    usage: 'roleId: 角色 id；name?: 新名称；permissions?: 完整权限点数组（覆盖）',
    schema: z
      .object({
        roleId: z.string().min(1),
        name: z.string().trim().min(1).max(NAME_MAX).optional(),
        permissions: z.array(permissionKeySchema).optional(),
      })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { roleId: string }
      const row = requireCustomRole(repos, args.roleId)
      return { name: row.name, permissions: parseRolePermissions(row.permissionsJson) }
    },
    after(repos, _workspaceId, raw) {
      const args = raw as { roleId: string; name?: string; permissions?: string[] }
      const row = requireCustomRole(repos, args.roleId)
      return {
        name: args.name ?? row.name,
        permissions: args.permissions ?? parseRolePermissions(row.permissionsJson),
      }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as { roleId: string; name?: string; permissions?: string[] }
      const row = requireCustomRole(repos, args.roleId)
      const updated = repos.roles.patch(row.id, {
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.permissions !== undefined
          ? { permissionsJson: JSON.stringify(args.permissions) }
          : {}),
      })
      if (!updated) throw new ConfigActionError('更新角色失败')
      return { name: updated.name, permissions: parseRolePermissions(updated.permissionsJson) }
    },
  },
  'account.patch': {
    id: 'account.patch',
    group: 'members',
    description: '修改账号资料、状态、所属部门或所挂角色（不含口令）',
    usage: 'userId: 账号 id；displayName?/status?/departmentId?/roleIds? 按需给出',
    schema: z
      .object({
        userId: z.string().min(1),
        displayName: z.string().trim().min(1).max(NAME_MAX).optional(),
        status: userStatusSchema.optional(),
        departmentId: z.string().nullable().optional(),
        roleIds: z.array(z.string()).optional(),
      })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { userId: string }
      return accountSnapshot(repos, args.userId)
    },
    after(repos, _workspaceId, raw) {
      const args = raw as {
        userId: string
        displayName?: string
        status?: string
        departmentId?: string | null
        roleIds?: string[]
      }
      const before = accountSnapshot(repos, args.userId)
      if (args.departmentId !== undefined) assertDepartmentExists(repos, args.departmentId)
      if (args.roleIds !== undefined) assertRolesExist(repos, args.roleIds)
      return {
        displayName: args.displayName ?? before.displayName,
        status: args.status ?? before.status,
        department:
          args.departmentId === undefined
            ? before.department
            : departmentName(repos, args.departmentId),
        roles: args.roleIds === undefined ? before.roles : roleNames(repos, args.roleIds),
      }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as {
        userId: string
        displayName?: string
        status?: 'active' | 'disabled'
        departmentId?: string | null
        roleIds?: string[]
      }
      const user = repos.users.get(args.userId)
      if (!user) throw new ConfigActionError('账号不存在')
      if (args.departmentId !== undefined) assertDepartmentExists(repos, args.departmentId)
      if (args.roleIds !== undefined) assertRolesExist(repos, args.roleIds)
      if (args.displayName !== undefined) {
        repos.userProfiles.upsert(user.id, { displayName: args.displayName })
      }
      if (args.status !== undefined || args.departmentId !== undefined) {
        repos.users.patch(user.id, {
          ...(args.status !== undefined ? { status: args.status } : {}),
          ...(args.departmentId !== undefined ? { departmentId: args.departmentId } : {}),
        })
      }
      if (args.roleIds !== undefined) {
        const next = new Set(args.roleIds)
        for (const role of repos.roles.listByUser(user.id)) {
          if (!next.has(role.id)) repos.roles.revoke(user.id, role.id)
        }
        for (const roleId of next) repos.roles.assign(user.id, roleId)
      }
      return accountSnapshot(repos, user.id)
    },
  },
  'persona.create': {
    id: 'persona.create',
    group: 'personas',
    description: '新建一个分身（默认挂载全部内置技能，可同时绑定外部工具与追加技能）',
    usage:
      'name: 分身名；modelConfigId: 模型配置 id；personality?: 性格设定；defaultSeatRole?: 默认议事席位；' +
      'tools?: [{server, tools?}]（server 为服务器名或 id，tools 省略或 "*" 表示整台服务器的全部工具，先用 tool.search 查）；' +
      'skills?: 额外挂载的技能名数组（在内置默认技能之外追加）',
    schema: z
      .object({
        name: z.string().trim().min(1).max(NAME_MAX),
        modelConfigId: z.string().min(1),
        personality: z.string().max(PERSONALITY_MAX).optional(),
        defaultSeatRole: seatRoleSchema.nullable().optional(),
        tools: z
          .array(
            z
              .object({
                server: z.string().trim().min(1).max(MCP_NAME_MAX),
                tools: z
                  .union([
                    z.literal('*'),
                    z.array(z.string().trim().min(1).max(200)).max(MCP_BINDINGS_MAX),
                  ])
                  .optional(),
              })
              .strict(),
          )
          .max(MCP_SERVERS_MAX)
          .optional(),
        skills: z
          .array(z.string().trim().min(1).max(SKILL_NAME_MAX))
          .max(PERSONA_SKILL_MAX)
          .optional(),
      })
      .strict(),
    before() {
      return { name: null, model: null, seat: null, tools: null, skills: null }
    },
    after(repos, workspaceId, raw) {
      const args = raw as PersonaCreateArgs
      assertModelUsable(repos, workspaceId, args.modelConfigId)
      assertSeatRoleFree(repos, workspaceId, args.defaultSeatRole)
      if (repos.personas.list(workspaceId).length >= PERSONAS_MAX) {
        throw new ConfigActionError(`分身数量已达上限（${PERSONAS_MAX}）`)
      }
      // 提议阶段就把工具名与技能名校验掉，审批卡里看到的必须是能落库的参数
      resolveToolGroups(repos, workspaceId, args.tools)
      resolveSkillIds(repos, workspaceId, args.skills)
      return {
        name: args.name,
        model: modelName(repos, args.modelConfigId),
        seat: args.defaultSeatRole ?? null,
        tools: toolGroupsLabel(repos, workspaceId, args.tools),
        skills: args.skills?.length ? args.skills.join(', ') : '内置默认技能',
      }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as PersonaCreateArgs
      assertModelUsable(repos, workspaceId, args.modelConfigId)
      assertSeatRoleFree(repos, workspaceId, args.defaultSeatRole)
      if (repos.personas.list(workspaceId).length >= PERSONAS_MAX) {
        throw new ConfigActionError(`分身数量已达上限（${PERSONAS_MAX}）`)
      }
      // 建分身之前的校验全部做完：工具与技能解析失败时不能留下一个半成品分身
      const bindings = resolveToolGroups(repos, workspaceId, args.tools)
      const extraSkillIds = resolveSkillIds(repos, workspaceId, args.skills)
      const initialSkillIds = [...new Set([...defaultSkillIds(repos), ...extraSkillIds])]
      if (initialSkillIds.length > PERSONA_SKILL_MAX) {
        throw new ConfigActionError(`单个分身技能数已达上限（${PERSONA_SKILL_MAX}）`)
      }
      try {
        const row = repos.personas.create({
          workspaceId,
          modelConfigId: args.modelConfigId,
          name: args.name,
          personality: args.personality ?? '',
          defaultSeatRole: args.defaultSeatRole ?? null,
        })
        repos.skills.setForPersona(row.id, initialSkillIds)
        if (bindings.length > 0) repos.mcpServers.setBindings(row.id, bindings)
        return {
          name: row.name,
          model: modelName(repos, row.modelConfigId),
          seat: row.defaultSeatRole,
          tools: mcpBindingLabel(repos, bindings),
          skills: skillNames(repos, repos.skills.listIdsForPersona(row.id)),
        }
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('分身名已存在')
        throw err
      }
    },
  },
  'persona.patch': {
    id: 'persona.patch',
    group: 'personas',
    description: '修改分身的名称、模型、性格或默认议事席位',
    usage: 'personaId: 分身 id；name?/modelConfigId?/personality?/defaultSeatRole? 按需给出，null 清空席位',
    schema: z
      .object({
        personaId: z.string().min(1),
        name: z.string().trim().min(1).max(NAME_MAX).optional(),
        modelConfigId: z.string().min(1).optional(),
        personality: z.string().max(PERSONALITY_MAX).optional(),
        defaultSeatRole: seatRoleSchema.nullable().optional(),
      })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { personaId: string }
      return personaSnapshot(repos, requirePersona(repos, args.personaId))
    },
    after(repos, workspaceId, raw) {
      const args = raw as {
        personaId: string
        name?: string
        modelConfigId?: string
        personality?: string
        defaultSeatRole?: PersonaRow['defaultSeatRole'] | null
      }
      const persona = requirePersona(repos, args.personaId)
      if (args.modelConfigId !== undefined) assertModelUsable(repos, workspaceId, args.modelConfigId)
      if (args.defaultSeatRole !== undefined) {
        assertSeatRoleFree(repos, workspaceId, args.defaultSeatRole, persona.id)
      }
      return {
        name: args.name ?? persona.name,
        model: modelName(repos, args.modelConfigId ?? persona.modelConfigId),
        seat: args.defaultSeatRole !== undefined ? args.defaultSeatRole : persona.defaultSeatRole,
        personality: args.personality !== undefined ? fmtBrief(args.personality, 120) : fmtBrief(persona.personality, 120),
      }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as {
        personaId: string
        name?: string
        modelConfigId?: string
        personality?: string
        defaultSeatRole?: PersonaRow['defaultSeatRole'] | null
      }
      const persona = requirePersona(repos, args.personaId)
      if (args.modelConfigId !== undefined) assertModelUsable(repos, workspaceId, args.modelConfigId)
      if (args.defaultSeatRole !== undefined) {
        assertSeatRoleFree(repos, workspaceId, args.defaultSeatRole, persona.id)
      }
      const patch: {
        name?: string
        modelConfigId?: string
        personality?: string
        defaultSeatRole?: PersonaRow['defaultSeatRole']
      } = {}
      if (args.name !== undefined) patch.name = args.name
      if (args.modelConfigId !== undefined) patch.modelConfigId = args.modelConfigId
      if (args.personality !== undefined) patch.personality = args.personality
      if (args.defaultSeatRole !== undefined) patch.defaultSeatRole = args.defaultSeatRole
      try {
        const updated = repos.personas.update(persona.id, patch)
        if (!updated) throw new ConfigActionError('更新分身失败')
        return personaSnapshot(repos, updated)
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('分身名已存在')
        throw err
      }
    },
  },
  'persona.delete': {
    id: 'persona.delete',
    group: 'personas',
    description: '归档一个分身（历史消息与在席记录保留，不做物理删除）',
    usage: 'personaId: 分身 id',
    schema: z.object({ personaId: z.string().min(1) }).strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { personaId: string }
      const persona = requirePersona(repos, args.personaId)
      return { name: persona.name, status: '在用' }
    },
    after() {
      return { status: '归档' }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as { personaId: string }
      const persona = requirePersona(repos, args.personaId)
      const row = repos.personas.archive(persona.id)
      if (!row) throw new ConfigActionError('归档分身失败')
      return { name: row.name, status: '归档' }
    },
  },
  'room.addPersona': {
    id: 'room.addPersona',
    group: 'rooms',
    description: '把已有分身拉进房间（缺省为当前房间）',
    usage: 'personaId: 分身 id；roomId?: 目标房间 id（缺省当前房间）',
    schema: z
      .object({ roomId: z.string().min(1).optional(), personaId: z.string().min(1) })
      .strict(),
    before(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; personaId: string }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      if (room.status !== 'open') throw new ConfigActionError('房间未开放，不能拉人')
      const persona = requirePersona(repos, args.personaId)
      if (repos.roomMembers.findActiveByPersona(room.id, persona.id)) {
        throw new ConfigActionError('该分身已在席')
      }
      const seated = repos.roomMembers.listByRoom(room.id).filter((m) => m.memberKind === 'persona')
      if (seated.length >= ROOM_SEAT_MAX) throw new ConfigActionError(`席位已满（${ROOM_SEAT_MAX}）`)
      return { roomTitle: room.title, member: null }
    },
    after(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; personaId: string }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      return { roomTitle: room.title, member: requirePersona(repos, args.personaId).name }
    },
    apply(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; personaId: string }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      if (room.status !== 'open') throw new ConfigActionError('房间未开放，不能拉人')
      const persona = requirePersona(repos, args.personaId)
      if (repos.roomMembers.findActiveByPersona(room.id, persona.id)) {
        throw new ConfigActionError('该分身已在席')
      }
      const seated = repos.roomMembers.listByRoom(room.id).filter((m) => m.memberKind === 'persona')
      if (seated.length >= ROOM_SEAT_MAX) throw new ConfigActionError(`席位已满（${ROOM_SEAT_MAX}）`)
      repos.roomMembers.create({
        roomId: room.id,
        memberKind: 'persona',
        personaId: persona.id,
        userId: null,
        displayName: persona.name,
        seatRole: null,
        isTempVisitor: false,
        online: false,
        costOwnerKind: 'config',
        costOwnerRef: persona.modelConfigId,
      })
      return { roomTitle: room.title, member: persona.name }
    },
  },
  'room.removePersona': {
    id: 'room.removePersona',
    group: 'rooms',
    description: '把某个分身移出房间（缺省为当前房间）',
    usage: 'personaId: 分身 id；roomId?: 目标房间 id（缺省当前房间）',
    schema: z
      .object({ roomId: z.string().min(1).optional(), personaId: z.string().min(1) })
      .strict(),
    before(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; personaId: string }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      const member = repos.roomMembers.findActiveByPersona(room.id, args.personaId)
      if (!member) throw new ConfigActionError('该分身不在席')
      return { roomTitle: room.title, member: member.displayName }
    },
    after(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; personaId: string }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      return { roomTitle: room.title, member: null }
    },
    apply(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; personaId: string }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      const member = repos.roomMembers.findActiveByPersona(room.id, args.personaId)
      if (!member) throw new ConfigActionError('该分身不在席')
      repos.roomMembers.leave(member.id)
      syncRoomSeats(repos, room.id)
      return { roomTitle: room.title, member: null }
    },
  },
  'room.patch': {
    id: 'room.patch',
    group: 'rooms',
    description: '修改房间标题、预算、轮次上限或设置项（缺省为当前房间；不含口令与关房）',
    usage:
      'roomId?: 目标房间 id（缺省当前房间）；title?/budgetTokens?/budgetCost?/maxRounds?/settings? 按需给出，null 表示不限',
    schema: z
      .object({
        roomId: z.string().min(1).optional(),
        title: z.string().trim().min(1).max(ROOM_TITLE_MAX).optional(),
        budgetTokens: z.number().int().positive().nullable().optional(),
        budgetCost: z.number().positive().nullable().optional(),
        maxRounds: z.number().int().positive().nullable().optional(),
        settings: roomSettingsSchema.optional(),
      })
      .strict(),
    before(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string }
      return roomSnapshot(repos, requireRoomForAction(repos, workspaceId, roomId, args.roomId))
    },
    after(repos, workspaceId, raw, roomId) {
      const args = raw as {
        roomId?: string
        title?: string
        budgetTokens?: number | null
        budgetCost?: number | null
        maxRounds?: number | null
        settings?: Record<string, unknown>
      }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      if (room.status === 'closed' || room.status === 'archived') {
        throw new ConfigActionError('已关闭的房间不可修改')
      }
      const before = roomSnapshot(repos, room)
      return {
        title: args.title ?? room.title,
        budgetTokens: args.budgetTokens !== undefined ? args.budgetTokens : room.budgetTokens,
        budgetCost: args.budgetCost !== undefined ? args.budgetCost : room.budgetCost,
        maxRounds: args.maxRounds !== undefined ? args.maxRounds : room.maxRounds,
        settings:
          args.settings !== undefined
            ? mergeRoomSettings(before.settings as Record<string, unknown>, args.settings)
            : before.settings,
      }
    },
    apply(repos, workspaceId, raw, roomId) {
      const args = raw as {
        roomId?: string
        title?: string
        budgetTokens?: number | null
        budgetCost?: number | null
        maxRounds?: number | null
        settings?: Record<string, unknown>
      }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      if (room.status === 'closed' || room.status === 'archived') {
        throw new ConfigActionError('已关闭的房间不可修改')
      }
      const patch: {
        title?: string
        budgetTokens?: number | null
        budgetCost?: number | null
        maxRounds?: number | null
        settingsJson?: string
      } = {}
      if (args.title !== undefined) patch.title = args.title
      if (args.budgetTokens !== undefined) patch.budgetTokens = args.budgetTokens
      if (args.budgetCost !== undefined) patch.budgetCost = args.budgetCost
      if (args.maxRounds !== undefined) patch.maxRounds = args.maxRounds
      if (args.settings !== undefined) {
        patch.settingsJson = JSON.stringify(
          mergeRoomSettings(safeSettings(room.settingsJson), args.settings),
        )
      }
      const updated = repos.rooms.patch(room.id, patch)
      if (!updated) throw new ConfigActionError('更新房间失败')
      return roomSnapshot(repos, updated)
    },
  },
  'room.shell': {
    id: 'room.shell',
    group: 'rooms',
    description: '开启或关闭本房间的命令执行能力（shell 与文件工具）；缺省为当前房间',
    usage: 'enabled: 是否开启；roomId?: 目标房间 id（缺省当前房间）',
    schema: z
      .object({ roomId: z.string().min(1).optional(), enabled: z.boolean() })
      .strict(),
    before(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      return { shell: shellLabel(room) }
    },
    after(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; enabled: boolean }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      if (room.status === 'closed' || room.status === 'archived') {
        throw new ConfigActionError('已关闭的房间不可修改')
      }
      return { shell: args.enabled ? '已开启' : '未开启' }
    },
    apply(repos, workspaceId, raw, roomId) {
      const args = raw as { roomId?: string; enabled: boolean }
      const room = requireRoomForAction(repos, workspaceId, roomId, args.roomId)
      if (room.status === 'closed' || room.status === 'archived') {
        throw new ConfigActionError('已关闭的房间不可修改')
      }
      const settings = safeSettings(room.settingsJson)
      const shell = settings.shell
      const nextShell =
        shell && typeof shell === 'object' && !Array.isArray(shell)
          ? { ...(shell as Record<string, unknown>), enabled: args.enabled }
          : { enabled: args.enabled }
      const updated = repos.rooms.patch(room.id, {
        settingsJson: JSON.stringify({ ...settings, shell: nextShell }),
      })
      if (!updated) throw new ConfigActionError('更新房间失败')
      return { shell: shellLabel(updated) }
    },
  },
  'skill.create': {
    id: 'skill.create',
    group: 'skills',
    description: '在技能库新建一个技能（正文即注入内容）',
    usage: 'name: 技能名；body: 技能正文；description?: 描述；enabled?/alwaysInject?/requires? 可选',
    schema: z
      .object({
        name: z.string().trim().min(1).max(SKILL_NAME_MAX),
        description: z.string().trim().max(SKILL_DESCRIPTION_MAX).optional(),
        body: z.string().trim().min(1).max(SKILL_BODY_MAX),
        enabled: z.boolean().optional(),
        alwaysInject: z.boolean().optional(),
        requires: z.array(skillRequireSchema).max(SKILL_REQUIRES_MAX).optional(),
      })
      .strict(),
    before() {
      return { name: null, description: null, body: null, enabled: null, alwaysInject: null }
    },
    after(_repos, _workspaceId, raw) {
      const args = raw as {
        name: string
        description?: string
        body: string
        enabled?: boolean
        alwaysInject?: boolean
      }
      return {
        name: args.name,
        description: args.description ?? '',
        body: fmtBrief(args.body),
        enabled: args.enabled ?? true,
        alwaysInject: args.alwaysInject ?? false,
      }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as {
        name: string
        description?: string
        body: string
        enabled?: boolean
        alwaysInject?: boolean
        requires?: string[]
      }
      try {
        const row = repos.skills.create({
          workspaceId,
          name: args.name,
          description: args.description ?? '',
          body: args.body,
          enabled: args.enabled,
          alwaysInject: args.alwaysInject,
          requires: args.requires,
        })
        return skillSnapshot(row)
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('技能名已存在')
        throw err
      }
    },
  },
  'skill.patch': {
    id: 'skill.patch',
    group: 'skills',
    description: '修改技能的名称、描述、正文或开关（内置技能不可改）',
    usage: 'skillId: 技能 id；name?/description?/body?/enabled?/alwaysInject?/requires? 按需给出',
    schema: z
      .object({
        skillId: z.string().min(1),
        name: z.string().trim().min(1).max(SKILL_NAME_MAX).optional(),
        description: z.string().trim().max(SKILL_DESCRIPTION_MAX).optional(),
        body: z.string().trim().min(1).max(SKILL_BODY_MAX).optional(),
        enabled: z.boolean().optional(),
        alwaysInject: z.boolean().optional(),
        requires: z.array(skillRequireSchema).max(SKILL_REQUIRES_MAX).optional(),
      })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { skillId: string }
      return skillSnapshot(requireEditableSkill(repos, args.skillId))
    },
    after(repos, _workspaceId, raw) {
      const args = raw as {
        skillId: string
        name?: string
        description?: string
        body?: string
        enabled?: boolean
        alwaysInject?: boolean
        requires?: string[]
      }
      const skill = requireEditableSkill(repos, args.skillId)
      return {
        name: args.name ?? skill.name,
        description: args.description ?? skill.description,
        body: fmtBrief(args.body ?? skill.body),
        enabled: args.enabled ?? skill.enabled,
        alwaysInject: args.alwaysInject ?? skill.alwaysInject,
      }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as {
        skillId: string
        name?: string
        description?: string
        body?: string
        enabled?: boolean
        alwaysInject?: boolean
        requires?: string[]
      }
      const skill = requireEditableSkill(repos, args.skillId)
      const patch: {
        name?: string
        description?: string
        body?: string
        enabled?: boolean
        alwaysInject?: boolean
        requiresJson?: string
      } = {}
      if (args.name !== undefined) patch.name = args.name
      if (args.description !== undefined) patch.description = args.description
      if (args.body !== undefined) patch.body = args.body
      if (args.enabled !== undefined) patch.enabled = args.enabled
      if (args.alwaysInject !== undefined) patch.alwaysInject = args.alwaysInject
      if (args.requires !== undefined) patch.requiresJson = JSON.stringify(args.requires)
      try {
        const updated = repos.skills.update(skill.id, patch)
        if (!updated) throw new ConfigActionError('更新技能失败')
        return skillSnapshot(updated)
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('技能名已存在')
        throw err
      }
    },
  },
  'skill.delete': {
    id: 'skill.delete',
    group: 'skills',
    description: '归档一个技能（分身绑定保留，恢复后无需重新勾选；内置技能不可删）',
    usage: 'skillId: 技能 id',
    schema: z.object({ skillId: z.string().min(1) }).strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { skillId: string }
      const skill = requireEditableSkill(repos, args.skillId)
      return { name: skill.name, status: '在用' }
    },
    after() {
      return { status: '归档' }
    },
    apply(repos, _workspaceId, raw) {
      const args = raw as { skillId: string }
      const skill = requireEditableSkill(repos, args.skillId)
      const row = repos.skills.archive(skill.id)
      if (!row) throw new ConfigActionError('归档技能失败')
      return { name: row.name, status: '归档' }
    },
  },
  'skill.bind': {
    id: 'skill.bind',
    group: 'skills',
    description: '设置某个分身的技能集合（全覆盖，空数组即解绑全部）',
    usage: 'personaId: 分身 id；skillIds: 完整技能 id 数组',
    schema: z
      .object({
        personaId: z.string().min(1),
        skillIds: z.array(z.string().min(1)).max(PERSONA_SKILL_MAX),
      })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { personaId: string }
      const persona = requirePersona(repos, args.personaId)
      return {
        persona: persona.name,
        skills: skillNames(repos, repos.skills.listIdsForPersona(persona.id)),
      }
    },
    after(repos, workspaceId, raw) {
      const args = raw as { personaId: string; skillIds: string[] }
      const persona = requirePersona(repos, args.personaId)
      assertSkillsAvailable(repos, workspaceId, args.skillIds)
      return { persona: persona.name, skills: skillNames(repos, args.skillIds) }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as { personaId: string; skillIds: string[] }
      const persona = requirePersona(repos, args.personaId)
      assertSkillsAvailable(repos, workspaceId, args.skillIds)
      repos.skills.setForPersona(persona.id, args.skillIds)
      return { persona: persona.name, skills: skillNames(repos, args.skillIds) }
    },
  },
  'mcpServer.create': {
    id: 'mcpServer.create',
    group: 'mcp',
    description: '新建一个外部工具（MCP）服务器；不含 env/headers，凭据由管理员在外部工具页补齐',
    usage:
      'name: 名称；transport: stdio/http/sse；stdio 需 command（args?/cwd?）；http/sse 需 url；enabled?/connectTimeoutMs?/callTimeoutMs? 可选',
    schema: z
      .object({
        name: z.string().trim().min(1).max(MCP_NAME_MAX),
        transport: z.enum(['stdio', 'http', 'sse']),
        command: z.string().trim().max(500).nullable().optional(),
        args: z.array(z.string().max(MCP_ARG_VALUE_MAX)).max(MCP_ARGS_MAX).optional(),
        cwd: z.string().trim().max(500).nullable().optional(),
        url: z.string().trim().max(500).nullable().optional(),
        enabled: z.boolean().optional(),
        connectTimeoutMs: z.number().int().min(MCP_TIMEOUT_MIN_MS).max(MCP_TIMEOUT_MAX_MS).optional(),
        callTimeoutMs: z.number().int().min(MCP_TIMEOUT_MIN_MS).max(MCP_TIMEOUT_MAX_MS).optional(),
      })
      .strict(),
    before() {
      return { name: null, transport: null, address: null, enabled: null, note: null }
    },
    after(_repos, _workspaceId, raw) {
      const args = raw as { name: string; transport: string; command?: string | null; url?: string | null; enabled?: boolean }
      assertMcpTransport(args as Record<string, unknown>)
      if (_repos.mcpServers.countActive(_workspaceId) >= MCP_SERVERS_MAX) {
        throw new ConfigActionError(`外部工具服务器数量已达上限（${MCP_SERVERS_MAX}）`)
      }
      return {
        name: args.name,
        transport: args.transport,
        address: args.transport === 'stdio' ? (args.command ?? null) : (args.url ?? null),
        enabled: args.enabled ?? true,
        note: '需在外部工具页补齐 env/headers',
      }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as {
        name: string
        transport: 'stdio' | 'http' | 'sse'
        command?: string | null
        args?: string[]
        cwd?: string | null
        url?: string | null
        enabled?: boolean
        connectTimeoutMs?: number
        callTimeoutMs?: number
      }
      assertMcpTransport(args as Record<string, unknown>)
      if (repos.mcpServers.countActive(workspaceId) >= MCP_SERVERS_MAX) {
        throw new ConfigActionError(`外部工具服务器数量已达上限（${MCP_SERVERS_MAX}）`)
      }
      try {
        const row = repos.mcpServers.create({
          workspaceId,
          name: args.name,
          nameKey: args.name.trim(),
          transport: args.transport,
          command: args.command ?? null,
          argsJson: JSON.stringify(args.args ?? []),
          cwd: args.cwd ?? null,
          url: args.url ?? null,
          enabled: args.enabled ?? true,
          connectTimeoutMs: args.connectTimeoutMs,
          callTimeoutMs: args.callTimeoutMs,
        })
        return { ...mcpSnapshot(row), note: '需在外部工具页补齐 env/headers' }
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('外部工具服务器名已存在')
        throw err
      }
    },
  },
  'mcpServer.patch': {
    id: 'mcpServer.patch',
    group: 'mcp',
    description: '修改外部工具服务器的名称、传输、命令/地址或开关（不含 env/headers）',
    usage:
      'mcpServerId: 服务器 id；name?/transport?/command?/args?/cwd?/url?/enabled?/connectTimeoutMs?/callTimeoutMs? 按需给出',
    schema: z
      .object({
        mcpServerId: z.string().min(1),
        name: z.string().trim().min(1).max(MCP_NAME_MAX).optional(),
        transport: z.enum(['stdio', 'http', 'sse']).optional(),
        command: z.string().trim().max(500).nullable().optional(),
        args: z.array(z.string().max(MCP_ARG_VALUE_MAX)).max(MCP_ARGS_MAX).optional(),
        cwd: z.string().trim().max(500).nullable().optional(),
        url: z.string().trim().max(500).nullable().optional(),
        enabled: z.boolean().optional(),
        connectTimeoutMs: z.number().int().min(MCP_TIMEOUT_MIN_MS).max(MCP_TIMEOUT_MAX_MS).optional(),
        callTimeoutMs: z.number().int().min(MCP_TIMEOUT_MIN_MS).max(MCP_TIMEOUT_MAX_MS).optional(),
      })
      .strict(),
    before(repos, workspaceId, raw) {
      const args = raw as { mcpServerId: string }
      return mcpSnapshot(requireMcpServer(repos, workspaceId, args.mcpServerId))
    },
    after(repos, workspaceId, raw) {
      const args = raw as {
        mcpServerId: string
        name?: string
        transport?: 'stdio' | 'http' | 'sse'
        command?: string | null
        url?: string | null
        enabled?: boolean
      }
      const server = requireMcpServer(repos, workspaceId, args.mcpServerId)
      assertMcpTransport({
        name: args.name ?? server.name,
        transport: args.transport ?? server.transport,
        command: args.command !== undefined ? args.command : server.command,
        url: args.url !== undefined ? args.url : server.url,
      })
      return {
        name: args.name ?? server.name,
        transport: args.transport ?? server.transport,
        address:
          (args.transport ?? server.transport) === 'stdio'
            ? (args.command !== undefined ? args.command : server.command)
            : (args.url !== undefined ? args.url : server.url),
        enabled: args.enabled ?? server.enabled,
      }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as {
        mcpServerId: string
        name?: string
        transport?: 'stdio' | 'http' | 'sse'
        command?: string | null
        args?: string[]
        cwd?: string | null
        url?: string | null
        enabled?: boolean
        connectTimeoutMs?: number
        callTimeoutMs?: number
      }
      const server = requireMcpServer(repos, workspaceId, args.mcpServerId)
      assertMcpTransport({
        name: args.name ?? server.name,
        transport: args.transport ?? server.transport,
        command: args.command !== undefined ? args.command : server.command,
        url: args.url !== undefined ? args.url : server.url,
      })
      const patch: {
        name?: string
        nameKey?: string
        transport?: 'stdio' | 'http' | 'sse'
        command?: string | null
        argsJson?: string
        cwd?: string | null
        url?: string | null
        enabled?: boolean
        connectTimeoutMs?: number
        callTimeoutMs?: number
      } = {}
      if (args.name !== undefined) {
        patch.name = args.name
        patch.nameKey = args.name.trim()
      }
      if (args.transport !== undefined) patch.transport = args.transport
      if (args.command !== undefined) patch.command = args.command
      if (args.args !== undefined) patch.argsJson = JSON.stringify(args.args)
      if (args.cwd !== undefined) patch.cwd = args.cwd
      if (args.url !== undefined) patch.url = args.url
      if (args.enabled !== undefined) patch.enabled = args.enabled
      if (args.connectTimeoutMs !== undefined) patch.connectTimeoutMs = args.connectTimeoutMs
      if (args.callTimeoutMs !== undefined) patch.callTimeoutMs = args.callTimeoutMs
      try {
        const updated = repos.mcpServers.update(server.id, patch)
        if (!updated) throw new ConfigActionError('更新外部工具服务器失败')
        return mcpSnapshot(updated)
      } catch (err) {
        if (err instanceof UniqueViolationError) throw new ConfigActionError('外部工具服务器名已存在')
        throw err
      }
    },
  },
  'mcpServer.delete': {
    id: 'mcpServer.delete',
    group: 'mcp',
    description: '归档一个外部工具服务器，并清除其全部分身绑定（同名重建不继承）',
    usage: 'mcpServerId: 服务器 id',
    schema: z.object({ mcpServerId: z.string().min(1) }).strict(),
    before(repos, workspaceId, raw) {
      const args = raw as { mcpServerId: string }
      const server = requireMcpServer(repos, workspaceId, args.mcpServerId)
      return { name: server.name, status: '在用' }
    },
    after() {
      return { status: '归档' }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as { mcpServerId: string }
      const server = requireMcpServer(repos, workspaceId, args.mcpServerId)
      const row = repos.mcpServers.archive(server.id)
      if (!row) throw new ConfigActionError('归档外部工具服务器失败')
      return { name: row.name, status: '归档' }
    },
  },
  'mcpServer.bind': {
    id: 'mcpServer.bind',
    group: 'mcp',
    description: '设置某个分身可调用的外部工具集合（全覆盖，空数组即解绑全部）',
    usage: 'personaId: 分身 id；bindings: [{serverId, toolName}] 完整数组',
    schema: z
      .object({
        personaId: z.string().min(1),
        bindings: z.array(personaMcpBindingSchema).max(MCP_BINDINGS_MAX),
      })
      .strict(),
    before(repos, _workspaceId, raw) {
      const args = raw as { personaId: string }
      const persona = requirePersona(repos, args.personaId)
      return {
        persona: persona.name,
        tools: mcpBindingLabel(repos, repos.mcpServers.listBindings(persona.id)),
      }
    },
    after(repos, workspaceId, raw) {
      const args = raw as { personaId: string; bindings: Array<{ serverId: string; toolName: string }> }
      const persona = requirePersona(repos, args.personaId)
      assertMcpBindingsAvailable(repos, workspaceId, args.bindings)
      return { persona: persona.name, tools: mcpBindingLabel(repos, args.bindings) }
    },
    apply(repos, workspaceId, raw) {
      const args = raw as { personaId: string; bindings: Array<{ serverId: string; toolName: string }> }
      const persona = requirePersona(repos, args.personaId)
      assertMcpBindingsAvailable(repos, workspaceId, args.bindings)
      repos.mcpServers.setBindings(persona.id, args.bindings)
      return { persona: persona.name, tools: mcpBindingLabel(repos, args.bindings) }
    },
  },
}

function requireCustomRole(repos: Repositories, id: string) {
  const row = repos.roles.get(id)
  if (!row) throw new ConfigActionError('角色不存在')
  if (row.isBuiltin) throw new ConfigActionError('内置角色不可修改')
  return row
}

function assertDepartmentExists(repos: Repositories, id: string | null): void {
  if (id !== null && !repos.departments.get(id)) throw new ConfigActionError('部门不存在')
}

function assertRolesExist(repos: Repositories, ids: string[]): void {
  for (const id of ids) {
    if (!repos.roles.get(id)) throw new ConfigActionError(`角色不存在：${id}`)
  }
}

/** 部门移动成环校验：目标上级不能是自己或自己的子孙 */
function assertNoCycle(repos: Repositories, departmentId: string, parentId: string | null): void {
  if (parentId === null) return
  if (parentId === departmentId) throw new ConfigActionError('上级部门不能是自己')
  let cursor: string | null = parentId
  const seen = new Set<string>()
  while (cursor) {
    if (cursor === departmentId) throw new ConfigActionError('上级部门不能是自己的子部门')
    if (seen.has(cursor)) break
    seen.add(cursor)
    cursor = repos.departments.get(cursor)?.parentId ?? null
  }
}

function accountSnapshot(repos: Repositories, userId: string): Record<string, unknown> {
  const user = repos.users.get(userId)
  if (!user) throw new ConfigActionError('账号不存在')
  return {
    displayName: repos.userProfiles.get(user.id)?.displayName ?? null,
    status: user.status,
    department: departmentName(repos, user.departmentId),
    roles: roleNames(
      repos,
      repos.roles.listByUser(user.id).map((r) => r.id),
    ),
  }
}

/** 只有未归档分身参与配置动作 */
function requirePersona(repos: Repositories, id: string): PersonaRow {
  const persona = repos.personas.get(id)
  if (!persona || persona.archivedAt) throw new ConfigActionError('分身不存在或已归档')
  return persona
}

/** 只能用同工作区已启用的对话模型：生图/语音配置不能绑到分身 */
function assertModelUsable(repos: Repositories, workspaceId: string, id: string) {
  const config = repos.modelConfigs.getSafe(id)
  if (!config || config.workspaceId !== workspaceId) throw new ConfigActionError('模型配置不存在')
  if (config.kind !== 'llm') throw new ConfigActionError('分身只能绑定对话模型')
  if (!config.enabled) throw new ConfigActionError('该模型已停用')
  return config
}

/** 默认议事席位全局唯一；修改自己时排除自身 */
function assertSeatRoleFree(
  repos: Repositories,
  workspaceId: string,
  role: PersonaRow['defaultSeatRole'] | null | undefined,
  selfId?: string,
): void {
  if (!role) return
  const holder = repos.personas.findByDefaultSeatRole(workspaceId, role)
  if (holder && holder.id !== selfId) throw new ConfigActionError('该默认席位已被其他分身占用')
}

/** 房间动作缺省作用于当前发言房间 */
function requireRoomForAction(
  repos: Repositories,
  workspaceId: string,
  roomId: string | null,
  argRoomId?: string | null,
): RoomRow {
  const id = argRoomId ?? roomId
  if (!id) throw new ConfigActionError('缺少房间上下文')
  const room = repos.rooms.get(id)
  if (!room || room.workspaceId !== workspaceId) throw new ConfigActionError('房间不存在')
  return room
}

function requireEditableSkill(repos: Repositories, id: string): SkillRow {
  const skill = repos.skills.get(id)
  if (!skill || skill.archivedAt) throw new ConfigActionError('技能不存在或已归档')
  if (skill.builtin) throw new ConfigActionError('内置技能不可修改或删除')
  return skill
}

function requireMcpServer(repos: Repositories, workspaceId: string, id: string) {
  const server = repos.mcpServers.get(id)
  if (!server || server.archivedAt) throw new ConfigActionError('外部工具服务器不存在或已归档')
  if (server.workspaceId !== workspaceId) {
    throw new ConfigActionError('外部工具服务器不属于当前工作区')
  }
  return server
}

/** 长文本在审批卡里只展示摘要，避免撑爆弹窗 */
function fmtBrief(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…（共 ${text.length} 字）`
}

function safeSettings(json: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * 房间设置合并：shell 是嵌套对象，必须按字段合并而不是整体替换，
 * 否则「只开 shell」会把已绑定的项目目录、写入策略与超时一起清空。
 */
function mergeRoomSettings(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...before, ...patch }
  if (isPlainObject(before.shell) && isPlainObject(patch.shell)) {
    merged.shell = { ...(before.shell as Record<string, unknown>), ...patch.shell }
  }
  return merged
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 审批卡上的 shell 开关展示值 */
function shellLabel(room: RoomRow): string {
  const shell = safeSettings(room.settingsJson).shell
  return isPlainObject(shell) && shell.enabled === true ? '已开启' : '未开启'
}

function personaSnapshot(repos: Repositories, persona: PersonaRow): Record<string, unknown> {
  return {
    name: persona.name,
    model: modelName(repos, persona.modelConfigId),
    seat: persona.defaultSeatRole,
    personality: fmtBrief(persona.personality, 120),
  }
}

function roomSnapshot(repos: Repositories, room: RoomRow): Record<string, unknown> {
  return {
    title: room.title,
    budgetTokens: room.budgetTokens,
    budgetCost: room.budgetCost,
    maxRounds: room.maxRounds,
    settings: safeSettings(room.settingsJson),
  }
}

function skillSnapshot(skill: SkillRow): Record<string, unknown> {
  return {
    name: skill.name,
    description: skill.description,
    body: fmtBrief(skill.body),
    enabled: skill.enabled,
    alwaysInject: skill.alwaysInject,
    requires: safeRequires(skill.requiresJson),
  }
}

/** 外部工具只暴露非密文字段；env / headers 由管理员在外部工具页维护 */
function mcpSnapshot(server: {
  name: string
  transport: string
  command: string | null
  url: string | null
  enabled: boolean
}): Record<string, unknown> {
  return {
    name: server.name,
    transport: server.transport,
    address: server.transport === 'stdio' ? server.command : server.url,
    enabled: server.enabled,
  }
}

/** 复用建房协议校验传输必填项（stdio 要 command，http/sse 要 url） */
function assertMcpTransport(args: Record<string, unknown>): void {
  const parsed = mcpServerCreateSchema.safeParse(args)
  if (!parsed.success) {
    throw new ConfigActionError(parsed.error.issues[0]?.message ?? '外部工具配置不符合约束')
  }
}

function skillNames(repos: Repositories, ids: string[]): string | null {
  if (ids.length === 0) return null
  return ids.map((id) => repos.skills.get(id)?.name ?? id).join(', ')
}

/** persona.create 的入参：除基础字段外可一并挂工具与追加技能 */
type PersonaCreateArgs = {
  name: string
  modelConfigId: string
  personality?: string
  defaultSeatRole?: PersonaRow['defaultSeatRole'] | null
  tools?: Array<{ server: string; tools?: '*' | string[] }>
  skills?: string[]
}

/** 按 id 或名字（忽略大小写）找启用中的外部工具服务器 */
function findMcpServerEntry(repos: Repositories, workspaceId: string, key: string) {
  const wanted = key.trim().toLowerCase()
  return (
    repos.mcpServers
      .listActiveWithTools(workspaceId)
      .find(({ server }) => server.id === key || server.name.trim().toLowerCase() === wanted) ??
    null
  )
}

/** 把「服务器名 + 工具名或 *」展开成具体绑定；解析失败在建分身之前就报错 */
function resolveToolGroups(
  repos: Repositories,
  workspaceId: string,
  groups: Array<{ server: string; tools?: '*' | string[] }> | undefined,
): Array<{ serverId: string; toolName: string }> {
  if (!groups?.length) return []
  const bindings: Array<{ serverId: string; toolName: string }> = []
  const seen = new Set<string>()
  for (const group of groups) {
    const entry = findMcpServerEntry(repos, workspaceId, group.server)
    if (!entry) {
      throw new ConfigActionError(`外部工具服务器不存在或未启用：${group.server}`)
    }
    const available = entry.tools.map((tool) => tool.name)
    const wanted = group.tools && group.tools !== '*' ? group.tools : available
    for (const name of wanted) {
      if (!available.includes(name)) {
        throw new ConfigActionError(`服务器「${entry.server.name}」没有工具：${name}`)
      }
      const key = `${entry.server.id}\u0000${name}`
      if (seen.has(key)) continue
      seen.add(key)
      bindings.push({ serverId: entry.server.id, toolName: name })
    }
  }
  if (bindings.length === 0) throw new ConfigActionError('选中的服务器没有发现任何工具')
  if (bindings.length > MCP_BINDINGS_MAX) {
    throw new ConfigActionError(`单个分身最多绑定 ${MCP_BINDINGS_MAX} 个工具`)
  }
  return bindings
}

/** 审批卡里的工具摘要：服务器名 + 全部/指定工具名 */
function toolGroupsLabel(
  repos: Repositories,
  workspaceId: string,
  groups: Array<{ server: string; tools?: '*' | string[] }> | undefined,
): string | null {
  if (!groups?.length) return null
  return groups
    .map((group) => {
      const entry = findMcpServerEntry(repos, workspaceId, group.server)
      if (!entry) return `${group.server}（未找到）`
      return group.tools && group.tools !== '*'
        ? `${entry.server.name}：${group.tools.join('、')}`
        : `${entry.server.name}：全部 ${entry.tools.length} 个`
    })
    .join('；')
}

/** 技能名 → id：接受工作区内的技能名，忽略大小写 */
function resolveSkillIds(
  repos: Repositories,
  workspaceId: string,
  names: string[] | undefined,
): string[] {
  if (!names?.length) return []
  const available = repos.skills.list(workspaceId)
  const ids: string[] = []
  for (const name of names) {
    const wanted = name.trim().toLowerCase()
    const hit = available.find((skill) => skill.name.trim().toLowerCase() === wanted)
    if (!hit) throw new ConfigActionError(`技能不存在或已归档：${name}`)
    if (!ids.includes(hit.id)) ids.push(hit.id)
  }
  return ids
}

function mcpBindingLabel(repos: Repositories, bindings: Array<{ serverId: string; toolName: string }>): string | null {
  if (bindings.length === 0) return null
  return bindings
    .map((binding) => `${repos.mcpServers.getSafe(binding.serverId)?.name ?? binding.serverId}/${binding.toolName}`)
    .join(', ')
}

/** 技能依赖声明：JSON 解析失败按空数组处理 */
function safeRequires(json: string): string[] {
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}

function assertSkillsAvailable(repos: Repositories, workspaceId: string, ids: string[]): void {
  const available = new Set(repos.skills.list(workspaceId).map((row) => row.id))
  for (const id of ids) {
    if (!available.has(id)) throw new ConfigActionError(`技能不存在或已归档：${id}`)
  }
}

function assertMcpBindingsAvailable(
  repos: Repositories,
  workspaceId: string,
  bindings: Array<{ serverId: string; toolName: string }>,
): void {
  const available = new Map(
    repos.mcpServers
      .listActiveWithTools(workspaceId)
      .map(({ server, tools }) => [server.id, new Set(tools.map((tool) => tool.name))]),
  )
  for (const binding of bindings) {
    if (!available.get(binding.serverId)?.has(binding.toolName)) {
      throw new ConfigActionError(`外部工具不可用：${binding.serverId}/${binding.toolName}`)
    }
  }
}

/** 席位变动后同步房间职能开关与主持人指针 */
function syncRoomSeats(repos: Repositories, roomId: string): void {
  const members = repos.roomMembers.listByRoom(roomId)
  repos.rooms.patch(roomId, {
    enabledFacilitator: members.some((m) => m.seatRole === 'facilitator'),
    enabledClerk: members.some((m) => m.seatRole === 'clerk'),
    enabledDraftsperson: members.some((m) => m.seatRole === 'draftsperson'),
    facilitatorPersonaId: members.find((m) => m.seatRole === 'facilitator')?.personaId ?? null,
  })
}

export function listConfigActions(): Array<{ id: string; group: string; description: string; usage: string }> {
  return Object.values(ACTIONS).map((def) => ({
    id: def.id,
    group: def.group,
    description: def.description,
    usage: def.usage,
  }))
}

/**
 * 任何回合（含非管理员发言）都可以提议的动作：
 * 替用户配置模型、新建分身、拉分身入席；写入仍由持配置权限的真人确认。
 */
export const OPEN_FOR_ALL_TURNS: ReadonlySet<string> = new Set([
  'model.create',
  'model.patch',
  'model.delete',
  'persona.create',
  'room.addPersona',
])

function parseArgs(action: string, args: unknown): unknown {
  const def = ACTIONS[action]
  if (!def) throw new ConfigActionError(`未知的配置动作：${action}`)
  const parsed = def.schema.safeParse(args)
  if (!parsed.success) {
    throw new ConfigActionError(`参数不符合约束：${parsed.error.issues[0]?.message ?? '格式错误'}`)
  }
  return parsed.data
}

function buildChanges(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): ConfigChange[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
  return keys.map((field) => ({
    field,
    before: fmt(before[field]),
    after: fmt(after[field]),
  }))
}

/** 只保留真正变化的字段；没有变化时返回空数组 */
function changedOnly(changes: ConfigChange[]): ConfigChange[] {
  return changes.filter((c) => c.before !== c.after)
}

/** 建档前的预演：读取当前值并计算目标值，用于审批卡 */
export function previewConfigProposal(
  repos: Repositories,
  workspaceId: string,
  action: string,
  rawArgs: unknown,
  roomId: string | null = null,
): { args: unknown; before: Record<string, unknown>; after: Record<string, unknown>; changes: ConfigChange[] } {
  const def = ACTIONS[action]
  if (!def) throw new ConfigActionError(`未知的配置动作：${action}`)
  const args = parseArgs(action, rawArgs)
  const before = def.before(repos, workspaceId, args, roomId)
  const after = def.after(repos, workspaceId, args, roomId)
  const changes = changedOnly(buildChanges(before, after))
  if (changes.length === 0) throw new ConfigActionError('目标值与当前值一致，无需变更')
  return { args, before, after, changes }
}

/** 管理员确认后真正执行；返回执行后的字段快照 */
export function applyConfigProposal(
  repos: Repositories,
  workspaceId: string,
  action: string,
  rawArgs: unknown,
  roomId: string | null = null,
  cipher?: SecretCipher,
): Record<string, unknown> {
  const def = ACTIONS[action]
  if (!def) throw new ConfigActionError(`未知的配置动作：${action}`)
  return def.apply(repos, workspaceId, parseArgs(action, rawArgs), roomId, cipher)
}

/** 审批卡 DTO：changelog 文本已随行落库 */
export function toConfigProposalDto(row: {
  id: string
  roomId: string
  messageId: string
  personaId: string
  action: string
  changesJson: string
  createdAt: Date
}): ConfigProposalDto {
  let changes: ConfigChange[] = []
  try {
    const parsed = JSON.parse(row.changesJson)
    if (Array.isArray(parsed)) changes = parsed as ConfigChange[]
  } catch {
    changes = []
  }
  return {
    id: row.id,
    roomId: row.roomId,
    messageId: row.messageId,
    personaId: row.personaId,
    action: row.action,
    changes,
    createdAt: row.createdAt.getTime(),
  }
}

/** config.get 的读取区段：models / embedding / system / members / personas / rooms / skills / mcp / actions */
export function buildConfigSnapshot(
  repos: Repositories,
  workspaceId: string,
  section: ConfigSection,
  room: RoomRow,
  detailId?: string,
  opts: { limited?: boolean } = {},
): string {
  const parts: string[] = []
  if (section === 'models' || section === 'actions') {
    parts.push('## 模型配置（id｜名称｜能力｜输入模态｜启用｜默认）')
    const models = repos.modelConfigs.listByWorkspace(workspaceId)
    if (models.length === 0) parts.push('（无）')
    for (const m of models) {
      parts.push(
        `- ${m.id}｜${m.name}｜${m.kind}｜${parseModalities(m.inputModalities, m.kind).join('/') || '-'}｜` +
          `${m.enabled ? '启用' : '停用'}｜${m.isDefault ? '默认' : '-'}`,
      )
    }
    parts.push(
      '（价格与密钥不开放读取；新增/改模型用 model.create / model.patch，' +
        '密钥在审批卡里只显示 ***，管理员确认后才加密落库）',
    )
  }
  if (section === 'embedding' || section === 'actions') {
    parts.push('## 向量化配置（id｜名称｜启用）')
    const configs = repos.embeddingConfigs.listByWorkspace(workspaceId)
    if (configs.length === 0) parts.push('（无）')
    for (const e of configs) {
      parts.push(`- ${e.id}｜${e.name}｜${e.enabled ? '启用中' : '未启用'}`)
    }
  }
  if (section === 'system' || section === 'actions') {
    parts.push('## 系统配置（键 = 值）')
    for (const [key, value] of Object.entries(repos.systemSettings.snapshot())) {
      parts.push(`- ${key} = ${JSON.stringify(value)}`)
    }
  }
  if (section === 'members' || section === 'actions') {
    parts.push('## 部门（id｜名称｜上级）')
    for (const d of repos.departments.list()) {
      parts.push(`- ${d.id}｜${d.name}｜${departmentName(repos, d.parentId) ?? '根'}`)
    }
    parts.push('## 角色（id｜名称｜内置｜权限点）')
    for (const r of repos.roles.list()) {
      parts.push(
        `- ${r.id}｜${r.name}｜${r.isBuiltin ? '内置' : '自定义'}｜${parseRolePermissions(r.permissionsJson).join(', ') || '无'}`,
      )
    }
    parts.push('## 账号（id｜用户名｜显示名｜状态｜部门｜角色）')
    for (const u of repos.users.list()) {
      parts.push(
        `- ${u.id}｜${u.username}｜${repos.userProfiles.get(u.id)?.displayName ?? '-'}｜${u.status}｜` +
          `${departmentName(repos, u.departmentId) ?? '未分配'}｜` +
          `${roleNames(repos, repos.roles.listByUser(u.id).map((r) => r.id)) ?? '无'}`,
      )
    }
  }
  if (section === 'personas' || section === 'actions') {
    parts.push('## 分身（id｜名称｜模型｜输入模态｜默认席位｜已绑技能数）')
    const personas = repos.personas.list(workspaceId)
    if (personas.length === 0) parts.push('（无）')
    for (const p of personas) {
      const config = p.modelConfigId ? repos.modelConfigs.get(p.modelConfigId) : null
      parts.push(
        `- ${p.id}｜${p.name}｜${modelName(repos, p.modelConfigId)}｜` +
          `${config ? parseModalities(config.inputModalities, config.kind).join('/') || '-' : '-'}｜` +
          `${p.defaultSeatRole ?? '-'}｜${repos.skills.listIdsForPersona(p.id).length}`,
      )
    }
  }
  if (section === 'rooms' || section === 'actions') {
    parts.push('## 房间（id｜标题｜模式｜状态｜在席分身数）')
    const rooms = repos.rooms
      .listByWorkspace(workspaceId)
      .filter((row) => row.status !== 'archived')
    if (rooms.length === 0) parts.push('（无）')
    for (const r of rooms) {
      const seats = repos.roomMembers
        .listByRoom(r.id)
        .filter((m) => m.memberKind === 'persona').length
      parts.push(`- ${r.id}｜${r.title}｜${r.mode}｜${r.status}｜${seats}`)
    }
  }
  if (section === 'skills' || section === 'actions') {
    parts.push('## 技能（id｜名称｜启用｜常驻注入｜内置｜已绑分身数）')
    const boundCount = new Map<string, number>()
    for (const p of repos.personas.list(workspaceId)) {
      for (const skillId of repos.skills.listIdsForPersona(p.id)) {
        boundCount.set(skillId, (boundCount.get(skillId) ?? 0) + 1)
      }
    }
    const skills = repos.skills.list(workspaceId)
    if (skills.length === 0) parts.push('（无）')
    for (const s of skills) {
      parts.push(
        `- ${s.id}｜${s.name}｜${s.enabled ? '启用' : '停用'}｜${s.alwaysInject ? '是' : '否'}｜` +
          `${s.builtin ? '内置' : '自定义'}｜${boundCount.get(s.id) ?? 0}`,
      )
    }
  }
  if (section === 'mcp' || section === 'actions') {
    parts.push('## 外部工具服务器（id｜名称｜传输｜启用｜工具数）')
    const servers = repos.mcpServers
      .listByWorkspace(workspaceId)
      .filter((row) => row.archivedAt === null)
    if (servers.length === 0) parts.push('（无）')
    for (const server of servers) {
      parts.push(
        `- ${server.id}｜${server.name}｜${server.transport}｜${server.enabled ? '启用' : '停用'}｜` +
          `${repos.mcpServers.listTools(server.id).length}`,
      )
    }
    parts.push('（凭据不开放读取；新建后请管理员在外部工具页补齐 env/headers）')
  }
  if (detailId && section !== 'actions') {
    parts.push(...buildConfigDetail(repos, workspaceId, section, detailId))
  }
  if (!detailId) {
    parts.push('## 可提议动作（先用 config.get 取值，再用 config.requestApproval 提交并弹出审批卡）')
    for (const action of listConfigActions()) {
      if (opts.limited && !OPEN_FOR_ALL_TURNS.has(action.id)) continue
      parts.push(`- ${action.id}：${action.description}（${action.usage}）`)
    }
  }
  parts.push(`## 当前房间\n- ${room.id}｜${room.title}`)
  return parts.join('\n')
}

/** 按 id 展开单个对象：技能正文、分身性格、房间成员与设置、外部工具清单 */
function buildConfigDetail(
  repos: Repositories,
  workspaceId: string,
  section: ConfigSection,
  id: string,
): string[] {
  const lines = ['## 详情']
  if (section === 'personas') {
    const persona = repos.personas.get(id)
    if (!persona || persona.workspaceId !== workspaceId) return [...lines, '（未找到）']
    lines.push(
      `- ${persona.id}｜${persona.name}｜${modelName(repos, persona.modelConfigId)}｜默认席位 ${persona.defaultSeatRole ?? '无'}`,
    )
    lines.push(`- 已绑技能：${skillNames(repos, repos.skills.listIdsForPersona(persona.id)) ?? '无'}`)
    lines.push(`- 性格设定：\n${persona.personality || '（空）'}`)
    return lines
  }
  if (section === 'rooms') {
    const room = repos.rooms.get(id)
    if (!room || room.workspaceId !== workspaceId) return [...lines, '（未找到）']
    lines.push(`- ${room.id}｜${room.title}｜${room.mode}｜${room.status}`)
    lines.push(`- 设置：${JSON.stringify(safeSettings(room.settingsJson))}`)
    lines.push('- 在席：')
    for (const member of repos.roomMembers.listByRoom(room.id)) {
      lines.push(`  - ${member.memberKind}｜${member.displayName}｜${member.seatRole ?? '-'}`)
    }
    return lines
  }
  if (section === 'skills') {
    const skill = repos.skills.get(id)
    if (!skill || skill.workspaceId !== workspaceId) return [...lines, '（未找到）']
    lines.push(
      `- ${skill.id}｜${skill.name}｜${skill.enabled ? '启用' : '停用'}｜常驻注入 ${skill.alwaysInject ? '是' : '否'}｜${skill.builtin ? '内置' : '自定义'}`,
    )
    lines.push(`- 描述：${skill.description || '（空）'}`)
    lines.push(`- 依赖：${safeRequires(skill.requiresJson).join(', ') || '无'}`)
    lines.push(`- 正文：\n${skill.body}`)
    return lines
  }
  if (section === 'mcp') {
    const server = repos.mcpServers.getSafe(id)
    if (!server || server.workspaceId !== workspaceId) return [...lines, '（未找到）']
    lines.push(`- ${server.id}｜${server.name}｜${server.transport}｜${server.enabled ? '启用' : '停用'}`)
    lines.push(`- 地址：${server.transport === 'stdio' ? server.command : server.url}`)
    lines.push('- 工具缓存：')
    const tools = repos.mcpServers.listTools(server.id)
    if (tools.length === 0) lines.push('  - （未连接或尚未发现工具）')
    for (const tool of tools) {
      lines.push(`  - ${tool.name}：${fmtBrief(tool.description, 60)}`)
    }
    return lines
  }
  return [...lines, '（该区段不支持按 id 详情）']
}
