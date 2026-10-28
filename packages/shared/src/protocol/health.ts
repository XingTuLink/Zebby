import { z } from 'zod'
import { PROTOCOL_VERSION } from './common.js'

export const healthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.string(),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  ts: z.number().int(),
})
export type HealthResponse = z.infer<typeof healthResponseSchema>

/** 邀请链接默认基址所需的局域网 IPv4 列表（不含回环与内部接口）与服务实际监听端口 */
export const networkInfoResponseSchema = z.object({
  ipv4: z.array(z.string()),
  /** 实际监听的 HTTP 端口（不是配置里的端口：被占用时会顺延） */
  port: z.number().int().min(1).max(65_535),
  /** 局域网 HTTPS 端口；null = 未启用。分享给手机时优先用它，否则无法录音 */
  httpsPort: z.number().int().min(1).max(65_535).nullable(),
})
export type NetworkInfoResponse = z.infer<typeof networkInfoResponseSchema>
