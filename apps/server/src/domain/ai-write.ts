import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  AI_WRITE_CONTENT_MAX,
  AI_WRITE_DIR_MAX,
  AI_WRITE_FILE_MAX,
  ROOM_DOC_MAX_BYTES,
  ROOM_DOC_MAX_BYTES_BINARY,
  ROOM_DOC_MAX_COUNT,
  ROOM_DOC_TITLE_MAX,
  XLSX_MIME,
  type RoomDocMime,
} from '@zebby/shared'
import type { Repositories, RoomDocRow, RoomRow } from '@zebby/db'
import { sha256Hex } from '../assets.js'
import { indexRoomDoc } from './doc-index.js'

/**
 * AI 写作的落盘边界：只允许房间目录下的一级子目录 + 固定扩展名的文本产物，
 * 且解析后的真实路径仍须位于该房间目录内（防符号链接逃逸）。
 */
export type AiWriteError =
  | 'invalid_target'
  | 'path_escape'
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

/** 允许 AI 生成的文本产物：Markdown 文档、自包含 HTML 报告、CSV 数据 */
const AI_WRITE_TYPES: Record<string, { mime: RoomDocMime; kind: string }> = {
  md: { mime: 'text/markdown', kind: 'doc/md' },
  html: { mime: 'text/html', kind: 'doc/html' },
  csv: { mime: 'text/csv', kind: 'doc/csv' },
}

/**
 * 工具产物额外允许的类型：脚本写出的文本与表格修订版。
 * 这些扩展名不能由 AI 写作直接产生，只经内置工具落盘。
 */
const ARTIFACT_TYPES: Record<string, { mime: RoomDocMime; kind: string }> = {
  ...AI_WRITE_TYPES,
  json: { mime: 'application/json', kind: 'doc/json' },
  txt: { mime: 'text/plain', kind: 'doc/txt' },
  xlsx: { mime: XLSX_MIME, kind: 'doc/xlsx' },
}

/** 按扩展名解析产物类型；不支持的扩展名返回 null */
export function aiWriteTypeOf(file: string): { mime: RoomDocMime; kind: string } | null {
  const dot = file.lastIndexOf('.')
  if (dot <= 0) return null
  return AI_WRITE_TYPES[file.slice(dot + 1).toLowerCase()] ?? null
}

/** 按扩展名解析任何可登记产物的类型（含工具产物）；不支持的扩展名返回 null */
export function artifactTypeOf(file: string): { mime: RoomDocMime; kind: string } | null {
  const dot = file.lastIndexOf('.')
  if (dot <= 0) return null
  return ARTIFACT_TYPES[file.slice(dot + 1).toLowerCase()] ?? null
}

/** 去掉扩展名后的展示名 */
export function aiWriteStem(file: string): string {
  const dot = file.lastIndexOf('.')
  return dot > 0 ? file.slice(0, dot) : file
}

/**
 * 模型常把产物包在代码围栏里、并在前面加一段聊天口吻的说明。
 * 落盘前按产物类型提取真正的正文，避免把围栏和开场白写进文件。
 */
export function normalizeAiWriteContent(file: string, content: string): string {
  const mime = aiWriteTypeOf(file)?.mime
  if (mime === 'text/html') {
    const fenced = /```(?:html)?[ \t]*\r?\n([\s\S]*?)```/i.exec(content)
    if (fenced && /<(?:!doctype\s+html|html)\b/i.test(fenced[1]!)) return fenced[1]!.trim()
    const start = content.search(/<!doctype\s+html|<html\b/i)
    return start >= 0 ? content.slice(start).trim() : content
  }
  if (mime === 'text/csv') {
    const fenced = /```(?:csv)?[ \t]*\r?\n([\s\S]*?)```/i.exec(content)
    if (fenced) return fenced[1]!.trim()
  }
  return content
}

/** 单个目录名/文件名合法性：非空、限长、无非法字符、不以点或空格结尾 */
export function isValidAiWriteName(name: string, max: number): boolean {
  if (!name || name !== name.trim() || name.length > max) return false
  if (name === '.' || name === '..') return false
  if (INVALID_NAME_CHARS.test(name)) return false
  if (/[. ]$/.test(name)) return false
  if (RESERVED_NAME.test(name)) return false
  return true
}

/** 文件名额外要求：主名非空且扩展名属于允许的文本产物类型 */
export function isValidAiWriteFileName(file: string): boolean {
  if (!isValidAiWriteName(file, AI_WRITE_FILE_MAX)) return false
  if (!aiWriteTypeOf(file)) return false
  const stem = aiWriteStem(file)
  if (RESERVED_NAME.test(stem)) return false
  return stem.trim().length > 0
}

/** 工具产物文件名：同上，但扩展名集合更宽（另含 json/txt/xlsx） */
export function isValidArtifactFileName(file: string): boolean {
  if (!isValidAiWriteName(file, AI_WRITE_FILE_MAX)) return false
  if (!artifactTypeOf(file)) return false
  const stem = aiWriteStem(file)
  if (RESERVED_NAME.test(stem)) return false
  return stem.trim().length > 0
}

/**
 * 解析目标路径并确保目录存在：
 * 一级子目录解析后其父目录必须仍是房间根目录，真实路径前缀再做一次校验。
 * 同名文件允许覆写；但目标若已存在，必须是普通文件（符号链接、目录一律拒绝）。
 */
export function prepareAiWritePath(
  filesDir: string,
  roomId: string,
  dir: string,
  file: string,
): { ok: true; path: string } | { ok: false; error: 'path_escape' } {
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
    if (existsSync(target) && !lstatSync(target).isFile()) {
      return { ok: false, error: 'path_escape' }
    }
    return { ok: true, path: target }
  } catch {
    return { ok: false, error: 'path_escape' }
  }
}

/** 同名产物最多尝试的序号，超过视为文件名不可用 */
const UNIQUE_NAME_TRIES = 100

export type ArtifactTarget =
  | { ok: true; path: string; file: string; reused: boolean }
  | { ok: false; error: 'path_escape' | 'name_exhausted' }

/**
 * 解析产物目标路径：同名且内容一致时复用已有文件（重复调用不产生副本），
 * 同名但内容不同时自动加序号（需求清单.xlsx → 需求清单(1).xlsx），不覆盖既有文件。
 */
export function resolveArtifactTarget(
  filesDir: string,
  roomId: string,
  dir: string,
  file: string,
  bytes: Uint8Array,
): ArtifactTarget {
  const first = prepareAiWritePath(filesDir, roomId, dir, file)
  if (!first.ok) return first
  if (!existsSync(first.path)) return { ...first, file, reused: false }
  if (sameFileBytes(first.path, bytes)) return { ...first, file, reused: true }

  const dot = file.lastIndexOf('.')
  const stem = dot > 0 ? file.slice(0, dot) : file
  const ext = dot > 0 ? file.slice(dot) : ''
  for (let index = 1; index <= UNIQUE_NAME_TRIES; index += 1) {
    const candidate = `${stem}(${index})${ext}`
    if (!isValidArtifactFileName(candidate)) return { ok: false, error: 'name_exhausted' }
    const prepared = prepareAiWritePath(filesDir, roomId, dir, candidate)
    if (!prepared.ok) return prepared
    if (!existsSync(prepared.path)) return { ...prepared, file: candidate, reused: false }
    if (sameFileBytes(prepared.path, bytes)) return { ...prepared, file: candidate, reused: true }
  }
  return { ok: false, error: 'name_exhausted' }
}

function sameFileBytes(path: string, bytes: Uint8Array): boolean {
  try {
    return readFileSync(path).equals(Buffer.from(bytes))
  } catch {
    return false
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

/** 产物落盘入参：文本产物可只给 text，二进制产物必须给 bytes */
export interface PersistArtifactInput {
  dir: string
  file: string
  title?: string
  /** 原件字节；文本产物缺省时由 text 编码生成 */
  bytes?: Uint8Array
  /** 入库供检索的抽取正文；二进制产物可为空串 */
  text?: string
  uploaderId: string
  /** 文本产物写入前是否按类型去除代码围栏/开场白（AI 写作需要，脚本产物不需要） */
  normalize?: boolean
}

/**
 * 统一种子：任何工作区产物（AI 写作、脚本输出、表格修订版）都从这里落盘。
 * 负责路径校验、同名覆盖、字节与抽取正文入库、切块索引；不负责广播。
 */
export function persistArtifact(
  repos: Repositories,
  filesDir: string,
  room: RoomRow,
  input: PersistArtifactInput,
): AiWriteResult {
  if (!isValidAiWriteName(input.dir, AI_WRITE_DIR_MAX)) {
    return { ok: false, error: 'invalid_target' }
  }
  if (!isValidArtifactFileName(input.file)) {
    return { ok: false, error: 'invalid_target' }
  }
  const type = artifactTypeOf(input.file)!
  const rawText = input.text ?? ''
  const text = input.normalize ? normalizeAiWriteContent(input.file, rawText.trim()) : rawText
  const bytes = input.bytes ? Buffer.from(input.bytes) : Buffer.from(text, 'utf8')
  if (bytes.length === 0) return { ok: false, error: 'empty_content' }
  const maxBytes = type.mime === XLSX_MIME ? ROOM_DOC_MAX_BYTES_BINARY : ROOM_DOC_MAX_BYTES
  if (bytes.length > maxBytes) return { ok: false, error: 'content_too_large' }

  const prepared = prepareAiWritePath(filesDir, room.id, input.dir, input.file)
  if (!prepared.ok) return prepared

  // 同名覆盖：按磁盘路径复用既有资产与文档，保持文档 id、置顶状态与创建时间
  const existingAsset = repos.fileAssets.findByPath(prepared.path)
  const existingDoc = existingAsset ? repos.roomDocs.getByAssetId(existingAsset.id) : null
  if (!existingDoc && repos.roomDocs.countByRoom(room.id) >= ROOM_DOC_MAX_COUNT) {
    return { ok: false, error: 'doc_limit' }
  }

  try {
    writeFileSync(prepared.path, bytes)
  } catch {
    return { ok: false, error: 'write_failed' }
  }

  const title = (input.title?.trim() || aiWriteStem(input.file)).slice(0, ROOM_DOC_TITLE_MAX)
  const size = bytes.length
  const sha256 = sha256Hex(bytes)
  const asset = existingAsset
    ? repos.fileAssets.updateMeta(existingAsset.id, { kind: type.kind, size, sha256 })
    : repos.fileAssets.create({
        workspaceId: room.workspaceId,
        roomId: room.id,
        path: prepared.path,
        kind: type.kind,
        size,
        sha256,
      })
  const doc = existingDoc
    ? repos.roomDocs.patch(existingDoc.id, {
        title,
        mime: type.mime,
        text,
        uploaderId: input.uploaderId,
      })
    : repos.roomDocs.create({
        id: asset!.id,
        roomId: room.id,
        assetId: asset!.id,
        title,
        mime: type.mime,
        text,
        uploaderId: input.uploaderId,
      })
  indexRoomDoc(repos, doc!)
  return { ok: true, doc: doc!, path: prepared.path }
}

/** 落库 + 落盘 + 切块索引；不负责广播，调用方按需发 workspace.updated */
export function persistAiDocument(
  repos: Repositories,
  filesDir: string,
  room: RoomRow,
  input: { dir: string; file: string; title?: string; content: string; uploaderId: string },
): AiWriteResult {
  if (!isValidAiWriteFileName(input.file)) {
    return { ok: false, error: 'invalid_target' }
  }
  const content = normalizeAiWriteContent(input.file, input.content.trim())
  if (!content) return { ok: false, error: 'empty_content' }
  if (content.length > AI_WRITE_CONTENT_MAX) {
    return { ok: false, error: 'content_too_large' }
  }
  return persistArtifact(repos, filesDir, room, {
    dir: input.dir,
    file: input.file,
    title: input.title,
    text: content,
    uploaderId: input.uploaderId,
  })
}
