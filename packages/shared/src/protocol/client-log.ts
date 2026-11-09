import { z } from 'zod'

/** 前端错误上报的硬上限：服务端按同一份 schema 再校验一次 */
export const CLIENT_LOG_BATCH_MAX = 20
export const CLIENT_LOG_MESSAGE_MAX = 500
export const CLIENT_LOG_STACK_MAX = 2000
export const CLIENT_LOG_COMPONENT_STACK_MAX = 1000
export const CLIENT_LOG_ROUTE_MAX = 120
export const CLIENT_LOG_SESSION_MAX = 64
export const CLIENT_LOG_VERSION_MAX = 40

/**
 * 只收有诊断价值的界面层故障。
 * 资源加载失败只报资源种类（script/style/image），不上报 URL：URL 可能带用户名或房间标识。
 */
export const clientLogKindSchema = z.enum([
  'js-error',
  'unhandled-rejection',
  'react-error',
  'request-failed',
  'resource-error',
])
export type ClientLogKind = z.infer<typeof clientLogKindSchema>

/**
 * 字段白名单：前端上报内容一律视为不可信数据。
 * 不接收消息正文、用户输入、表单值、文件路径、URL、请求体与响应体。
 */
export const clientLogEntrySchema = z
  .object({
    kind: clientLogKindSchema,
    /** 错误信息（前端已截断；服务端仍会再截断并脱敏） */
    message: z.string().min(1).max(CLIENT_LOG_MESSAGE_MAX),
    stack: z.string().max(CLIENT_LOG_STACK_MAX).optional(),
    componentStack: z.string().max(CLIENT_LOG_COMPONENT_STACK_MAX).optional(),
    /** 路由模板或页面标识，不含查询串与参数 */
    route: z.string().max(CLIENT_LOG_ROUTE_MAX).optional(),
    /** 仅关键请求失败：HTTP 状态码 */
    status: z.number().int().min(0).max(999).optional(),
  })
  .strict()
export type ClientLogEntry = z.infer<typeof clientLogEntrySchema>

export const clientLogReportSchema = z
  .object({
    /** 浏览器会话标识：服务端按它做条数上限与合并 */
    sessionId: z.string().min(1).max(CLIENT_LOG_SESSION_MAX),
    appVersion: z.string().max(CLIENT_LOG_VERSION_MAX),
    entries: z.array(clientLogEntrySchema).max(CLIENT_LOG_BATCH_MAX),
  })
  .strict()
export type ClientLogReport = z.infer<typeof clientLogReportSchema>
