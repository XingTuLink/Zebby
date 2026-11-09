import { z } from 'zod'

/** MCP 服务器名上限（同时用于提示词中的 server 标识） */
export const MCP_NAME_MAX = 60
/** 单个工作区可添加的服务器上限 */
export const MCP_SERVERS_MAX = 20
/** 单个分身可绑定的工具数量上限 */
export const MCP_BINDINGS_MAX = 100
/** stdio 参数个数上限 */
export const MCP_ARGS_MAX = 64
/** env / headers 的键数量上限 */
export const MCP_SECRET_KEYS_MAX = 64
/** 单个 argv / 环境变量值的长度上限 */
export const MCP_ARG_VALUE_MAX = 2000
/** 连接与单次调用超时范围 */
export const MCP_TIMEOUT_MIN_MS = 1_000
export const MCP_TIMEOUT_MAX_MS = 120_000

export const mcpTransportSchema = z.enum(['stdio', 'http', 'sse'])
export type McpTransport = z.infer<typeof mcpTransportSchema>

const timeoutMs = z.number().int().min(MCP_TIMEOUT_MIN_MS).max(MCP_TIMEOUT_MAX_MS)
const secretMap = z.record(z.string().trim().min(1).max(120), z.string().max(MCP_ARG_VALUE_MAX))
const urlValue = z
  .string()
  .trim()
  .max(500)
  .refine((value) => /^https?:\/\//i.test(value), { message: 'mcp.urlInvalid' })

/** 服务器上缓存的工具描述；inputSchemaJson 为 MCP tools/list 返回的原始 JSON */
export const mcpToolSchema = z
  .object({
    name: z.string(),
    description: z.string(),
    inputSchemaJson: z.string(),
    fetchedAt: z.number().int(),
  })
  .strict()
export type McpToolDto = z.infer<typeof mcpToolSchema>

/**
 * 对外服务器投影：env / headers 只回键名，明文与密文都不出服务端。
 */
export const mcpServerSchema = z
  .object({
    id: z.string(),
    workspaceId: z.string(),
    name: z.string(),
    transport: mcpTransportSchema,
    command: z.string().nullable(),
    args: z.array(z.string()),
    cwd: z.string().nullable(),
    url: z.string().nullable(),
    envKeys: z.array(z.string()),
    headerNames: z.array(z.string()),
    enabled: z.boolean(),
    connectTimeoutMs: z.number().int(),
    callTimeoutMs: z.number().int(),
    lastProbeAt: z.number().int().nullable(),
    lastProbeOk: z.boolean().nullable(),
    lastProbeErrorKey: z.string().nullable(),
    tools: z.array(mcpToolSchema),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
    archivedAt: z.number().int().nullable(),
  })
  .strict()
export type McpServerDto = z.infer<typeof mcpServerSchema>

export const mcpServerListResponseSchema = z
  .object({ servers: z.array(mcpServerSchema) })
  .strict()
export type McpServerListResponse = z.infer<typeof mcpServerListResponseSchema>

const transportFields = {
  name: z.string().trim().min(1).max(MCP_NAME_MAX),
  transport: mcpTransportSchema,
  command: z.string().trim().max(500).nullable().optional(),
  args: z.array(z.string().max(MCP_ARG_VALUE_MAX)).max(MCP_ARGS_MAX).optional(),
  cwd: z.string().trim().max(500).nullable().optional(),
  /** 明文只出现在写请求；null / 缺省表示没有 */
  env: secretMap.nullable().optional(),
  url: urlValue.nullable().optional(),
  headers: secretMap.nullable().optional(),
  enabled: z.boolean().optional(),
  connectTimeoutMs: timeoutMs.optional(),
  callTimeoutMs: timeoutMs.optional(),
}

/** 传输方式与必填字段的一致性校验（创建与更新共用） */
function checkTransport(
  value: {
    transport?: McpTransport
    command?: string | null
    url?: string | null
  },
  ctx: z.RefinementCtx,
): void {
  if (value.transport === 'stdio' && !value.command) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['command'],
      message: 'mcp.commandRequired',
    })
  }
  if (value.transport === 'http' && !value.url) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['url'], message: 'mcp.urlRequired' })
  }
  if (value.transport === 'sse' && !value.url) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['url'], message: 'mcp.urlRequired' })
  }
}

export const mcpServerCreateSchema = z
  .object(transportFields)
  .strict()
  .superRefine((value, ctx) => checkTransport(value, ctx))
export type McpServerCreate = z.infer<typeof mcpServerCreateSchema>

/** 字段缺省即保持不变；env / headers 传 null 表示清除，传对象表示整体替换 */
export const mcpServerPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(MCP_NAME_MAX).optional(),
    transport: mcpTransportSchema.optional(),
    command: z.string().trim().max(500).nullable().optional(),
    args: z.array(z.string().max(MCP_ARG_VALUE_MAX)).max(MCP_ARGS_MAX).optional(),
    cwd: z.string().trim().max(500).nullable().optional(),
    env: secretMap.nullable().optional(),
    url: urlValue.nullable().optional(),
    headers: secretMap.nullable().optional(),
    enabled: z.boolean().optional(),
    connectTimeoutMs: timeoutMs.optional(),
    callTimeoutMs: timeoutMs.optional(),
  })
  .strict()
export type McpServerPatchInput = z.infer<typeof mcpServerPatchSchema>

/** 测试连接结果：语义失败也返回 200，由 errorKey 区分 */
export const mcpProbeResultSchema = z
  .object({
    ok: z.boolean(),
    /** 失败时的错误 messageKey；成功为 null */
    errorKey: z.string().nullable(),
    latencyMs: z.number().int(),
    toolCount: z.number().int(),
    /** 子进程 stderr 尾部（已脱敏），仅失败时用于排查 */
    stderrTail: z.string().optional(),
    tools: z.array(mcpToolSchema),
  })
  .strict()
export type McpProbeResult = z.infer<typeof mcpProbeResultSchema>

export const personaMcpBindingSchema = z
  .object({
    serverId: z.string().min(1),
    toolName: z.string().min(1).max(120),
  })
  .strict()
export type PersonaMcpBinding = z.infer<typeof personaMcpBindingSchema>

/** PUT /api/personas/:id/mcp-tools：全覆盖式绑定，空数组即解除全部 */
export const personaMcpBindRequestSchema = z
  .object({ bindings: z.array(personaMcpBindingSchema).max(MCP_BINDINGS_MAX) })
  .strict()
export type PersonaMcpBindRequest = z.infer<typeof personaMcpBindRequestSchema>

/** 保存绑定时被拒绝的条目及原因：让用户看到哪些没保存、该去改哪里 */
export const personaMcpBindingRejectionSchema = z
  .object({
    serverId: z.string().min(1),
    toolName: z.string().min(1),
    reason: z.enum(['serverNotFound', 'serverArchived', 'serverDisabled', 'toolMissing']),
  })
  .strict()
export type PersonaMcpBindingRejection = z.infer<typeof personaMcpBindingRejectionSchema>

export const personaMcpBindingsResponseSchema = z
  .object({
    bindings: z.array(personaMcpBindingSchema),
    /** 本次提交里未保存的绑定；GET 时缺省 */
    rejected: z.array(personaMcpBindingRejectionSchema).optional(),
  })
  .strict()
export type PersonaMcpBindingsResponse = z.infer<typeof personaMcpBindingsResponseSchema>
