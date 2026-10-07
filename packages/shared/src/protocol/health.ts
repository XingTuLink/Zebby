import { z } from 'zod'
import { PROTOCOL_VERSION } from './common.js'

export const healthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.string(),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  ts: z.number().int(),
})
export type HealthResponse = z.infer<typeof healthResponseSchema>
