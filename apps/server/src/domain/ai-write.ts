import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  AI_WRITE_CONTENT_MAX,
  AI_WRITE_DIR_MAX,
  AI_WRITE_FILE_MAX,
  ROOM_DOC_MAX_BYTES,
  ROOM_DOC_MAX_COUNT,
  ROOM_DOC_TITLE_MAX,
} from '@zebby/shared'
import type { Repositories, RoomDocRow, RoomRow } from '@zebby/db'
import { sha256Hex } from '../assets.js'
import { indexRoomDoc } from './doc-index.js'

/**
 * AI 写作的落盘边界：只允许房间目录下的一级子目录 + 固定 .md 文件名，
 * 且解析后的真实路径仍须位于该房间目录内（防符号链接逃逸）。
 */
export type AiWriteError =
  | 'invalid_target'
  | 'path_escape'
  | 'file_exists'
  | 'empty_content'
  | 'content_too_large'
  | 'doc_limit'
  | 'write_failed'

export type AiWriteResult =
  | { ok: true; doc: RoomDocRow; path: string }
  | { ok: false; error: AiWriteError }

/** 路径分隔符、盘符、通配符与控制字符一律拒绝 */
const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/
/** 同一字符集的全量替换版本，用于把标题清洗成目录名 */
const INVALID_NAME_CHARS_ALL = /[<>:"/\\|?*\u0000-\u001f\u007f]/g
/** Windows 设备保留名：目录名与文件主名都不得命中 */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** 单个目录名/文件名合法性：非空、限长、无非法字符、不以点或空格结尾 */
export function isValidAiWriteName(name: string, max: number): boolean {
  if (!name || name !== name.trim() || name.length > max) return false
  if (name === '.' || name === '..') return false
  if (INVALID_NAME_CHARS.test(name)) return false
  if (/[. ]$/.test(name)) return false
  if (RESERVED_NAME.test(name)) return false
  return true
}

/** 文件名额外要求：主名非空且扩展名固定 .md */
export function isValidAiWriteFileName(file: string): boolean {
  if (!isValidAiWriteName(file, AI_WRITE_FILE_MAX)) return false
  if (!/\.md$/i.test(file)) return false
  const stem = file.slice(0, -3)
  if (RESERVED_NAME.test(stem)) return false
  return stem.trim().length > 0
}

/**
 * 解析目标路径并确保目录存在：
 * 一级子目录解析后其父目录必须仍是房间根目录，真实路径前缀再做一次校验。
 */
export function prepareAiWritePath(
  filesDir: string,
  roomId: string,
  dir: string,
  file: string,
): { ok: true; path: string } | { ok: false; error: 'path_escape' | 'file_exists' } {
  const roomRoot = resolve(filesDir, roomId)
  try {
    mkdirSync(roomRoot, { recursive: true })
  } catch {
    return { ok: false, error: 'path_escape' }
  }
  const dirPath = resolve(roomRoot, dir)
  if (dirname(dirPath) !== roomRoot) return { ok: false, error: 'path_escape' }

  try {
    mkdirSync(dirPath, { recursive: true })
  } catch {
    return { ok: false, error: 'path_escape' }
  }
  let isDir = false
  try {
    isDir = statSync(dirPath).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) return { ok: false, error: 'path_escape' }

  // 目录可能是符号链接：真实路径的父级必须仍是房间根目录
  try {
    const realRoot = realpathSync(roomRoot)
    const realDir = realpathSync(dirPath)
    if (dirname(realDir) !== realRoot) return { ok: false, error: 'path_escape' }
    const target = join(realDir, file)
    if (existsSync(target)) return { ok: false, error: 'file_exists' }
    return { ok: true, path: target }
  } catch {
    return { ok: false, error: 'path_escape' }
  }
}

export function sanitizeAiWriteSegment(input: string, max: number): string {
  const cleaned = input
    .replace(INVALID_NAME_CHARS_ALL, '-')
    .replace(/[\s.]+$/g, '')
    .trim()
    .slice(0, max)
  if (!cleaned || cleaned === '.' || cleaned === '..' || RESERVED_NAME.test(cleaned)) return ''
  return cleaned
}

/** 真人指令写作未指定目标时，按标题推导目录名与文件名 */
export function deriveAiWriteTarget(
  title: string,
): { dir: string; file: string; title: string } | null {
  const normalized = title.replace(/\s+/g, ' ').trim().slice(0, ROOM_DOC_TITLE_MAX)
  if (!normalized) return null
  const dir = sanitizeAiWriteSegment(normalized, AI_WRITE_DIR_MAX)
  const stem = sanitizeAiWriteSegment(normalized, AI_WRITE_FILE_MAX - 3)
  if (!dir || !stem) return null
  return { dir, file: `${stem}.md`, title: normalized }
}

/** 落库 + 落盘 + 切块索引；不负责广播，调用方按需发 workspace.updated */
export function persistAiDocument(
  repos: Repositories,
  filesDir: string,
  room: RoomRow,
  input: { dir: string; file: string; title?: string; content: string; uploaderId: string },
): AiWriteResult {
  if (!isValidAiWriteName(input.dir, AI_WRITE_DIR_MAX)) {
    return { ok: false, error: 'invalid_target' }
  }
  if (!isValidAiWriteFileName(input.file)) {
    return { ok: false, error: 'invalid_target' }
  }
  const content = input.content.trim()
  if (!content) return { ok: false, error: 'empty_content' }
  if (content.length > AI_WRITE_CONTENT_MAX) {
    return { ok: false, error: 'content_too_large' }
  }
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.length > ROOM_DOC_MAX_BYTES) {
    return { ok: false, error: 'content_too_large' }
  }
  if (repos.roomDocs.countByRoom(room.id) >= ROOM_DOC_MAX_COUNT) {
    return { ok: false, error: 'doc_limit' }
  }

  const prepared = prepareAiWritePath(filesDir, room.id, input.dir, input.file)
  if (!prepared.ok) return prepared

  try {
    writeFileSync(prepared.path, bytes)
  } catch {
    return { ok: false, error: 'write_failed' }
  }

  const title = (input.title?.trim() || input.file.replace(/\.md$/i, '')).slice(
    0,
    ROOM_DOC_TITLE_MAX,
  )
  const asset = repos.fileAssets.create({
    workspaceId: room.workspaceId,
    roomId: room.id,
    path: prepared.path,
    kind: 'doc/md',
    size: bytes.length,
    sha256: sha256Hex(bytes),
  })
  const doc = repos.roomDocs.create({
    id: asset.id,
    roomId: room.id,
    assetId: asset.id,
    title,
    mime: 'text/markdown',
    text: content,
    uploaderId: input.uploaderId,
  })
  indexRoomDoc(repos, doc)
  return { ok: true, doc, path: prepared.path }
}
