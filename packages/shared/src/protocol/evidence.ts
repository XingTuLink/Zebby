import { z } from 'zod'

/** 证据卡里的一条片段：可能由同文档的多个相邻切块合并而成 */
export const evidenceItemSchema = z
  .object({
    chunkIds: z.array(z.string()),
    docId: z.string(),
    docTitle: z.string(),
    headingPath: z.string(),
    seq: z.number().int().nonnegative(),
    content: z.string(),
    /** PDF 片段所在物理页码（从 1 开始）；非 PDF 为 null */
    pageNo: z.number().int().positive().nullable().default(null),
    /** FTS5 bm25 分数，越小越相关 */
    score: z.number(),
  })
  .strict()

/** 房间证据卡：宿主统一检索后上墙，不进入消息历史 */
export const evidenceDtoSchema = z
  .object({
    id: z.string(),
    roomId: z.string(),
    triggerMessageId: z.string(),
    query: z.string(),
    items: z.array(evidenceItemSchema),
    createdAt: z.number().int(),
  })
  .strict()

export type EvidenceItemDto = z.infer<typeof evidenceItemSchema>
export type EvidenceDto = z.infer<typeof evidenceDtoSchema>
