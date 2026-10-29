import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { unzipSync } from 'fflate'
import {
  SKILL_PACKAGE_BLOCKED_EXTENSIONS,
  SKILL_PACKAGE_MAX_BYTES,
  SKILL_PACKAGE_MAX_FILES,
  SKILL_PACKAGE_MAX_FILE_BYTES,
  type SkillPackageMeta,
} from '@zebby/shared'

/** 导入失败的统一错误键：路由层映射为 400 skill_package_invalid */
const INVALID_KEY = 'skill.packageInvalid'

export class SkillPackageError extends Error {
  constructor(
    message: string,
    readonly messageKey: string = INVALID_KEY,
  ) {
    super(message)
    this.name = 'SkillPackageError'
  }
}

export interface SkillPackageEntry {
  /** 规范化后的相对路径，统一使用 '/' */
  path: string
  bytes: Uint8Array
}

export interface ParsedSkillPackage {
  /** SKILL.md 原文 */
  skillMd: string
  /** 除 SKILL.md 之外的包内文件 */
  entries: SkillPackageEntry[]
  meta: SkillPackageMeta
  /** 原始 zip 字节的 sha256，用于物化缓存判定 */
  hash: string
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50

function fail(message: string): never {
  throw new SkillPackageError(message)
}

function readU16(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > buf.length) return -1
  return buf[offset]! | (buf[offset + 1]! << 8)
}

function readU32(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > buf.length) return -1
  return (buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16)) +
    buf[offset + 3]! * 0x1000000
}

/**
 * 扫描 zip 中央目录，检测 Unix 符号链接项。
 * fflate 只负责解压，不暴露文件模式，因此这里自行读 external attributes：
 * made-by 高字节为 3（Unix）且 mode 高位为 0xA000 即符号链接。
 */
function hasSymlinkEntry(buf: Uint8Array): boolean {
  const minIndex = Math.max(0, buf.length - 22 - 65535)
  let eocd = -1
  for (let i = buf.length - 22; i >= minIndex; i -= 1) {
    if (readU32(buf, i) === EOCD_SIGNATURE) {
      eocd = i
      break
    }
  }
  if (eocd < 0) fail('zip 缺少中央目录结尾记录')
  const count = readU16(buf, eocd + 10)
  const offset = readU32(buf, eocd + 16)
  if (count < 0 || offset < 0) fail('zip 中央目录头损坏')
  let cursor = offset
  for (let i = 0; i < count; i += 1) {
    if (readU32(buf, cursor) !== CENTRAL_SIGNATURE) fail('zip 中央目录项损坏')
    const madeBy = readU16(buf, cursor + 4)
    const attrs = readU32(buf, cursor + 38)
    if ((madeBy >> 8) === 3 && (((attrs >>> 16) & 0xf000) === 0xa000)) return true
    const nameLen = readU16(buf, cursor + 28)
    const extraLen = readU16(buf, cursor + 30)
    const commentLen = readU16(buf, cursor + 32)
    if (nameLen < 0 || extraLen < 0 || commentLen < 0) fail('zip 中央目录项损坏')
    cursor += 46 + nameLen + extraLen + commentLen
  }
  return false
}

/** 拒绝绝对路径、盘符、`..` 与控制字符；`./` 这类空段直接丢弃 */
function normalizeEntryPath(raw: string): string {
  const unified = raw.replace(/\\/g, '/')
  if (/[\u0000-\u001f]/.test(unified)) fail(`路径含控制字符：${raw}`)
  if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) {
    fail(`不允许绝对路径：${raw}`)
  }
  const segments = unified.split('/')
  if (segments.some((segment) => segment === '..')) fail(`不允许上跳路径：${raw}`)
  const clean = segments.filter((segment) => segment !== '' && segment !== '.')
  if (clean.length === 0) fail(`空文件路径：${raw}`)
  return clean.join('/')
}

function extensionOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot < 0 ? '' : path.slice(dot + 1).toLowerCase()
}

/** 由包内脚本扩展名推导需要的运行时 */
function detectRuntimes(paths: string[]): string[] {
  const runtimes = new Set<string>()
  for (const path of paths) {
    const ext = extensionOf(path)
    if (ext === 'py') runtimes.add('python')
    else if (ext === 'js' || ext === 'ts') runtimes.add('node')
  }
  return [...runtimes].sort()
}

/** 取文本内容按 UTF-8 解码；BOM 去掉，避免正文首字符异常 */
function decodeText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
}

/** 定位 SKILL.md：根目录优先，否则取路径最短者（同长按字典序） */
function locateSkillMd(paths: string[]): string {
  const candidates = paths.filter((path) => /^skill\.md$/i.test(path.split('/').pop() ?? ''))
  if (candidates.length === 0) fail('包内找不到 SKILL.md')
  if (candidates.includes('SKILL.md')) return 'SKILL.md'
  return [...candidates].sort(
    (a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1),
  )[0]!
}

/**
 * 校验并解析技能包：
 * 大小/数量/单文件上限、路径穿越、可执行扩展名、符号链接逐项拒绝。
 * 解压用 fflate，符号链接靠自行解析中央目录。
 */
export function parseSkillPackage(zip: Uint8Array): ParsedSkillPackage {
  if (zip.length === 0) fail('空文件')
  if (zip.length > SKILL_PACKAGE_MAX_BYTES) fail('技能包超过 20 MB')
  if (zip[0] !== 0x50 || zip[1] !== 0x4b || zip[2] !== 0x03 || zip[3] !== 0x04) {
    fail('不是合法的 zip 文件')
  }
  if (hasSymlinkEntry(zip)) fail('zip 内含符号链接')

  let raw: Record<string, Uint8Array>
  try {
    raw = unzipSync(zip)
  } catch {
    fail('zip 解压失败')
  }
  const files = Object.entries(raw).filter(([path]) => !path.endsWith('/'))
  if (files.length === 0) fail('技能包为空')
  if (files.length > SKILL_PACKAGE_MAX_FILES) fail(`技能包内文件数超过 ${SKILL_PACKAGE_MAX_FILES}`)

  const entries: SkillPackageEntry[] = []
  const seen = new Set<string>()
  for (const [rawPath, bytes] of files) {
    const path = normalizeEntryPath(rawPath)
    if (seen.has(path)) fail(`包内存在重复路径：${path}`)
    seen.add(path)
    if (bytes.length > SKILL_PACKAGE_MAX_FILE_BYTES) fail(`单文件超过 10 MB：${path}`)
    const ext = extensionOf(path)
    if ((SKILL_PACKAGE_BLOCKED_EXTENSIONS as readonly string[]).includes(ext)) {
      fail(`不允许的可执行文件：${path}`)
    }
    entries.push({ path, bytes })
  }

  const skillMdPath = locateSkillMd(entries.map((entry) => entry.path))
  const skillMdEntry = entries.find((entry) => entry.path === skillMdPath)!
  const rest = entries.filter((entry) => entry.path !== skillMdPath)
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes.length, 0)

  return {
    skillMd: decodeText(skillMdEntry.bytes),
    entries: rest,
    meta: {
      files: rest.length,
      bytes,
      runtimes: detectRuntimes(rest.map((entry) => entry.path)),
    },
    hash: createHash('sha256').update(zip).digest('hex'),
  }
}

/** 把已校验的条目写入目标目录；路径已规范化，调用方负责先清理旧目录 */
export function writeSkillPackage(dir: string, entries: SkillPackageEntry[]): void {
  mkdirSync(dir, { recursive: true })
  for (const entry of entries) {
    const target = `${dir}/${entry.path}`
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, entry.bytes)
  }
}
