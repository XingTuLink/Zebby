import { z } from 'zod'
import { roomModeSchema, roomStatusSchema } from './enums.js'
import { NAME_MAX } from './settings.js'

/** 房间标题上限；其余设置走 settings 口袋 */
export const ROOM_TITLE_MAX = 80
/** 房间入口口令长度区间（与账号口令同口径） */
export const ROOM_PASSWORD_MIN = 8
export const ROOM_PASSWORD_MAX = 128

/**
 * 单条发言的常规工具轮数缺省值。
 * 软上限：用完后模型还有一次「继续/收口」判断，选择继续时最多再执行 1 轮。
 */
export const TOOL_ROUNDS_DEFAULT = 20
/** 每轮最多发起的工具调用数缺省值 */
export const TOOL_CALLS_PER_ROUND_DEFAULT = 6

/** 整个计划共享的工具轮总数缺省值：跨步骤累计，避免每步各拿一份额度 */
export const PLAN_TOOL_ROUNDS_DEFAULT = 40
/** 整个计划的总时长上限缺省值（分钟）：到点后按预算耗尽收口 */
export const PLAN_MAX_DURATION_MINUTES_DEFAULT = 30

/* --------------------------------- 席位 --------------------------------- */

export const seatRoleSchema = z.enum(['facilitator', 'clerk', 'draftsperson'])
export type SeatRole = z.infer<typeof seatRoleSchema>

export const roomMemberDtoSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  memberKind: z.enum(['human', 'persona']),
  personaId: z.string().nullable(),
  userId: z.string().nullable(),
  displayName: z.string(),
  seatRole: seatRoleSchema.nullable(),
  isTempVisitor: z.boolean(),
  online: z.boolean(),
  /** 席位角色自身的头像引用：分身席来自 persona.avatarRef，真人席来自 user_profile.avatarRef；访客会话无法拉 account 级 API 时，前端用它兜底 */
  avatarRef: z.string().nullable().optional(),
})
export type RoomMemberDto = z.infer<typeof roomMemberDtoSchema>

/* --------------------------------- 房间 --------------------------------- */

/**
 * CLI 执行层（shell + 文件工具）的房间开关；缺省关闭。
 * 路径与安全边界由服务端校验，这里只做形状约束。
 */
export const roomShellSettingsSchema = z
  .object({
    /** 是否开启 shell.run 与 fs.* 工具 */
    enabled: z.boolean().optional(),
    /** 绑定的项目目录（绝对路径）；为空即托管模式 data/files/<roomId>/ */
    workspacePath: z.string().min(1).max(4096).optional(),
    /** 写入边界：read-only 不可写、workspace-write 工作区可写、danger-full-access 不限制 */
    policy: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional(),
    /** auto=黑名单拦截；allowlist=只有命中白名单才执行 */
    mode: z.enum(['auto', 'allowlist']).optional(),
    /** 缺省命令超时毫秒 */
    timeoutMs: z.number().int().min(1000).max(120_000).optional(),
    /** 追加黑名单（正则，不区分大小写，命中即拒绝） */
    denyPatterns: z.array(z.string().max(200)).max(50).optional(),
    /** mode=allowlist 时的白名单（正则，不区分大小写） */
    allowPatterns: z.array(z.string().max(200)).max(50).optional(),
    /** 读取时跳过 .env、*.pem、id_rsa 等敏感文件；缺省开启 */
    maskSecrets: z.boolean().optional(),
  })
  .strict()
export type RoomShellSettings = z.infer<typeof roomShellSettingsSchema>

/**
 * 运行日志诊断的房间开关；缺省关闭。
 * 开启后仍需持 admin.settings 权限的管理员触发，普通席位不能读取。
 */
export const roomDiagnosticsSettingsSchema = z
  .object({
    /** 是否允许管理员在本房使用 log.read / log.summary */
    enabled: z.boolean().optional(),
  })
  .strict()
export type RoomDiagnosticsSettings = z.infer<typeof roomDiagnosticsSettingsSchema>

/**
 * 已下线的设置键：历史房间的 settingsJson 里仍可能带着它们。
 * 解析前丢弃，避免 strict 校验整袋失败把四处设置一起清空。
 */
function dropRetiredSettings(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const copy: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
  delete copy.nativeToolsEnabled
  return copy
}

/**
 * 房间设置口袋（settingsJson）。M4 只固化少量字段，
 * 后续番茄策略/超时等直接在此扩展，前端未知键透传。
 */
export const roomSettingsSchema = z.preprocess(
  dropRetiredSettings,
  z.object({
    /** 空闲自动关闭分钟数；null=不自动关闭 */
    idleCloseMinutes: z.number().int().min(1).max(100_000).nullable().optional(),
    /** 会议总时长上限（分钟）；到达即满足客观收尾条件之一 */
    maxDurationMinutes: z.number().int().min(1).max(100_000).nullable().optional(),
    /**
     * 真人发言后的自动应答方式（自由模式；会议模式仅 @ 点名生效）：
     * round=在席分身按座次串行各接一次（默认）；
     * parallel=在席分身同时并行回答；
     * off=不自动应答，只在被 @ 点到时发言。
     */
    autoReply: z.enum(['round', 'parallel', 'off']).optional(),
    /** 闲聊并行取人上限：按座次取前 N 个分身；@ 点名不受此限（缺省 3） */
    parallelMax: z.number().int().min(1).max(10).optional(),
    /** 闲聊并行收口的总结分身；null/缺省=不汇总，各帖并列 */
    summaryPersonaId: z.string().min(1).nullable().optional(),
    /** 会议编排策略：auto=按主持人点名形态决定，debate=只逐个点名，split=只批量并行 */
    meetingStrategy: z.enum(['auto', 'debate', 'split']).optional(),
    /** 单轮批量点名的并行人数上限（缺省 3），超出按顺序切批 */
    maxParallelCallOns: z.number().int().min(1).max(5).optional(),
    /**
     * 工作区自动检索：资料超出注入预算时按当前话题召回相关片段；
     * 关闭后只按上传顺序全量注入（预算内截断）。缺省开启。
     */
    autoRetrieval: z.boolean().optional(),
    /**
     * 外部工具调用总开关：关闭后本轮不注入工具清单、不执行工具请求。
     * 缺省开启，由服务器可用性与分身绑定决定实际可调用范围。
     */
    toolsEnabled: z.boolean().optional(),
    /**
     * 单条发言的常规工具轮数（缺省 20，上限 200）。
     * 软上限：用完后模型还有一次「继续/收口」判断，选择继续时最多再执行 1 轮。
     */
    toolMaxRounds: z.number().int().min(1).max(200).optional(),
    /** 每轮最多发起的工具调用数（缺省 6，上限 200） */
    toolCallsPerRound: z.number().int().min(1).max(200).optional(),
    /**
     * 整个计划可用的工具轮总数（缺省 40，上限 200）。
     * 跨步骤共享，执行到哪一步都从同一份额度里扣；耗尽后不再执行剩余步骤。
     */
    planToolMaxRounds: z.number().int().min(1).max(200).optional(),
    /** 整个计划的总时长上限（分钟，缺省 30，上限 600）；到点后按预算耗尽收口 */
    planMaxDurationMinutes: z.number().int().min(1).max(600).optional(),
    /** CLI 执行层开关与安全策略 */
    shell: roomShellSettingsSchema.optional(),
    /** 运行日志诊断开关；缺省关闭，仅管理员可用 */
    diagnostics: roomDiagnosticsSettingsSchema.optional(),
  }).strict(),
)
export type RoomSettings = z.infer<typeof roomSettingsSchema>

export const roomDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  title: z.string(),
  mode: roomModeSchema,
  status: roomStatusSchema,
  enabledClerk: z.boolean(),
  enabledFacilitator: z.boolean(),
  enabledDraftsperson: z.boolean(),
  facilitatorPersonaId: z.string().nullable(),
  draftspersonPolicy: z.enum(['rotate', 'fixed']),
  budgetTokens: z.number().int().nonnegative().nullable(),
  budgetCost: z.number().nonnegative().nullable(),
  maxRounds: z.number().int().positive().nullable(),
  settings: roomSettingsSchema,
  /** 归属部门：null=不限定，全组织账号均可见 */
  departmentId: z.string().nullable(),
  /** 是否已设入口口令；只暴露有无，绝不下发哈希本体 */
  passwordSet: z.boolean(),
  createdBy: z.string(),
  createdAt: z.number().int(),
  closedAt: z.number().int().nullable(),
  archivedAt: z.number().int().nullable(),
})
export type RoomDto = z.infer<typeof roomDtoSchema>

/** 房间列表项不带席位，单独 GET 详情才取 */
export const roomSummaryDtoSchema = roomDtoSchema.pick({
  id: true,
  title: true,
  mode: true,
  status: true,
  departmentId: true,
  passwordSet: true,
  createdAt: true,
  closedAt: true,
})
export type RoomSummaryDto = z.infer<typeof roomSummaryDtoSchema>

export const roomListSchema = z.object({ rooms: z.array(roomSummaryDtoSchema) })
export type RoomList = z.infer<typeof roomListSchema>

/* ------------------------------ 创建 / 修改 ------------------------------ */

/**
 * 会议房职能席位指派：键为席位，值为在席分身 id（须包含在 personaIds 内）。
 * 同一个分身最多占一个席位；未指派的席位留空（职能块不执行、边界播报/起草不触发）。
 */
export const seatRolesInputSchema = z
  .object({
    facilitator: z.string().min(1).nullable().optional(),
    clerk: z.string().min(1).nullable().optional(),
    draftsperson: z.string().min(1).nullable().optional(),
  })
  .strict()
export type SeatRolesInput = z.infer<typeof seatRolesInputSchema>

export const roomCreateSchema = z
  .object({
    /** 房间名可留空：首轮对话后由服务端按内容自动生成 */
    title: z.string().trim().max(ROOM_TITLE_MAX).default(''),
    mode: roomModeSchema.default('free'),
    /** 入座分身 id 列表（须为未归档分身） */
    personaIds: z.array(z.string().min(1)).max(50).default([]),
    /** 会议房职能席位（仅 mode=meeting 生效） */
    seatRoles: seatRolesInputSchema.optional(),
    budgetTokens: z.number().int().positive().nullable().optional(),
    budgetCost: z.number().positive().nullable().optional(),
    maxRounds: z.number().int().positive().nullable().optional(),
    settings: roomSettingsSchema.optional(),
    /** 归属部门：缺省/null=全组织可见；非空必须是已存在部门 id */
    departmentId: z.string().min(1).nullable().optional(),
    /** 房间入口口令；缺省/null=不设密码 */
    password: z.string().min(ROOM_PASSWORD_MIN).max(ROOM_PASSWORD_MAX).nullable().optional(),
  })
  .strict()
export type RoomCreate = z.infer<typeof roomCreateSchema>

/**
 * PATCH：标题/预算/设置可随时改；
 * status 仅允许流转到 closed（open→closed 单向，archived 走后续流程）。
 * password 采用三态语义：缺省保持、null 清除、非空更换。
 */
export const roomPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(ROOM_TITLE_MAX).optional(),
    status: z.literal('closed').optional(),
    budgetTokens: z.number().int().positive().nullable().optional(),
    budgetCost: z.number().positive().nullable().optional(),
    maxRounds: z.number().int().positive().nullable().optional(),
    settings: roomSettingsSchema.optional(),
    password: z.string().min(ROOM_PASSWORD_MIN).max(ROOM_PASSWORD_MAX).nullable().optional(),
  })
  .strict()
export type RoomPatch = z.infer<typeof roomPatchSchema>

/** POST /api/rooms/:id/workspace：绑定已有项目目录（绝对路径，服务端 realpath 规范后落库） */
export const roomWorkspaceBindSchema = z
  .object({ path: z.string().trim().min(1).max(4096) })
  .strict()
export type RoomWorkspaceBind = z.infer<typeof roomWorkspaceBindSchema>

/** PATCH /api/rooms/:id/members/:memberId；null=卸任（普通在席分身） */
export const roomMemberSeatPatchSchema = z
  .object({ seatRole: seatRoleSchema.nullable() })
  .strict()
export type RoomMemberSeatPatch = z.infer<typeof roomMemberSeatPatchSchema>

/** POST /api/rooms/:id/personas：建房后追加分身入席（会议职能由席位面板另行指派） */
export const roomPersonaAddSchema = z
  .object({ personaId: z.string().min(1) })
  .strict()
export type RoomPersonaAdd = z.infer<typeof roomPersonaAddSchema>

/** 房间详情：元信息 + 在线席位 */
export const roomDetailDtoSchema = z.object({
  room: roomDtoSchema,
  members: z.array(roomMemberDtoSchema),
})
export type RoomDetailDto = z.infer<typeof roomDetailDtoSchema>

/**
 * POST /api/rooms/:id/password/verify：提交房间入口口令。
 * 通过后在该账号会话上记解锁，后续请求放行；响应即房间详情。
 */
export const roomPasswordVerifySchema = z
  .object({ password: z.string().min(1).max(ROOM_PASSWORD_MAX) })
  .strict()
export type RoomPasswordVerify = z.infer<typeof roomPasswordVerifySchema>

/* --------------------------- 触发发言 / 中止 --------------------------- */

/**
 * POST /api/rooms/:id/invoke
 * all=全部在席分身并行；personas=点名；keyword=房间内关键词（如 @名字）匹配。
 * 一起回答（R-04）在服务端对每个分身独立 invoke，上下文物理隔离。
 */
export const invokeRequestSchema = z.discriminatedUnion('target', [
  z.object({ target: z.literal('all') }).strict(),
  z
    .object({ target: z.literal('personas'), personaIds: z.array(z.string().min(1)).min(1).max(50) })
    .strict(),
  z
    .object({ target: z.literal('keyword'), keyword: z.string().trim().min(1).max(NAME_MAX) })
    .strict(),
])
export type InvokeRequest = z.infer<typeof invokeRequestSchema>

/** 触发发言的受理结果，每个目标分身对应一次 invoke */
export const invokeAcceptedSchema = z.object({
  invokeIds: z.array(
    z.object({ personaId: z.string(), invokeId: z.string() }).strict(),
  ),
})
export type InvokeAccepted = z.infer<typeof invokeAcceptedSchema>

/** POST /api/rooms/:id/abort；invokeId 缺省=中止本房间全部进行中生成 */
export const abortRequestSchema = z
  .object({ invokeId: z.string().min(1).nullable().optional() })
  .strict()
export type AbortRequest = z.infer<typeof abortRequestSchema>
