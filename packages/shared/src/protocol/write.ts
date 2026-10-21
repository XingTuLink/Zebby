import { z } from 'zod'
import { ROOM_DOC_TITLE_MAX } from './workspace.js'

/** AI 写作目标约束：工作区根目录下的一级子目录 + 固定 .md 文件名 */
export const AI_WRITE_DIR_MAX = 60
export const AI_WRITE_FILE_MAX = 80
/** 单篇 AI 文档正文上限（字符），与上传侧的 2MB 字节上限同量级 */
export const AI_WRITE_CONTENT_MAX = 100_000

/** 分身自判写作提案：待真人确认后才落盘 */
export const writeProposalDtoSchema = z
  .object({
    id: z.string(),
    roomId: z.string(),
    messageId: z.string(),
    personaId: z.string(),
    dirName: z.string(),
    fileName: z.string(),
    title: z.string(),
    content: z.string(),
    createdAt: z.number().int(),
  })
  .strict()
export type WriteProposalDto = z.infer<typeof writeProposalDtoSchema>

/** 真人指令写作：不给目标路径时由服务端按标题推导 */
export const aiWriteRequestSchema = z
  .object({
    instruction: z.string().trim().min(1).max(4000),
    dir: z.string().trim().min(1).max(AI_WRITE_DIR_MAX).optional(),
    file: z.string().trim().min(1).max(AI_WRITE_FILE_MAX).optional(),
    title: z.string().trim().min(1).max(ROOM_DOC_TITLE_MAX).optional(),
  })
  .strict()
export type AiWriteRequest = z.infer<typeof aiWriteRequestSchema>
