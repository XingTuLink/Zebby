import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import mammoth from 'mammoth'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import {
  ROOM_DOC_MAX_BYTES,
  ROOM_DOC_MAX_BYTES_BINARY,
  XLSX_MIME,
  type RoomDocMime,
} from '@zebby/shared'
import { extractXlsxText, readXlsx } from './xlsx.js'

export const PDF_MIME = 'application/pdf'
export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** PDF 正文中一段连续字符所属的物理页码区间，start 含、end 不含 */
export interface PageRange {
  pageNo: number
  start: number
  end: number
}

/** 解析到内容但无法得到正文：扫描件（无文本层）或空文档 */
export class EmptyDocumentError extends Error {
  constructor(readonly kind: 'pdf_scanned' | 'pdf_empty' | 'docx_empty') {
    super(`document has no extractable text: ${kind}`)
    this.name = 'EmptyDocumentError'
  }
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false
  return prefix.every((b, i) => bytes[i] === b)
}

/** ZIP 容器头：DOCX/XLSX 都必须同时满足 PK 头与对应后缀，避免互相误判 */
function hasZipHeader(bytes: Uint8Array): boolean {
  return hasPrefix(bytes, [0x50, 0x4b, 0x03, 0x04])
}

/** pdfjs 的标准字体目录：缺省会打印一条警告，文本抽取本身不依赖它 */
function standardFontDataUrl(): string | undefined {
  try {
    const require = createRequire(import.meta.url)
    return join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/'
  } catch {
    return undefined
  }
}

/**
 * 抽取 PDF 正文并记录每页的字符区间。
 * 逐页取文本层后按页拼接，页码即物理页序；没有文本层（扫描件）抛 EmptyDocumentError。
 */
export async function parsePdf(
  bytes: Uint8Array,
): Promise<{ text: string; pageMap: PageRange[] }> {
  const pdf = await getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: standardFontDataUrl(),
    isEvalSupported: false,
  }).promise
  try {
    const pages: string[] = []
    for (let no = 1; no <= pdf.numPages; no += 1) {
      const page = await pdf.getPage(no)
      try {
        const content = await page.getTextContent()
        let body = ''
        for (const item of content.items) {
          if (!('str' in item)) continue
          body += item.str
          if (item.hasEOL) body += '\n'
        }
        pages.push(body.trim())
      } finally {
        page.cleanup()
      }
    }

    const pieces: string[] = []
    const pageMap: PageRange[] = []
    let cursor = 0
    for (let i = 0; i < pages.length; i += 1) {
      const body = pages[i] ?? ''
      if (body.length === 0) continue
      if (pieces.length > 0) {
        pieces.push('\n\n')
        cursor += 2
      }
      const start = cursor
      pieces.push(body)
      cursor += body.length
      pageMap.push({ pageNo: i + 1, start, end: cursor })
    }

    const text = pieces.join('')
    if (text.trim().length === 0) {
      throw new EmptyDocumentError(pdf.numPages > 0 ? 'pdf_scanned' : 'pdf_empty')
    }
    return { text, pageMap }
  } finally {
    await pdf.destroy()
  }
}

/** 抽取 DOCX 正文：mammoth 转 Markdown，随后交给 Markdown 切块 */
export async function parseDocx(bytes: Uint8Array): Promise<{ text: string }> {
  const result = await mammoth.convertToMarkdown({ buffer: Buffer.from(bytes) })
  const text = result.value.replace(/\r\n/g, '\n').trim()
  if (text.length === 0) throw new EmptyDocumentError('docx_empty')
  return { text }
}

/** 页码区间 JSON 反序列化：损坏或形状不符一律当作无页码 */
export function parsePageMap(json: string | null): PageRange[] {
  if (!json) return []
  try {
    const raw = JSON.parse(json) as unknown
    if (!Array.isArray(raw)) return []
    return raw.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const item = entry as Record<string, unknown>
      if (
        typeof item.pageNo !== 'number' ||
        typeof item.start !== 'number' ||
        typeof item.end !== 'number'
      ) {
        return []
      }
      return [{ pageNo: item.pageNo, start: item.start, end: item.end }]
    })
  } catch {
    return []
  }
}

/** 字符偏移落在哪一物理页；超出末页区间时归入最后一页 */
export function pageAt(ranges: readonly PageRange[], offset: number): number | null {
  for (const range of ranges) {
    if (offset >= range.start && offset < range.end) return range.pageNo
  }
  const last = ranges[ranges.length - 1]
  return last ? last.pageNo : null
}

/* ------------------------------- 转换器注册表 ------------------------------ */

/**
 * 无法当作纯文本消费：空文件、含 NUL 字节、非法 UTF-8，或出现换行/制表以外的控制字符。
 * 与「解析失败」区分开，调用方据此返回不同的错误键。
 */
export class NotTextDocumentError extends Error {
  constructor() {
    super('document is not plain text')
    this.name = 'NotTextDocumentError'
  }
}

/** 一次转换的结果：正文、磁盘扩展名、规范化 MIME 与入库状态 */
export interface ConvertedDoc {
  /** 磁盘扩展名（已净化），下载时据此还原文件名后缀 */
  ext: string
  mime: RoomDocMime
  text: string
  status: 'ready' | 'failed'
  /** 仅 PDF 提供：正文偏移到物理页码的区间映射 */
  pageMap?: string | null
}

export interface DocConverter {
  id: string
  maxBytes: number
  sniff(bytes: Uint8Array, filename?: string): boolean
  convert(bytes: Uint8Array, filename?: string): Promise<ConvertedDoc>
}

const DOC_EXT_RE = /^[a-z0-9]{1,8}$/

/**
 * 从原文件名取磁盘扩展名：只接受 1-8 位字母数字，不匹配回落 fallback。
 * 磁盘文件名由服务端拼接生成，扩展名必须净化，否则可造成路径穿越。
 */
export function safeDocExt(filename: string | undefined, fallback = 'txt'): string {
  const dot = filename ? filename.lastIndexOf('.') : -1
  if (dot <= 0 || !filename) return fallback
  const ext = filename.slice(dot + 1).toLowerCase()
  return DOC_EXT_RE.test(ext) ? ext : fallback
}

/** 纯文本族的 MIME 提示：未列出的扩展名一律 text/plain，磁盘上仍保留原扩展名 */
const TEXT_MIME_BY_EXT: Record<string, RoomDocMime> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  htm: 'text/html',
  txt: 'text/plain',
}

/**
 * 按内容判定纯文本并解码，不依赖扩展名，
 * 因此脚本、配置、日志等文本文件无需逐个登记解析器。
 */
function decodePlainText(bytes: Uint8Array): string | null {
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
  return text
}

const pdfConverter: DocConverter = {
  id: 'pdf',
  maxBytes: ROOM_DOC_MAX_BYTES_BINARY,
  sniff: (bytes) => hasPrefix(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]),
  async convert(bytes) {
    try {
      const parsed = await parsePdf(bytes)
      return {
        ext: 'pdf',
        mime: PDF_MIME,
        text: parsed.text,
        status: 'ready',
        pageMap: JSON.stringify(parsed.pageMap),
      }
    } catch (err) {
      // 扫描件没有文本层：保留原件但标记失败，避免被当作可用背景注入
      if (err instanceof EmptyDocumentError) {
        return { ext: 'pdf', mime: PDF_MIME, text: '', status: 'failed', pageMap: null }
      }
      throw err
    }
  },
}

const docxConverter: DocConverter = {
  id: 'docx',
  maxBytes: ROOM_DOC_MAX_BYTES_BINARY,
  sniff: (bytes, filename) => hasZipHeader(bytes) && /\.docx$/i.test(filename ?? ''),
  async convert(bytes) {
    try {
      const parsed = await parseDocx(bytes)
      return { ext: 'docx', mime: DOCX_MIME, text: parsed.text, status: 'ready' }
    } catch (err) {
      if (err instanceof EmptyDocumentError) {
        return { ext: 'docx', mime: DOCX_MIME, text: '', status: 'failed' }
      }
      throw err
    }
  },
}

const xlsxConverter: DocConverter = {
  id: 'xlsx',
  maxBytes: ROOM_DOC_MAX_BYTES_BINARY,
  sniff: (bytes, filename) => hasZipHeader(bytes) && /\.xlsx$/i.test(filename ?? ''),
  async convert(bytes) {
    // 工作簿原件保留供下载与二次修改，抽取文本只用于检索与注入
    const text = extractXlsxText(await readXlsx(bytes))
    return { ext: 'xlsx', mime: XLSX_MIME, text, status: 'ready' }
  },
}

/** 兜底转换器：未被前三种命中的文件一律按纯文本尝试解码 */
const textConverter: DocConverter = {
  id: 'text',
  maxBytes: ROOM_DOC_MAX_BYTES,
  sniff: () => true,
  async convert(bytes, filename) {
    const text = decodePlainText(bytes)
    if (text === null) throw new NotTextDocumentError()
    const ext = safeDocExt(filename)
    return { ext, mime: TEXT_MIME_BY_EXT[ext] ?? 'text/plain', text, status: 'ready' }
  },
}

/** 按顺序匹配：二进制格式在前，纯文本兜底在最后 */
const DOC_CONVERTERS: readonly DocConverter[] = [
  pdfConverter,
  docxConverter,
  xlsxConverter,
  textConverter,
]

/** 为一次上传挑选转换器；纯文本兜底保证一定有返回值 */
export function pickConverter(bytes: Uint8Array, filename?: string): DocConverter {
  for (const converter of DOC_CONVERTERS) {
    if (converter.sniff(bytes, filename)) return converter
  }
  return textConverter
}
