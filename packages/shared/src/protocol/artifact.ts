import { z } from 'zod'

/** 一条消息最多展示几个产物卡（避免刷屏） */
export const ARTIFACT_REFS_MAX = 8
/** 文件名上限，与 room_docs 标题同口径 */
export const ARTIFACT_NAME_MAX = 200
/** 房间相对路径上限 */
export const ARTIFACT_PATH_MAX = 500

/**
 * 产物种类：只决定前端预览分流。
 * text=只读文本预览；image=图片灯箱；pdf=外部打开/下载；other=直接下载。
 */
export const artifactKindSchema = z.enum(['text', 'image', 'pdf', 'other'])
export type ArtifactKind = z.infer<typeof artifactKindSchema>

/** 产物来源：工具写入 / 定时任务 / 人工上传 */
export const artifactSourceSchema = z.enum(['tool', 'task', 'manual'])
export type ArtifactSource = z.infer<typeof artifactSourceSchema>

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/
const DRIVE_LETTER_RE = /^[a-zA-Z]:/

/**
 * 房间工作区相对路径校验：只允许 `/` 分隔的普通段，
 * 拒绝绝对路径（`/`、`\`、盘符）与 `..`/`.` 段，防止产物卡越出工作区。
 */
export function isRoomRelativePath(value: string): boolean {
  if (!value || value.length > ARTIFACT_PATH_MAX) return false
  if (CONTROL_CHARS_RE.test(value)) return false
  if (value.startsWith('/') || value.startsWith('\\')) return false
  if (DRIVE_LETTER_RE.test(value)) return false
  if (value.includes('\\')) return false
  const segments = value.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return false
  }
  return segments.length > 0
}

/** 扩展名 → 预览种类；未知扩展名归入 other（照常下载） */
const TEXT_EXTS = new Set([
  'md',
  'markdown',
  'txt',
  'csv',
  'tsv',
  'json',
  'html',
  'htm',
  'xml',
  'yaml',
  'yml',
  'log',
  'srt',
  'js',
  'ts',
  'tsx',
  'py',
  'sh',
])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'])

/** 按 mime 与文件名推断预览种类：mime 优先，扩展名兜底 */
export function inferArtifactKind(name: string, mime?: string): ArtifactKind {
  const lowerMime = (mime ?? '').toLowerCase()
  if (lowerMime.startsWith('image/')) return 'image'
  if (lowerMime === 'application/pdf') return 'pdf'
  if (
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml'
  ) {
    return 'text'
  }

  const dot = name.lastIndexOf('.')
  if (dot <= 0) return 'other'
  const ext = name.slice(dot + 1).toLowerCase()
  if (TEXT_EXTS.has(ext)) return 'text'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  return 'other'
}

/**
 * 产物引用：气泡内产物卡只引用本房间工作区文件。
 * kind 未给时由前端按 mime/扩展名推断，避免各端各写一份映射。
 */
export const artifactRefSchema = z
  .object({
    /** 展示用文件名（不含路径） */
    name: z.string().min(1).max(ARTIFACT_NAME_MAX),
    /** 房间工作区相对路径，`/` 分隔 */
    path: z.string().min(1).max(ARTIFACT_PATH_MAX),
    mime: z.string().min(1).max(120),
    /** 字节数；未知为 0 */
    size: z.number().int().nonnegative(),
    kind: artifactKindSchema.optional(),
    source: artifactSourceSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!isRoomRelativePath(value.path)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'artifact.pathInvalid', path: ['path'] })
    }
    // 文件名不允许带路径分隔符，避免卡片标题与 path 自相矛盾
    if (/[/\\]/.test(value.name) || CONTROL_CHARS_RE.test(value.name)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'artifact.nameInvalid', path: ['name'] })
    }
  })
export type ArtifactRef = z.infer<typeof artifactRefSchema>

/** 气泡与工具载荷共用的产物列表（可为空/缺省） */
export const artifactRefsSchema = z.array(artifactRefSchema).max(ARTIFACT_REFS_MAX)

/** 从扩展名/文件名取展示名（含扩展名） */
export function artifactBaseName(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(index + 1) : path
}
