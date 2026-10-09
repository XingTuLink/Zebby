import { z } from 'zod'

export const decisionStatusSchema = z.enum([
  'draft',
  'partial_consensus',
  'consensus',
  'signed',
])
export type DecisionStatus = z.infer<typeof decisionStatusSchema>

export const decisionObjectionDtoSchema = z
  .object({
    id: z.string(),
    raiserKind: z.enum(['human', 'persona']),
    raiserId: z.string(),
    raiserName: z.string(),
    content: z.string(),
    createdAt: z.number().int(),
  })
  .strict()
export type DecisionObjectionDto = z.infer<typeof decisionObjectionDtoSchema>

/** 决议 DTO：正文（Markdown 草案）+ 异议窗口状态 + 异议原文（逐条附后） */
export const decisionDtoSchema = z
  .object({
    id: z.string(),
    roomId: z.string(),
    body: z.string(),
    status: decisionStatusSchema,
    windowExpiresAt: z.number().int().nullable(),
    signedBy: z.string().nullable(),
    signedAt: z.number().int().nullable(),
    createdAt: z.number().int(),
    objections: z.array(decisionObjectionDtoSchema),
  })
  .strict()
export type DecisionDto = z.infer<typeof decisionDtoSchema>

export const decisionListResponseSchema = z
  .object({ decisions: z.array(decisionDtoSchema) })
  .strict()
export type DecisionListResponse = z.infer<typeof decisionListResponseSchema>

/** 提出异议：窗口开放期间任何参会者可反对，原文逐字保留 */
export const decisionObjectionRequestSchema = z
  .object({ content: z.string().trim().min(1).max(2000) })
  .strict()
export type DecisionObjectionRequest = z.infer<typeof decisionObjectionRequestSchema>
