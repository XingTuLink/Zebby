import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx'
import type { Repositories, RoomRow } from '@zebby/db'
import { artifactTypeOf, persistArtifact, resolveArtifactTarget } from '../domain/ai-write.js'
import { parseInline } from './markdown-inline.js'
import {
  ARTIFACT_DIR,
  builtinError,
  type BuiltinToolContext,
  type BuiltinToolResult,
} from './common.js'

/** 生成的文档正文上限（Markdown 字符数），防止模型一次塞进过多内容 */
const MAX_CONTENT_CHARS = 80_000

function stringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** 文档编排单元：普通段落或表格 */
type DocBlock = Paragraph | Table

/** | a | b | → ['a','b'] */
function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

/** 表格分隔行：| --- | :---: | */
function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
}

/** 二维文本 → Word 表格：首行作表头（加粗 + 灰底），整表细边框，平均列宽 */
function tableFromRows(rows: string[][]): Table {
  const cols = Math.max(...rows.map((row) => row.length))
  const edge = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' }
  const borders = { top: edge, bottom: edge, left: edge, right: edge }
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      (row, rowIndex) =>
        new TableRow({
          tableHeader: rowIndex === 0,
          children: Array.from({ length: cols }, (_, colIndex) => {
            const text = row[colIndex] ?? ''
            return new TableCell({
              borders,
              verticalAlign: VerticalAlign.CENTER,
              shading:
                rowIndex === 0
                  ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F2F2F2' }
                  : undefined,
              children: [
                new Paragraph({
                  children: inlineRuns(text, { bold: rowIndex === 0 }),
                  spacing: { before: 40, after: 40 },
                }),
              ],
            })
          }),
        }),
    ),
  })
}

/** 行内 Markdown → TextRun 数组（粗体/斜体/行内代码） */
function inlineRuns(
  text: string,
  options: { bold?: boolean; italics?: boolean; color?: string; size?: number } = {},
): TextRun[] {
  return parseInline(text).map((run) => {
    if (run.code) {
      return new TextRun({ text: run.text, font: 'Consolas', size: options.size ?? 20 })
    }
    return new TextRun({
      text: run.text,
      bold: options.bold || run.bold,
      italics: options.italics || run.italic,
      color: options.color,
      size: options.size,
    })
  })
}

/** 简单 Markdown → docx 段落/表格数组；仅覆盖常用结构 */
function markdownToParagraphs(md: string): DocBlock[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const paragraphs: DocBlock[] = []
  let inCodeBlock = false
  let codeBuffer: string[] = []
  let listStack: { type: 'bullet' | 'number'; level: number }[] = []

  const flushCode = (): void => {
    if (codeBuffer.length > 0) {
      const text = codeBuffer.join('\n')
      paragraphs.push(
        new Paragraph({
          children: [new TextRun({ text, font: 'Consolas', size: 20 })],
          spacing: { before: 120, after: 120 },
          shading: { type: 'clear', color: 'F5F5F5' },
        }),
      )
      codeBuffer = []
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? ''
    const line = raw

    // 代码块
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

    // 空行 → 段落分隔，同时关闭列表栈
    if (line.trim() === '') {
      listStack = []
      continue
    }

    // Markdown 表格：表头行 + 分隔行 + 若干数据行
    if (line.trim().startsWith('|') && isTableSeparator(lines[i + 1] ?? '')) {
      flushCode()
      listStack = []
      const rows: string[][] = [splitTableRow(line)]
      let cursor = i + 2
      while (cursor < lines.length && (lines[cursor] ?? '').trim().startsWith('|')) {
        rows.push(splitTableRow(lines[cursor] ?? ''))
        cursor += 1
      }
      paragraphs.push(tableFromRows(rows))
      i = cursor - 1
      continue
    }

    // 标题
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line)
    if (headingMatch) {
      flushCode()
      listStack = []
      const level = headingMatch[1]!.length
      const text = headingMatch[2]!.trim()
      const headingLevels = [
        HeadingLevel.HEADING_1,
        HeadingLevel.HEADING_2,
        HeadingLevel.HEADING_3,
        HeadingLevel.HEADING_4,
        HeadingLevel.HEADING_5,
        HeadingLevel.HEADING_6,
      ]
      paragraphs.push(
        new Paragraph({
          heading: headingLevels[Math.min(level, 6) - 1],
          children: inlineRuns(text, { bold: true }),
          spacing: { before: 240, after: 120 },
        }),
      )
      continue
    }

    // 列表：- / * / 1. / 1)
    const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(line)
    if (listMatch) {
      flushCode()
      const indent = listMatch[1]!.replace(/\t/g, '  ').length / 2
      const marker = listMatch[2]!
      const itemText = listMatch[3]!
      const isNumber = /^\d+[.)]$/.test(marker)
      listStack[indent] = { type: isNumber ? 'number' : 'bullet', level: indent + 1 }
      paragraphs.push(
        new Paragraph({
          children: inlineRuns(itemText),
          bullet: isNumber ? undefined : { level: indent },
          numbering: isNumber ? { reference: 'simple-list', level: indent } : undefined,
          indent: { left: 360 * (indent + 1) },
          spacing: { before: 40, after: 40 },
        }),
      )
      continue
    }

    // 引用：> 开头
    if (/^>\s+/.test(line)) {
      flushCode()
      listStack = []
      const quoteText = line.replace(/^>\s+/, '')
      paragraphs.push(
        new Paragraph({
          children: inlineRuns(quoteText, { italics: true, color: '666666' }),
          indent: { left: 360 },
          border: { left: { color: 'CCCCCC', space: 4, style: 'single', size: 12 } },
          spacing: { before: 60, after: 60 },
        }),
      )
      continue
    }

    // 普通段落
    flushCode()
    listStack = []
    paragraphs.push(
      new Paragraph({
        children: inlineRuns(line),
        spacing: { before: 60, after: 60, line: 360 },
      }),
    )
  }
  flushCode()
  return paragraphs
}

/** 把结构化段落数组直接转 docx 段落（模型传 sections 时用） */
function sectionsToParagraphs(sections: unknown[]): Paragraph[] {
  const result: Paragraph[] = []
  for (const section of sections) {
    if (!section || typeof section !== 'object') continue
    const sec = section as Record<string, unknown>
    const type = typeof sec.type === 'string' ? sec.type : 'paragraph'
    const text = typeof sec.text === 'string' ? sec.text : ''
    if (!text && type !== 'divider') continue

    switch (type) {
      case 'heading': {
        const level = typeof sec.level === 'number' ? Math.min(Math.max(sec.level, 1), 6) : 1
        const headingLevels = [
          HeadingLevel.HEADING_1,
          HeadingLevel.HEADING_2,
          HeadingLevel.HEADING_3,
          HeadingLevel.HEADING_4,
          HeadingLevel.HEADING_5,
          HeadingLevel.HEADING_6,
        ]
        result.push(
          new Paragraph({
            heading: headingLevels[level - 1],
            children: inlineRuns(text, { bold: true }),
            spacing: { before: 240, after: 120 },
          }),
        )
        break
      }
      case 'bullet':
        result.push(
          new Paragraph({
            children: inlineRuns(text),
            bullet: { level: typeof sec.level === 'number' ? sec.level : 0 },
            spacing: { before: 40, after: 40 },
          }),
        )
        break
      case 'numbered':
        result.push(
          new Paragraph({
            children: inlineRuns(text),
            numbering: { reference: 'simple-list', level: typeof sec.level === 'number' ? sec.level : 0 },
            spacing: { before: 40, after: 40 },
          }),
        )
        break
      case 'quote':
        result.push(
          new Paragraph({
            children: inlineRuns(text, { italics: true, color: '666666' }),
            indent: { left: 360 },
            border: { left: { color: 'CCCCCC', space: 4, style: 'single', size: 12 } },
            spacing: { before: 60, after: 60 },
          }),
        )
        break
      case 'code':
        result.push(
          new Paragraph({
            children: [new TextRun({ text, font: 'Consolas', size: 20 })],
            spacing: { before: 120, after: 120 },
            shading: { type: 'clear', color: 'F5F5F5' },
          }),
        )
        break
      case 'title':
        result.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: inlineRuns(text, { bold: true, size: 44 }),
            spacing: { after: 240 },
          }),
        )
        break
      case 'divider':
        result.push(
          new Paragraph({
            border: { bottom: { color: 'CCCCCC', space: 1, style: 'single', size: 6 } },
            spacing: { before: 120, after: 120 },
          }),
        )
        break
      default:
        result.push(
          new Paragraph({
            children: inlineRuns(text),
            spacing: { before: 60, after: 60, line: 360 },
          }),
        )
    }
  }
  return result
}

export async function docWrite(
  repos: Repositories,
  filesDir: string,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
  onArtifact: () => void,
): Promise<BuiltinToolResult> {
  const rawOutput = stringArg(args, 'output')
  if (!rawOutput) return builtinError('缺少参数 output（文件名，可省略 .docx 后缀）')

  let output = rawOutput
  if (!/\.docx$/i.test(output)) {
    const known = artifactTypeOf(output)
    if (known) {
      return builtinError(`output 必须是 .docx 文件；「${output}」是 ${known.mime}`)
    }
    output = `${output}.docx`
  }

  const title = stringArg(args, 'title')
  const content = stringArg(args, 'content')
  const sectionsArg = args.sections

  let paragraphs: DocBlock[]
  if (Array.isArray(sectionsArg) && sectionsArg.length > 0) {
    paragraphs = sectionsToParagraphs(sectionsArg)
  } else if (content) {
    if (content.length > MAX_CONTENT_CHARS) {
      return builtinError(`content 超过 ${MAX_CONTENT_CHARS} 字符上限`)
    }
    paragraphs = markdownToParagraphs(content)
  } else {
    return builtinError('缺少参数 content（Markdown 内容）或 sections（结构化数组）')
  }

  if (paragraphs.length === 0) return builtinError('内容为空，没有可写入的段落')

  const children: DocBlock[] = []
  if (title) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: title, bold: true, size: 44 })],
        spacing: { after: 240 },
      }),
    )
  }
  children.push(...paragraphs)

  const doc = new Document({
    styles: {
      default: {
        document: {
          run: { font: 'Calibri', size: 22 },
        },
      },
    },
    sections: [{ properties: {}, children }],
  })

  const buffer = await Packer.toBuffer(doc)
  const bytes = new Uint8Array(buffer)

  const destination = resolveArtifactTarget(filesDir, context.room.id, ARTIFACT_DIR, output, bytes)
  if (!destination.ok) {
    return builtinError('output 文件名不合法')
  }

  let text = content ?? ''
  if (!text && Array.isArray(sectionsArg)) {
    text = sectionsArg
      .map((s) => {
        if (!s || typeof s !== 'object') return ''
        const t = (s as Record<string, unknown>).text
        return typeof t === 'string' ? t : ''
      })
      .filter(Boolean)
      .join('\n')
  }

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

  const note = destination.reused
    ? '（同名且内容一致，沿用已有文件）'
    : destination.overwrote
      ? '（已覆盖同名文件）'
      : ''
  const sizeKB = (bytes.length / 1024).toFixed(1)
  return {
    text: `已生成 Word 文档 ${destination.file}（${sizeKB} KB，${paragraphs.length} 段）${note}。已登记为工作区文档。`,
    isError: false,
  }
}
