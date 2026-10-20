import { z } from 'zod'

/** 房间工作区（项目背景文件）：单文件字节上限与单房间份数上限 */
export const ROOM_DOC_MAX_BYTES = 2 * 1024 * 1024
export const ROOM_DOC_MAX_COUNT = 20
export const ROOM_DOC_TITLE_MAX = 200

/** 文本文件类型：按内容判定为纯文本后，再据此区分普通文本与 Markdown */
export const roomDocMimeSchema = z.enum(['text/plain', 'text/markdown'])
export type RoomDocMime = z.infer<typeof roomDocMimeSchema>

export const roomDocStatusSchema = z.enum(['ready', 'failed'])
export type RoomDocStatus = z.infer<typeof roomDocStatusSchema>

/** 工作区文档 DTO；正文不进列表载荷，原文另走下载接口 */
export const roomDocDtoSchema = z
  .object({
    id: z.string(),
    roomId: z.string(),
    title: z.string(),
    mime: roomDocMimeSchema,
    size: z.number().int().nonnegative(),
    pinned: z.boolean(),
    uploaderId: z.string(),
    /** 上传者展示名；账号已删除等场景回落为 id */
    uploaderName: z.string(),
    status: roomDocStatusSchema,
    createdAt: z.number().int(),
  })
  .strict()
export type RoomDocDto = z.infer<typeof roomDocDtoSchema>

export const roomDocListResponseSchema = z
  .object({ docs: z.array(roomDocDtoSchema) })
  .strict()
export type RoomDocListResponse = z.infer<typeof roomDocListResponseSchema>

/** 置顶 / 改标题请求：字段缺省即保持不变 */
export const roomDocPatchRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(ROOM_DOC_TITLE_MAX).optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
export type RoomDocPatchRequest = z.infer<typeof roomDocPatchRequestSchema>

/** 上传响应的载荷形态 */
export const roomDocUploadResponseSchema = z
  .object({ doc: roomDocDtoSchema })
  .strict()
export type RoomDocUploadResponse = z.infer<typeof roomDocUploadResponseSchema>
