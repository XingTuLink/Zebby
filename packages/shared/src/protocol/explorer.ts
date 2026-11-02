import { z } from 'zod'

/** 工作区目录树：单次最多返回的条目数与最大递归层级 */
export const EXPLORER_MAX_ENTRIES = 5000
export const EXPLORER_MAX_DEPTH = 8
/** 在线编辑器读取/保存的文本上限（与 FS_WRITE_MAX_BYTES 同口径） */
export const EXPLORER_TEXT_MAX_BYTES = 1024 * 1024

/** 树节点：path 为相对工作区的展示路径（统一 / 分隔） */
export const explorerEntrySchema = z
  .object({
    path: z.string(),
    name: z.string(),
    type: z.enum(['file', 'dir']),
    size: z.number().int().nonnegative().optional(),
    /** 毫秒时间戳 */
    mtime: z.number().int().optional(),
  })
  .strict()
export type ExplorerEntry = z.infer<typeof explorerEntrySchema>

export const explorerTreeResponseSchema = z
  .object({
    mode: z.enum(['managed', 'linked']),
    /** 绑定项目时的真实根路径；托管工作区为空串，由前端展示固定文案 */
    rootLabel: z.string(),
    /** 工作区绝对根路径：仅登录账号返回，桌面端「在文件资源管理器中显示」使用 */
    rootPath: z.string().optional(),
    entries: z.array(explorerEntrySchema),
    truncated: z.boolean(),
  })
  .strict()
export type ExplorerTreeResponse = z.infer<typeof explorerTreeResponseSchema>

const explorerPathSchema = z.string().trim().min(1).max(400)

export const explorerCreateRequestSchema = z
  .object({
    path: explorerPathSchema,
    type: z.enum(['file', 'dir']),
  })
  .strict()
export type ExplorerCreateRequest = z.infer<typeof explorerCreateRequestSchema>

export const explorerMoveRequestSchema = z
  .object({ from: explorerPathSchema, to: explorerPathSchema })
  .strict()
export type ExplorerMoveRequest = z.infer<typeof explorerMoveRequestSchema>

export const explorerMutationResponseSchema = z.object({ path: z.string() }).strict()
export type ExplorerMutationResponse = z.infer<typeof explorerMutationResponseSchema>

export const explorerTextResponseSchema = z
  .object({ path: z.string(), text: z.string(), size: z.number().int().nonnegative() })
  .strict()
export type ExplorerTextResponse = z.infer<typeof explorerTextResponseSchema>

export const explorerWriteTextRequestSchema = z
  .object({ path: explorerPathSchema, content: z.string() })
  .strict()
export type ExplorerWriteTextRequest = z.infer<typeof explorerWriteTextRequestSchema>

/** 目录选择器：一条可点选的位置 */
export const dirEntrySchema = z.object({ name: z.string(), path: z.string() }).strict()
export type DirEntry = z.infer<typeof dirEntrySchema>

/** 目录选择器响应；path 为空表示尚未进入任何目录，仅返回常用位置 */
export const dirListingSchema = z
  .object({
    path: z.string(),
    parent: z.string().nullable(),
    entries: z.array(dirEntrySchema),
    suggestions: z.array(dirEntrySchema),
    truncated: z.boolean(),
  })
  .strict()
export type DirListing = z.infer<typeof dirListingSchema>

