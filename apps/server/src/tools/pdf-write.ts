import { existsSync } from 'node:fs'
import * as fontkit from 'fontkit'
import PDFDocument from 'pdfkit'
import type { Repositories, RoomRow } from '@zebby/db'
import { artifactTypeOf, persistArtifact, resolveArtifactTarget } from '../domain/ai-write.js'
import { parseInline } from './markdown-inline.js'
import {
  ARTIFACT_DIR,
  builtinError,
  type BuiltinToolContext,
  type BuiltinToolResult,
} from './common.js'

const MAX_CONTENT_CHARS = 80_000

function stringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

interface FontCandidate {
  path: string
  /** TTC 字体集合里要选的那一款的 PostScript 名；纯 TTF/OTF 留空 */
  postscript?: string
  name: string
}

/** 中文字体候选：Linux 服务器/容器优先，Windows/macOS 作为本地开发兜底。
 *  注意 pdfkit 的 registerFont 第三个参数是 PostScript 名（不是 TTC 索引），
 *  所以 .ttc 必须带上具体的 PostScript 名才能取到中文字形。
 */
const FONT_CANDIDATES: FontCandidate[] = [
  // Linux：Debian/Ubuntu 装 fonts-wqy-microhei（约 5MB，容器里最轻）
  { path: '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc', postscript: 'WenQuanYiMicroHei', name: '文泉驿微米黑' },
  { path: '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', postscript: 'WenQuanYiZenHei', name: '文泉驿正黑' },
  // Linux：fonts-noto-cjk（体积大但字形最全）
  { path: '/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf', name: 'Noto Sans CJK SC' },
  { path: '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', postscript: 'NotoSansCJKsc-Regular', name: 'Noto Sans CJK SC' },
  { path: '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', postscript: 'NotoSansCJKsc-Regular', name: 'Noto Sans CJK SC' },
  // Linux：文泉驿老路径（部分发行版）
  { path: '/usr/share/fonts/truetype/arphic/uming.ttc', postscript: 'AR-PL-UMingCN', name: 'AR PL UMing' },
  // Windows：雅黑（有配套粗体）→ 黑体 → 宋体
  { path: 'C:\\Windows\\Fonts\\msyh.ttc', postscript: 'MicrosoftYaHei', name: 'Microsoft YaHei' },
  { path: 'C:\\Windows\\Fonts\\simhei.ttf', name: 'SimHei' },
  { path: 'C:\\Windows\\Fonts\\msyh.ttf', name: 'Microsoft YaHei' },
  { path: 'C:\\Windows\\Fonts\\msyhbd.ttf', name: 'Microsoft YaHei' },
  { path: 'C:\\Windows\\Fonts\\simsun.ttf', name: 'SimSun' },
  { path: 'C:\\Windows\\Fonts\\simsun.ttc', postscript: 'SimSun', name: 'SimSun' },
  // macOS
  { path: '/System/Library/Fonts/PingFang.ttc', postscript: 'PingFangSC-Regular', name: 'PingFang SC' },
  { path: '/System/Library/Fonts/STHeiti Medium.ttc', postscript: 'STHeitiSC-Medium', name: 'STHeiti' },
  { path: '/Library/Fonts/Songti.ttc', postscript: 'SongtiSC-Regular', name: 'Songti SC' },
]

/** 粗体候选：优先与正文同族的粗体字重 */
const BOLD_FONT_CANDIDATES: FontCandidate[] = [
  { path: '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', postscript: 'NotoSansCJKsc-Bold', name: 'Noto Sans CJK SC Bold' },
  { path: '/usr/share/fonts/opentype/noto/NotoSansCJKsc-Bold.otf', name: 'Noto Sans CJK SC Bold' },
  { path: 'C:\\Windows\\Fonts\\msyhbd.ttc', postscript: 'MicrosoftYaHei-Bold', name: 'Microsoft YaHei Bold' },
  { path: 'C:\\Windows\\Fonts\\msyhbd.ttf', name: 'Microsoft YaHei Bold' },
  { path: '/System/Library/Fonts/PingFang.ttc', postscript: 'PingFangSC-Semibold', name: 'PingFang SC Semibold' },
]

/** 取与正文字体同族的粗体；没有则返回 null（粗体退化为加深色） */
function pickBoldFont(base: { familyName?: string }): fontkit.Font | null {
  for (const candidate of BOLD_FONT_CANDIDATES) {
    if (!existsSync(candidate.path)) continue
    const font = openFont(candidate)
    if (!font) continue
    const family = (font as { familyName?: string }).familyName
    if (family && family === base.familyName) return font
  }
  return null
}

/** 读取 ZEBBY_PDF_FONT：支持「路径」或「路径#PostScript名」两种写法，优先级最高 */
function fontFromEnv(): FontCandidate | null {
  const raw = process.env.ZEBBY_PDF_FONT?.trim()
  if (!raw) return null
  const hashAt = raw.lastIndexOf('#')
  const filePath = hashAt > 0 ? raw.slice(0, hashAt) : raw
  const postscript = hashAt > 0 ? raw.slice(hashAt + 1) : undefined
  if (!existsSync(filePath)) return null
  return { path: filePath, postscript, name: `ZEBBY_PDF_FONT（${filePath}）` }
}

/** 打开候选字体；打不开或不是单字体（TTC 未指定 PostScript 名）时返回 null */
function openFont(candidate: FontCandidate): fontkit.Font | null {
  try {
    const font = candidate.postscript
      ? fontkit.openSync(candidate.path, candidate.postscript)
      : fontkit.openSync(candidate.path)
    if (!font) return null
    if (typeof (font as { createSubset?: unknown }).createSubset !== 'function') return null
    return font as fontkit.Font
  } catch {
    return null
  }
}

/** 选出第一个真正可用的字体，并直接把 fontkit 字体对象交给 pdfkit。
 *  不能退回 Helvetica：pdfkit 的标准字体是通过 `#standard-fonts/*` 子路径懒加载的，
 *  在 Bun 编译出的单文件里这些模块不存在，一旦回退就会报 Cannot find module。
 */
function pickFont(): { font: fontkit.Font | null; label: string | null; warning?: string } {
  const raw = process.env.ZEBBY_PDF_FONT?.trim()
  const envFont = fontFromEnv()
  const envFontObj = envFont ? openFont(envFont) : null
  let warning: string | undefined
  if (raw) {
    if (!envFont) {
      warning = `ZEBBY_PDF_FONT 指向的文件不存在：${raw}`
    } else if (!envFontObj) {
      warning = `ZEBBY_PDF_FONT 指定的字体不可用（TTC 需要写 #PostScript名）：${raw}`
    }
  }
  // 显式指定的字体可用就只用它，不再猜；否则回落到内置候选
  if (envFont && envFontObj) return { font: envFontObj, label: envFont.name, warning }
  for (const candidate of FONT_CANDIDATES) {
    if (!existsSync(candidate.path)) continue
    const font = openFont(candidate)
    if (font) return { font, label: candidate.name, warning }
  }
  return { font: null, label: null, warning }
}

/** 解析 Markdown 为结构化 token 流，便于 pdfkit 顺序绘制 */
interface MdToken {
  type: 'heading' | 'paragraph' | 'bullet' | 'numbered' | 'quote' | 'code' | 'divider' | 'title' | 'table'
  text: string
  level?: number
  /** table 专用：二维单元格文本，首行为表头 */
  rows?: string[][]
}

/** | a | b | → ['a','b'] */
function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

/** 表格分隔行：| --- | :---: | */
function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
}

/** 估算显示宽度：全角字符按 2 个单位计，用于分配表格列宽 */
function visualWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
    width += wide ? 2 : 1
  }
  return width
}

function tokenizeMarkdown(md: string): MdToken[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const tokens: MdToken[] = []
  let inCodeBlock = false
  let codeBuffer: string[] = []

  const flushCode = (): void => {
    if (codeBuffer.length > 0) {
      tokens.push({ type: 'code', text: codeBuffer.join('\n') })
      codeBuffer = []
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? ''
    const line = raw

    if (/^```/.test(line.trimStart())) {
      if (inCodeBlock) {
        flushCode()
        inCodeBlock = false
      } else {
        flushCode()
        inCodeBlock = true
      }
      continue
    }
    if (inCodeBlock) {
      codeBuffer.push(line)
      continue
    }

    if (line.trim() === '') continue

    // Markdown 表格：表头行 + 分隔行 + 数据行
    if (line.trim().startsWith('|') && isTableSeparator(lines[i + 1] ?? '')) {
      flushCode()
      const rows: string[][] = [splitTableRow(line)]
      let cursor = i + 2
      while (cursor < lines.length && (lines[cursor] ?? '').trim().startsWith('|')) {
        rows.push(splitTableRow(lines[cursor] ?? ''))
        cursor += 1
      }
      tokens.push({ type: 'table', text: '', rows })
      i = cursor - 1
      continue
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line)
    if (headingMatch) {
      flushCode()
      tokens.push({ type: 'heading', level: headingMatch[1]!.length, text: headingMatch[2]!.trim() })
      continue
    }

    const bulletMatch = /^(\s*)([-*+])\s+(.+)$/.exec(line)
    if (bulletMatch) {
      flushCode()
      const indent = bulletMatch[1]!.replace(/\t/g, '  ').length / 2
      tokens.push({ type: 'bullet', level: indent, text: bulletMatch[3]! })
      continue
    }

    const numberedMatch = /^(\s*)(\d+)[.)]\s+(.+)$/.exec(line)
    if (numberedMatch) {
      flushCode()
      const indent = numberedMatch[1]!.replace(/\t/g, '  ').length / 2
      tokens.push({ type: 'numbered', level: indent, text: numberedMatch[3]! })
      continue
    }

    if (/^>\s+/.test(line)) {
      flushCode()
      tokens.push({ type: 'quote', text: line.replace(/^>\s+/, '') })
      continue
    }

    if (/^\s*---\s*$/.test(line)) {
      flushCode()
      tokens.push({ type: 'divider', text: '' })
      continue
    }

    flushCode()
    tokens.push({ type: 'paragraph', text: line })
  }
  flushCode()
  return tokens
}

interface SectionItem {
  type: 'heading' | 'paragraph' | 'bullet' | 'numbered' | 'quote' | 'code' | 'divider' | 'title' | 'table'
  text: string
  level?: number
  rows?: string[][]
}

function normalizeSections(raw: unknown): SectionItem[] {
  if (!Array.isArray(raw)) return []
  const result: SectionItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const type = typeof s.type === 'string' ? (s.type as SectionItem['type']) : 'paragraph'
    const text = typeof s.text === 'string' ? s.text : ''
    const rows = Array.isArray(s.rows)
      ? s.rows
          .filter((row): row is unknown[] => Array.isArray(row))
          .map((row) => row.map((cell) => String(cell ?? '')))
      : undefined
    if (!text && type !== 'divider' && !(rows && rows.length > 0)) continue
    result.push({
      type,
      text,
      level: typeof s.level === 'number' ? s.level : undefined,
      rows,
    })
  }
  return result
}

interface BuildResult {
  buffer: Buffer
  /** 实际使用的字体名；为空表示没找到可用字体（不会退回 Helvetica） */
  fontLabel: string | null
  /** 需要提示给调用方的字体问题（例如显式指定的字体加载失败） */
  warning?: string
}

/** 生成 PDF buffer：用流式 pipe + chunks 收集 */
function buildPdf(tokens: MdToken[], opts: { title?: string }): Promise<BuildResult> {
  const picked = pickFont()
  const font = picked.font
  const label = picked.label
  // 没有可用字体就直接失败：pdfkit 的标准字体（Helvetica 等）在 Bun 编译后的单文件里加载不到
  if (!font || !label) {
    const reason = picked.warning ? `${picked.warning}；` : ''
    return Promise.reject(
      new Error(
        `${reason}服务器上没有可用的字体文件。Windows 一般自带黑体；Linux 请安装 fonts-wqy-microhei 或 fonts-noto-cjk，或用 ZEBBY_PDF_FONT 指定字体文件`,
      ),
    )
  }

  return new Promise((resolve, reject) => {
    // 直接把 fontkit 字体对象交给 pdfkit，构造函数就不会去加载 Helvetica 标准字体
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 64, bottom: 72, left: 64, right: 64 },
      info: opts.title ? { Title: opts.title } : undefined,
      font,
      bufferPages: true,
    })
    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve({ buffer: Buffer.concat(chunks), fontLabel: label, warning: picked.warning }))
    doc.on('error', reject)

    const LEFT = doc.page.margins.left
    const RIGHT = doc.page.width - doc.page.margins.right
    const CONTENT_W = RIGHT - LEFT
    const bottom = (): number => doc.page.height - doc.page.margins.bottom
    const space = (pts: number): void => {
      doc.y += pts
    }
    const ensureSpace = (need: number): void => {
      if (doc.y + need > bottom()) doc.addPage()
    }
    // 项目符号字形可能缺失（中文黑体不一定有 U+2022），退到中点号或连字符
    const canDraw = (code: number): boolean => {
      const probe = font as unknown as { hasGlyphForCodePoint?: (c: number) => boolean }
      return typeof probe.hasGlyphForCodePoint === 'function' ? probe.hasGlyphForCodePoint(code) : true
    }
    const bulletChar = canDraw(0x2022) ? '•' : canDraw(0x00b7) ? '·' : '-'
    const numberCounters: number[] = []
    const boldFont = pickBoldFont(font)

    /** 去掉行内标记，用于测量高度 */
    const plainText = (text: string): string =>
      parseInline(text)
        .map((run) => run.text)
        .join('')

    /** 绘制带行内格式的一段文字：粗体换粗体字重（没有则加深色），行内代码用代码色 */
    const drawRuns = (
      text: string,
      x: number,
      y: number,
      width: number,
      style: { size: number; color: string; lineGap: number; forceBold?: boolean; align?: 'left' | 'center' },
    ): void => {
      const runs = parseInline(text)
      const last = runs.length - 1
      runs.forEach((run, index) => {
        const isBold = Boolean(style.forceBold) || run.bold
        doc.font(isBold && boldFont ? boldFont : font)
        doc.fontSize(style.size)
        doc.fillColor(run.code ? '#b45309' : isBold && !boldFont ? '#111827' : style.color)
        const options = { width, lineGap: style.lineGap, continued: index < last, align: style.align }
        if (index === 0) doc.text(run.text, x, y, options)
        else doc.text(run.text, options)
      })
    }

    const drawTitle = (text: string): void => {
      doc.font(font)
      doc.fontSize(24).fillColor('#111827')
      ensureSpace(34)
      drawRuns(text, LEFT, doc.y, CONTENT_W, {
        size: 24,
        color: '#111827',
        lineGap: 4,
        forceBold: true,
        align: 'center',
      })
      space(18)
    }
    const drawHeading = (text: string, level: number): void => {
      const sizeMap = [18, 15, 13, 12, 11, 11]
      const size = sizeMap[Math.min(Math.max(level, 1), 6) - 1] ?? 13
      space(level <= 2 ? 18 : 12)
      doc.font(font)
      const h = doc.fontSize(size).heightOfString(plainText(text), { width: CONTENT_W, lineGap: 3 })
      ensureSpace(h + 12)
      drawRuns(text, LEFT, doc.y, CONTENT_W, { size, color: '#111827', lineGap: 3, forceBold: true })
      if (level <= 2) {
        const y = doc.y + 5
        doc.save().lineWidth(0.8).strokeColor('#d1d5db')
        doc.moveTo(LEFT, y).lineTo(RIGHT, y).stroke()
        doc.restore()
        space(10)
      } else {
        space(6)
      }
    }
    const drawParagraph = (text: string): void => {
      doc.font(font)
      const h = doc.fontSize(10.5).heightOfString(plainText(text), { width: CONTENT_W, lineGap: 4 })
      ensureSpace(h)
      const y = doc.y
      drawRuns(text, LEFT, y, CONTENT_W, { size: 10.5, color: '#374151', lineGap: 4 })
      space(8)
    }
    const drawListItem = (marker: string, text: string, level: number): void => {
      const indent = 18 * level
      doc.font(font)
      const h = doc.fontSize(10.5).heightOfString(plainText(text), { width: CONTENT_W - indent - 16, lineGap: 3 })
      ensureSpace(h)
      const y = doc.y
      doc.fillColor('#6b7280').text(marker, LEFT + indent, y, { width: 14 })
      drawRuns(text, LEFT + indent + 16, y, CONTENT_W - indent - 16, {
        size: 10.5,
        color: '#374151',
        lineGap: 3,
      })
      space(5)
    }
    const drawQuote = (text: string): void => {
      const indent = 12
      doc.font(font)
      const h = doc.fontSize(10).heightOfString(plainText(text), { width: CONTENT_W - indent - 12, lineGap: 3 })
      ensureSpace(h)
      const y = doc.y
      doc.save()
      doc.rect(LEFT, y, 2.5, h).fill('#d1d5db')
      doc.restore()
      drawRuns(text, LEFT + indent, y, CONTENT_W - indent - 12, { size: 10, color: '#6b7280', lineGap: 3 })
      space(10)
    }
    const drawCode = (text: string): void => {
      doc.fontSize(9)
      const innerW = CONTENT_W - 24
      const h = doc.heightOfString(text, { width: innerW, lineGap: 2 }) + 18
      ensureSpace(h)
      const top = doc.y
      doc.save()
      doc.roundedRect(LEFT, top, CONTENT_W, h, 3).fill('#f3f4f6')
      doc.restore()
      doc.fillColor('#4b5563').text(text, LEFT + 12, top + 9, { width: innerW, lineGap: 2 })
      doc.y = top + h
      space(10)
    }
    const drawDivider = (): void => {
      space(8)
      ensureSpace(2)
      const y = doc.y
      doc.save().lineWidth(0.8).strokeColor('#e5e7eb')
      doc.moveTo(LEFT, y).lineTo(RIGHT, y).stroke()
      doc.restore()
      space(14)
    }
    /** 表格：按内容长度分配列宽，表头灰底加粗，整表细边框，跨页自动重复表头 */
    const drawTable = (rows: string[][]): void => {
      if (rows.length === 0) return
      const cols = Math.max(...rows.map((row) => row.length))
      const padX = 6
      const padY = 5
      const size = 9.5
      const weights = Array.from({ length: cols }, (_, c) => {
        const maxLen = Math.max(...rows.map((row) => visualWidth(row[c] ?? '')))
        return Math.min(Math.max(maxLen, 4), 36)
      })
      const totalWeight = weights.reduce((a, b) => a + b, 0) || 1
      const widths = weights.map((w) => (w / totalWeight) * CONTENT_W)

      const drawRow = (row: string[], isHeader: boolean): void => {
        doc.font(isHeader && boldFont ? boldFont : font)
        doc.fontSize(size)
        const heights = Array.from({ length: cols }, (_, c) =>
          doc.heightOfString(plainText(row[c] ?? ''), {
            width: Math.max(widths[c]! - padX * 2, 8),
            lineGap: 1,
          }),
        )
        const h = Math.max(...heights) + padY * 2
        if (doc.y + h > bottom()) {
          doc.addPage()
          if (!isHeader && rows[0]) drawRow(rows[0], true)
        }
        const top = doc.y
        let x = LEFT
        for (let c = 0; c < cols; c += 1) {
          const w = widths[c]!
          if (isHeader) {
            doc.save()
            doc.rect(x, top, w, h).fill('#f3f4f6')
            doc.restore()
          }
          drawRuns(row[c] ?? '', x + padX, top + padY, Math.max(w - padX * 2, 8), {
            size,
            color: isHeader ? '#111827' : '#374151',
            lineGap: 1,
            forceBold: isHeader,
          })
          x += w
        }
        // 网格线：外框 + 竖线
        doc.save()
        doc.lineWidth(0.6).strokeColor('#d1d5db')
        doc.rect(LEFT, top, CONTENT_W, h).stroke()
        let vx = LEFT
        for (let c = 0; c < cols - 1; c += 1) {
          vx += widths[c]!
          doc.moveTo(vx, top).lineTo(vx, top + h).stroke()
        }
        doc.restore()
        doc.y = top + h
      }

      doc.y += 4
      rows.forEach((row, index) => drawRow(row, index === 0))
      space(12)
    }

    if (opts.title) drawTitle(opts.title)

    for (const token of tokens) {
      switch (token.type) {
        case 'title':
          drawTitle(token.text)
          break
        case 'heading':
          drawHeading(token.text, token.level ?? 1)
          break
        case 'paragraph':
          drawParagraph(token.text)
          break
        case 'bullet':
          drawListItem(bulletChar, token.text, token.level ?? 0)
          break
        case 'numbered': {
          const level = token.level ?? 0
          numberCounters[level] = (numberCounters[level] ?? 0) + 1
          numberCounters.length = level + 1
          drawListItem(`${numberCounters[level]}.`, token.text, level)
          break
        }
        case 'quote':
          drawQuote(token.text)
          break
        case 'code':
          drawCode(token.text)
          break
        case 'divider':
          drawDivider()
          break
        case 'table':
          drawTable(token.rows ?? [])
          break
      }
      // 换到非列表项时重置序号计数器
      if (token.type !== 'numbered') numberCounters.length = 0
    }

    // 页脚页码
    const range = doc.bufferedPageRange()
    for (let page = 0; page < range.count; page += 1) {
      doc.switchToPage(range.start + page)
      doc.fontSize(8).fillColor('#9ca3af')
      doc.text(`${page + 1} / ${range.count}`, LEFT, doc.page.height - 44, {
        width: CONTENT_W,
        align: 'center',
        lineBreak: false,
      })
    }
    doc.flushPages()

    doc.end()
  })
}

export async function pdfWrite(
  repos: Repositories,
  filesDir: string,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
  onArtifact: () => void,
): Promise<BuiltinToolResult> {
  const rawOutput = stringArg(args, 'output')
  if (!rawOutput) return builtinError('缺少参数 output（文件名，可省略 .pdf 后缀）')

  let output = rawOutput
  if (!/\.pdf$/i.test(output)) {
    const known = artifactTypeOf(output)
    if (known) {
      return builtinError(`output 必须是 .pdf 文件；「${output}」是 ${known.mime}`)
    }
    output = `${output}.pdf`
  }

  const title = stringArg(args, 'title')
  const content = stringArg(args, 'content')
  const sectionsArg = args.sections

  let tokens: MdToken[]
  if (Array.isArray(sectionsArg) && sectionsArg.length > 0) {
    const items = normalizeSections(sectionsArg)
    tokens = items.map((item) => ({
      type: item.type,
      text: item.text,
      level: item.level,
      rows: item.rows,
    }))
  } else if (content) {
    if (content.length > MAX_CONTENT_CHARS) {
      return builtinError(`content 超过 ${MAX_CONTENT_CHARS} 字符上限`)
    }
    tokens = tokenizeMarkdown(content)
  } else {
    return builtinError('缺少参数 content（Markdown 内容）或 sections（结构化数组）')
  }

  if (tokens.length === 0) return builtinError('内容为空，没有可写入的段落')

  let built: BuildResult
  try {
    built = await buildPdf(tokens, { title: title ?? undefined })
  } catch (err) {
    const e = err as Error
    return builtinError(`PDF 生成失败：${e.message}`)
  }

  const pdfBuffer = built.buffer
  const bytes = new Uint8Array(pdfBuffer)
  const destination = resolveArtifactTarget(filesDir, context.room.id, ARTIFACT_DIR, output, bytes)
  if (!destination.ok) {
    return builtinError('output 文件名不合法')
  }

  const text = content ?? tokens.map((t) => t.text).filter(Boolean).join('\n')

  const result = persistArtifact(repos, filesDir, context.room, {
    dir: ARTIFACT_DIR,
    file: destination.file,
    bytes,
    text,
    uploaderId: context.personaId,
  })
  if (!result.ok) {
    const reason =
      result.error === 'doc_limit'
        ? '工作区文档数量已达上限'
        : result.error === 'content_too_large'
          ? '生成的文件超过大小上限'
          : '写入失败'
    return builtinError(reason)
  }
  onArtifact()

  const sizeKB = (bytes.length / 1024).toFixed(1)
  const fontNote = `（字体：${built.fontLabel ?? '未知'}）`
  const warningNote = built.warning ? `（⚠️ ${built.warning}）` : ''
  const note = destination.reused
    ? '（同名且内容一致，沿用已有文件）'
    : destination.overwrote
      ? '（已覆盖同名文件）'
      : ''
  return {
    text: `已生成 PDF ${destination.file}（${sizeKB} KB，${tokens.length} 段）${fontNote}${warningNote}${note}。已登记为工作区文档。`,
    isError: false,
  }
}
