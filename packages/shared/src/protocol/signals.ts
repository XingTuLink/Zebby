import { z } from 'zod'
import { reactionKindSchema } from './enums.js'

/** 标签文本长度上限（归一化后） */
export const PERSONA_TAG_TEXT_MAX = 20
/** 每个分身对外展示的标签上限（业务稿 13.2：Top5） */
export const PERSONA_TAG_DISPLAY_LIMIT = 5

/** 单条消息上的花/茄计数（连点连送，不设每人数限） */
export const reactionCountsSchema = z
  .object({
    flower: z.number().int().nonnegative(),
    tomato: z.number().int().nonnegative(),
  })
  .strict()
export type ReactionCounts = z.infer<typeof reactionCountsSchema>

/** 分身名片上的标签项：票数 + 当前主体是否已投 */
export const personaTagDtoSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    votes: z.number().int().nonnegative(),
    mine: z.boolean(),
    createdAt: z.number().int(),
  })
  .strict()
export type PersonaTagDto = z.infer<typeof personaTagDtoSchema>

/** 分身跨房间花茄物化累计 */
export const personaSignalTotalsDtoSchema = z
  .object({
    personaId: z.string(),
    flowers: z.number().int().nonnegative(),
    tomatoes: z.number().int().nonnegative(),
  })
  .strict()
export type PersonaSignalTotalsDto = z.infer<typeof personaSignalTotalsDtoSchema>

/** GET /api/personas/:id/signals：花茄总数 + Top5 标签 */
export const personaSignalsResponseSchema = z
  .object({
    personaId: z.string(),
    flowers: z.number().int().nonnegative(),
    tomatoes: z.number().int().nonnegative(),
    tags: z.array(personaTagDtoSchema).max(PERSONA_TAG_DISPLAY_LIMIT),
  })
  .strict()
export type PersonaSignalsResponse = z.infer<typeof personaSignalsResponseSchema>

/** PUT /api/personas/:id/tags 入参 */
export const tagCreateRequestSchema = z
  .object({ text: z.string().trim().min(1).max(PERSONA_TAG_TEXT_MAX) })
  .strict()
export type TagCreateRequest = z.infer<typeof tagCreateRequestSchema>

/** PUT /api/rooms/:id/messages/:messageId/reactions 入参 */
export const reactionCreateRequestSchema = z.object({ kind: reactionKindSchema }).strict()
export type ReactionCreateRequest = z.infer<typeof reactionCreateRequestSchema>

/** DELETE reactions 的 query 形状 */
export const reactionKindQuerySchema = z.object({ kind: reactionKindSchema }).strict()
export type ReactionKindQuery = z.infer<typeof reactionKindQuerySchema>

/** 房间快照中的信号基线：消息花茄计数 + 在席分身花茄总数 */
export const roomSignalsSnapshotSchema = z
  .object({
    reactions: z.record(z.string(), reactionCountsSchema),
    personaTotals: z.record(
      z.string(),
      z
        .object({
          flowers: z.number().int().nonnegative(),
          tomatoes: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict()
export type RoomSignalsSnapshot = z.infer<typeof roomSignalsSnapshotSchema>
