import { z } from 'zod'
import { embeddingProtocolSchema } from './settings.js'

/** 向量检索配置（工作区级）。与聊天模型配置分开，避免混入分身选型。 */
export const embeddingConfigSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  protocol: embeddingProtocolSchema,
  baseUrl: z.string(),
  modelName: z.string(),
  /** 向量维度；0 = 尚未成功调用过，未知 */
  dims: z.number().int().nonnegative(),
  enabled: z.boolean(),
  createdAt: z.number().int(),
})
export type EmbeddingConfig = z.infer<typeof embeddingConfigSchema>

const baseUrl = z.string().trim().min(1).max(300)
const modelName = z.string().trim().min(1).max(120)

export const embeddingConfigCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    protocol: embeddingProtocolSchema,
    baseUrl,
    modelName,
    /** 明文密钥仅出现在写请求；空串/null 表示无密钥 */
    apiKey: z.string().max(400).nullish(),
    enabled: z.boolean().default(true),
  })
  .strict()
export type EmbeddingConfigCreate = z.infer<typeof embeddingConfigCreateSchema>

export const embeddingConfigPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    protocol: embeddingProtocolSchema.optional(),
    baseUrl: baseUrl.optional(),
    modelName: modelName.optional(),
    /** 给出非空串=更换密钥；null=清除；字段缺省=保持不变 */
    apiKey: z.string().max(400).nullish(),
    enabled: z.boolean().optional(),
  })
  .strict()
export type EmbeddingConfigPatchInput = z.infer<typeof embeddingConfigPatchSchema>

/** POST /api/embedding-configs/:id/test 响应 */
export const embeddingProbeResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  /** 探测成功时返回真实维度 */
  dims: z.number().int().nonnegative().optional(),
  errorKey: z.string().optional(),
  message: z.string().optional(),
})
export type EmbeddingProbeResult = z.infer<typeof embeddingProbeResultSchema>

/** 房间文档向量索引进度；未配置 embedding 时 modelName 为 null、计数为 0 */
export const vectorIndexStatusSchema = z.object({
  roomId: z.string(),
  indexing: z.boolean(),
  queued: z.boolean(),
  indexed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  modelName: z.string().nullable(),
  lastError: z.string().nullable(),
})
export type VectorIndexStatusDto = z.infer<typeof vectorIndexStatusSchema>
