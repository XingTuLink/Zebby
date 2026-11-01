import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IMAGE_MAX_BYTES } from '@zebby/shared'

/** 扩展名只允许 1-8 位字母数字：调用方已净化，这里再挡一层，避免拼出跨目录路径 */
const SAFE_EXT_RE = /^[a-z0-9]{1,8}$/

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

/* -------------------------------- 语音媒体 -------------------------------- */

/** 语音上传限制：浏览器录音约 32–128kbps，10MB 对应十几分钟量级 */
export const AUDIO_MAX_BYTES = 10 * 1024 * 1024

type AudioKind = { ext: 'webm' | 'ogg' | 'wav' | 'mp3' | 'm4a'; mime: string }

/**
 * 按文件头魔数判定语音容器：扩展名与客户端 content-type 一律不作为依据。
 * WebM/MP4 容器同时能装视频，这里按「语音上传」用途统一归为语音。
 */
export function sniffAudio(bytes: Uint8Array): AudioKind | null {
  const b = bytes
  // WebM / Matroska：浏览器 MediaRecorder 的默认容器
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    return { ext: 'webm', mime: 'audio/webm' }
  }
  // Ogg：OggS
  if (b.length >= 4 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) {
    return { ext: 'ogg', mime: 'audio/ogg' }
  }
  // WAV：RIFF....WAVE
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x41 && b[10] === 0x56 && b[11] === 0x45
  ) {
    return { ext: 'wav', mime: 'audio/wav' }
  }
  // MP3：ID3 标签或帧同步
  if (b.length >= 3 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    return { ext: 'mp3', mime: 'audio/mpeg' }
  }
  if (b.length >= 2 && b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) {
    return { ext: 'mp3', mime: 'audio/mpeg' }
  }
  // MP4 家族：Safari 的 MediaRecorder 输出 audio/mp4
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    return { ext: 'm4a', mime: 'audio/mp4' }
  }
  return null
}

/* -------------------------------- 视频媒体 -------------------------------- */

/**
 * 视频上传限制：模型只看少量关键帧/片段，超大文件没有必要；
 * 64MB 足够覆盖手机短视频与常见演示片段。
 */
export const VIDEO_MAX_BYTES = 64 * 1024 * 1024

type VideoKind = { ext: 'mp4' | 'webm' | 'mov'; mime: string }

/** 在字节流里找 ASCII 标记，返回首次出现的下标 */
function indexOfAscii(bytes: Uint8Array, text: string, from = 0): number {
  const needle = [...text].map((ch) => ch.charCodeAt(0))
  for (let i = from; i <= bytes.length - needle.length; i++) {
    let hit = true
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) {
        hit = false
        break
      }
    }
    if (hit) return i
  }
  return -1
}

/**
 * 按容器结构判定视频，避免把「语音上传」里的 m4a/webm 误判成视频：
 * - MP4/MOV：扫 hdlr box，handler_type 为 vide 才算视频（soun 是纯音频）；
 * - WebM/Matroska：出现视频编解码器 ID（V_VP8/V_VP9/V_AV1/V_MPEG4）才算视频。
 */
export function sniffVideo(bytes: Uint8Array): VideoKind | null {
  const b = bytes
  // MP4 家族：ftyp 在偏移 4
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    // hdlr box：4 字节长度 + 'hdlr' + 4 版本/标志 + 4 pre_defined + 4 handler_type
    for (let i = indexOfAscii(b, 'hdlr'); i >= 0; i = indexOfAscii(b, 'hdlr', i + 1)) {
      if (i + 16 > b.length) continue
      if (indexOfAscii(b, 'vide', i + 12) === i + 12) {
        // brand qt  → .mov；其余按 .mp4
        const brand = String.fromCharCode(...b.slice(8, 12))
        return brand === 'qt  ' ? { ext: 'mov', mime: 'video/quicktime' } : { ext: 'mp4', mime: 'video/mp4' }
      }
    }
    return null
  }
  // WebM / Matroska
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    const codecs = ['V_VP8', 'V_VP9', 'V_AV1', 'V_MPEG4']
    return codecs.some((codec) => indexOfAscii(b, codec) >= 0)
      ? { ext: 'webm', mime: 'video/webm' }
      : null
  }
  return null
}

/** 落盘语音：按房间分目录，文件名由服务端生成，原始文件名只进库 */
export function saveMediaFile(
  filesDir: string,
  roomId: string,
  assetId: string,
  bytes: Uint8Array,
  ext: string,
): string {
  const safeExt = SAFE_EXT_RE.test(ext) ? ext : 'bin'
  const roomDir = join(filesDir, roomId)
  mkdirSync(roomDir, { recursive: true })
  const path = join(roomDir, `${assetId}.${safeExt}`)
  writeFileSync(path, bytes)
  return path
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

/* ------------------------------ 房间工作区文档 ------------------------------ */

/** 落盘工作区文档：按房间分目录，文件名由服务端按文档 id 生成，原文件名只进库 */
export function saveRoomDocFile(
  filesDir: string,
  roomId: string,
  docId: string,
  bytes: Uint8Array,
  ext: string,
): string {
  const safeExt = SAFE_EXT_RE.test(ext) ? ext : 'bin'
  const roomDir = join(filesDir, roomId)
  mkdirSync(roomDir, { recursive: true })
  const path = join(roomDir, `${docId}.${safeExt}`)
  writeFileSync(path, bytes)
  return path
}
