import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import mammoth from 'mammoth'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

export const PDF_MIME = 'application/pdf'
export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export type BinaryDocKind = 'pdf' | 'docx' | 'xlsx'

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

/**
 * 按魔数嗅探二进制文档：PDF 认 %PDF- 文件头；
 * DOCX/XLSX 都是 ZIP 容器，必须同时满足 PK 头与对应后缀，避免互相误判。
 */
export function sniffBinaryDoc(
  bytes: Uint8Array,
  filename: string | undefined,
): BinaryDocKind | null {
  if (hasPrefix(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'
  const isZip = hasPrefix(bytes, [0x50, 0x4b, 0x03, 0x04])
  if (isZip && /\.docx$/i.test(filename ?? '')) return 'docx'
  if (isZip && /\.xlsx$/i.test(filename ?? '')) return 'xlsx'
  return null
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
