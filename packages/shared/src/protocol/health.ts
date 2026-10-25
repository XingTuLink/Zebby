import { z } from 'zod'
import { PROTOCOL_VERSION } from './common.js'

export const healthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.string(),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  ts: z.number().int(),
})
export type HealthResponse = z.infer<typeof healthResponseSchema>

/** 邀请链接默认基址所需的局域网 IPv4 列表（不含回环与内部接口） */
export const networkInfoResponseSchema = z.object({
  ipv4: z.array(z.string()),
})
export type NetworkInfoResponse = z.infer<typeof networkInfoResponseSchema>
