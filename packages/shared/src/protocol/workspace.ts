import { z } from 'zod'

/** 房间工作区（项目背景文件）：纯文本单文件上限、二进制文档上限与单房间份数上限 */
export const ROOM_DOC_MAX_BYTES = 2 * 1024 * 1024
/** PDF / DOCX 体积通常远大于纯文本，单独给更宽的字节上限 */
export const ROOM_DOC_MAX_BYTES_BINARY = 20 * 1024 * 1024
export const ROOM_DOC_MAX_COUNT = 20
export const ROOM_DOC_TITLE_MAX = 200

export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const
export const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation' as const
export const JSON_MIME = 'application/json' as const

/** 文档类型：纯文本/Markdown 原样入库，PDF/DOCX/XLSX 由服务端抽取正文后入库 */
export const roomDocMimeSchema = z.enum([
  'text/plain',
  'text/markdown',
  'text/html',
  'text/csv',
  'application/json',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  XLSX_MIME,
  PPTX_MIME,
])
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

/** 手写文本补充工作区：无原件，直接存为 text/plain 文档 */
export const ROOM_DOC_TEXT_MAX = 50_000
export const roomDocTextRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(ROOM_DOC_TITLE_MAX),
    text: z.string().trim().min(1).max(ROOM_DOC_TEXT_MAX),
  })
  .strict()
export type RoomDocTextRequest = z.infer<typeof roomDocTextRequestSchema>

/** 上传响应的载荷形态 */
export const roomDocUploadResponseSchema = z
  .object({ doc: roomDocDtoSchema })
  .strict()
export type RoomDocUploadResponse = z.infer<typeof roomDocUploadResponseSchema>

/** 表格预览上限：前端只渲染这么多，完整内容走下载 */
export const ROOM_DOC_PREVIEW_SHEETS_MAX = 5
export const ROOM_DOC_PREVIEW_ROWS_MAX = 200
export const ROOM_DOC_PREVIEW_COLS_MAX = 30

const previewSheetSchema = z
  .object({
    name: z.string(),
    /** 以列为单位的矩形网格，单元格已转成展示文本 */
    rows: z.array(z.array(z.string())).max(ROOM_DOC_PREVIEW_ROWS_MAX),
  })
  .strict()

/** XLSX 预览载荷：按工作表给出受限行列，truncated 表示还有未返回的行列或工作表 */
export const roomDocSheetPreviewSchema = z
  .object({
    sheets: z.array(previewSheetSchema).max(ROOM_DOC_PREVIEW_SHEETS_MAX),
    truncated: z.boolean(),
  })
  .strict()
export type RoomDocSheetPreview = z.infer<typeof roomDocSheetPreviewSchema>
