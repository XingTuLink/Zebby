import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IMAGE_MAX_BYTES } from '@zebby/shared'

/** 头像上传限制：前端已裁剪压缩到 256px，服务端再兜底限制大小与真实类型 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024

/** 聊天图片上传限制：比头像宽松，支持高清截图 */
export const CHAT_IMAGE_MAX_BYTES = IMAGE_MAX_BYTES

type ImageKind = { ext: 'png' | 'jpeg' | 'webp' | 'gif'; mime: string }

/** 按文件头魔数判定真实图片类型，不信扩展名与客户端 content-type */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  const b = bytes
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { ext: 'png', mime: 'image/png' }
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { ext: 'jpeg', mime: 'image/jpeg' }
  }
  // RIFF .... WEBP
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' }
  }
  // GIF89a / GIF87a
  if (
    b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 &&
    b[3] === 0x38 && (b[4] === 0x39 || b[4] === 0x37) && b[5] === 0x61
  ) {
    return { ext: 'gif', mime: 'image/gif' }
  }
  return null
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export interface SavedAvatar {
  id: string
  path: string
  size: number
  sha256: string
  mime: string
}

/** 落盘头像：目录预创建、文件名服务端生成，调用方先完成类型/大小校验与入库 */
export function saveAvatarFile(
  avatarsDir: string,
  id: string,
  bytes: Uint8Array,
  kind: ImageKind,
): string {
  mkdirSync(avatarsDir, { recursive: true })
  const path = join(avatarsDir, `${id}.${kind.ext}`)
  writeFileSync(path, bytes)
  return path
}

/* ---------------------------- 房间工作区纯文本 ---------------------------- */

type TextDocKind = { ext: 'txt' | 'md'; mime: 'text/plain' | 'text/markdown' }

export interface ParsedTextDoc extends TextDocKind {
  /** 去掉 BOM 后的纯文本，直接作为注入分身上下文的内容 */
  text: string
}

/**
 * 按内容判定是否纯文本并抽取正文：出现 NUL 字节、非法 UTF-8 或多余控制字符即拒绝；
 * 通过后按文件名后缀区分 Markdown 与普通文本。
 */
export function parseTextDoc(bytes: Uint8Array, filename: string | undefined): ParsedTextDoc | null {
  if (bytes.length === 0) return null
  for (const b of bytes) {
    if (b === 0) return null
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 && ch !== '\n' && ch !== '\r' && ch !== '\t') return null
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const isMarkdown = /\.(md|markdown)$/i.test(filename ?? '')
  return isMarkdown
    ? { ext: 'md', mime: 'text/markdown', text }
    : { ext: 'txt', mime: 'text/plain', text }
}

/** 落盘工作区文档：按房间分目录，文件名由服务端按文档 id 生成，原文件名只进库 */
export function saveRoomDocFile(
  filesDir: string,
  roomId: string,
  docId: string,
  bytes: Uint8Array,
  ext: 'txt' | 'md' | 'pdf' | 'docx' | 'xlsx',
): string {
  const roomDir = join(filesDir, roomId)
  mkdirSync(roomDir, { recursive: true })
  const path = join(roomDir, `${docId}.${ext}`)
  writeFileSync(path, bytes)
  return path
}
