import { z } from 'zod'

/** POST /api/model-configs/:id/test 响应：1 token 连通性 + 计费探测结果 */
export const modelProbeResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  tokensIn: z.number().int().nonnegative().optional(),
  tokensOut: z.number().int().nonnegative().optional(),
  cachedIn: z.number().int().nonnegative().optional(),
  /** true = token 数为本地估算（端点未回 usage） */
  estimated: z.boolean().optional(),
  /** 失败时的归一化错误 key（前端按 i18n 渲染文案） */
  errorKey: z.string().optional(),
  message: z.string().optional(),
})
export type ModelProbeResult = z.infer<typeof modelProbeResultSchema>

/** POST /api/model-configs/probe-models 响应：供应商可用的模型清单 */
export const modelListResultSchema = z.object({
  ok: z.boolean(),
  models: z.array(z.string()),
  /** 失败时的归一化错误 key（前端按 i18n 渲染文案） */
  errorKey: z.string().optional(),
  message: z.string().optional(),
})
export type ModelListResult = z.infer<typeof modelListResultSchema>
