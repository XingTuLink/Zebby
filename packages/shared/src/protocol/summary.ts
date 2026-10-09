import { z } from 'zod'

/** 未决分歧条目：立场方 + 论点，结构上禁止抹平成共识 */
export const summaryDisagreementSchema = z
  .object({
    party: z.string().max(200),
    claim: z.string().max(2000),
  })
  .strict()
export type SummaryDisagreement = z.infer<typeof summaryDisagreementSchema>

/** 三段式摘要正文：已确认事实 / 未决分歧 / 待验证问题 */
export const summaryBodySchema = z
  .object({
    facts: z.array(z.string().max(2000)).max(100),
    disagreements: z.array(summaryDisagreementSchema).max(100),
    openQuestions: z.array(z.string().max(2000)).max(100),
  })
  .strict()
export type SummaryBody = z.infer<typeof summaryBodySchema>

export const summarySourceSchema = z.enum(['auto', 'manual'])
export type SummarySource = z.infer<typeof summarySourceSchema>

/** 摘要版本 DTO（审计：每版可回看"当时喂给 AI 的上下文"） */
export const summaryVersionDtoSchema = z
  .object({
    id: z.string(),
    version: z.number().int().positive(),
    source: summarySourceSchema,
    body: summaryBodySchema,
    pinnedIds: z.array(z.string()),
    createdBy: z.string(),
    createdAt: z.number().int(),
    supersededAt: z.number().int().nullable(),
  })
  .strict()
export type SummaryVersionDto = z.infer<typeof summaryVersionDtoSchema>

/** 当前摘要响应：无版本时 current=null */
export const summaryCurrentResponseSchema = z
  .object({ current: summaryVersionDtoSchema.nullable() })
  .strict()
export type SummaryCurrentResponse = z.infer<typeof summaryCurrentResponseSchema>

/** 房主手动编辑摘要：保存即新版本并立即生效 */
export const summaryManualEditRequestSchema = z
  .object({ body: summaryBodySchema })
  .strict()
export type SummaryManualEditRequest = z.infer<typeof summaryManualEditRequestSchema>
