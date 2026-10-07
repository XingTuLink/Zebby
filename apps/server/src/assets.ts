import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 头像上传限制：前端已裁剪压缩到 256px，服务端再兜底限制大小与真实类型 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024

type ImageKind = { ext: 'png' | 'jpeg' | 'webp'; mime: string }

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
