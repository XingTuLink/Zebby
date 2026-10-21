/**
 * 文档切块：Markdown 按标题分段，纯文本按段落分段；
 * 代码块与表格视为整体不拆，单块超长时只对普通段落做切分。
 */

/** 单块目标上限；代码块/表格可超过此值 */
const MAX_CHUNK_CHARS = 1200

export interface DocChunkDraft {
  seq: number
  headingPath: string
  content: string
  charStart: number
  charEnd: number
}

interface Line {
  /** 不含换行符的正文 */
  text: string
  start: number
  /** 含换行符的结束位置 */
  end: number
}

interface Block {
  kind: 'heading' | 'code' | 'table' | 'para'
  level?: number
  start: number
  end: number
}

function splitLines(text: string): Line[] {
  const lines: Line[] = []
  let pos = 0
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos)
    const end = nl === -1 ? text.length : nl + 1
    const raw = text.slice(pos, nl === -1 ? text.length : nl)
    lines.push({ text: raw.endsWith('\r') ? raw.slice(0, -1) : raw, start: pos, end })
    pos = end
  }
  return lines
}

const HEADING = /^(#{1,6})\s+\S/
const FENCE = /^\s*(```|~~~)/
const TABLE_ROW = /^\s*\|/

function blockKind(
  line: Line,
  markdown: boolean,
): 'heading' | 'code' | 'table' | 'para' {
  if (!markdown) return 'para'
  if (HEADING.test(line.text)) return 'heading'
  if (FENCE.test(line.text)) return 'code'
  if (TABLE_ROW.test(line.text)) return 'table'
  return 'para'
}

function isBlank(line: Line): boolean {
  return line.text.trim().length === 0
}

/** 把连续行归并成块：标题单行、代码块到闭合围栏、表格连续行、其余按空行分段 */
function collectBlocks(text: string, markdown: boolean): Block[] {
  const lines = splitLines(text)
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    if (isBlank(lines[i]!)) {
      i++
      continue
    }
    const kind = blockKind(lines[i]!, markdown)
    const startLine = lines[i]!

    if (kind === 'heading') {
      const level = (HEADING.exec(startLine.text)?.[1] ?? '#').length
      blocks.push({ kind, level, start: startLine.start, end: startLine.end })
      i++
      continue
    }

    if (kind === 'code') {
      const fence = FENCE.exec(startLine.text)![1]!
      let j = i + 1
      while (j < lines.length && !lines[j]!.text.trimStart().startsWith(fence)) j++
      const last = j < lines.length ? lines[j]! : lines[lines.length - 1]!
      blocks.push({ kind, start: startLine.start, end: last.end })
      i = j < lines.length ? j + 1 : lines.length
      continue
    }

    if (kind === 'table') {
      let j = i
      while (j < lines.length && (TABLE_ROW.test(lines[j]!.text) || isBlank(lines[j]!))) j++
      // 末尾空行不属于表格
      while (j > i && isBlank(lines[j - 1]!)) j--
      const last = lines[j - 1]!
      blocks.push({ kind, start: startLine.start, end: last.end })
      i = j
      continue
    }

    // 普通段落：吃到空行或下一类块开始
    let j = i + 1
    while (j < lines.length) {
      if (isBlank(lines[j]!)) break
      const k = blockKind(lines[j]!, markdown)
      if (k !== 'para') break
      j++
    }
    const last = lines[j - 1]!
    blocks.push({ kind, start: startLine.start, end: last.end })
    i = j
  }

  return blocks
}

/** 超长普通段落按句号/换行优先切分，兜底硬切 */
function splitLongParagraph(
  text: string,
  block: Block,
): Array<{ start: number; end: number }> {
  const pieces: Array<{ start: number; end: number }> = []
  let start = block.start
  while (start < block.end) {
    const hardEnd = Math.min(start + MAX_CHUNK_CHARS, block.end)
    if (hardEnd >= block.end) {
      pieces.push({ start, end: block.end })
      break
    }
    const window = text.slice(start, hardEnd)
    const nl = window.lastIndexOf('\n')
    const stop = Math.max(window.lastIndexOf('。'), window.lastIndexOf('！'), window.lastIndexOf('？'))
    const cut = Math.max(nl, stop)
    const end = cut > MAX_CHUNK_CHARS / 2 ? start + cut + 1 : hardEnd
    pieces.push({ start, end })
    start = end
  }
  return pieces
}

/**
 * 切块入口：返回带标题链与字符偏移的块列表。
 * 空文本返回空数组；标题块保证标题路径连续。
 */
export function chunkDocument(
  text: string,
  options: { markdown: boolean },
): DocChunkDraft[] {
  const blocks = collectBlocks(text, options.markdown)
  if (blocks.length === 0) return []

  const drafts: DocChunkDraft[] = []
  /** 当前块累积的 [start, end] 片段 */
  let group: Array<{ start: number; end: number; kind: Block['kind'] }> = []
  let groupChars = 0
  const headings: Array<{ level: number; title: string }> = []

  const headingPathOf = () =>
    headings
      .map((h) => h.title)
      .join(' / ')
      .trim()

  const flush = () => {
    if (group.length === 0) return
    const first = group[0]!
    const last = group[group.length - 1]!
    const content = text.slice(first.start, last.end).trim()
    if (content.length > 0) {
      drafts.push({
        seq: drafts.length,
        headingPath: headingPathOf(),
        content,
        charStart: first.start,
        charEnd: last.end,
      })
    }
    group = []
    groupChars = 0
  }

  const hasBody = () => group.some((g) => g.kind !== 'heading')

  for (const block of blocks) {
    if (block.kind === 'heading') {
      // 连续的标题合并进同一块，避免产出只有标题的碎片
      if (hasBody()) flush()
      const title = text.slice(block.start, block.end).trim()
      const level = block.level ?? 1
      while (headings.length > 0 && headings[headings.length - 1]!.level >= level) {
        headings.pop()
      }
      headings.push({ level, title: title.replace(/^#+\s*/, '') })
      group.push({ start: block.start, end: block.end, kind: 'heading' })
      groupChars += block.end - block.start
      continue
    }

    const size = block.end - block.start
    // 代码块/表格独占一块：前面若已有正文先收口
    if ((block.kind === 'code' || block.kind === 'table') && hasBody()) flush()
    // 只有标题时先不切，让标题跟随它所属的第一段正文
    if (group.length > 0 && groupChars + size > MAX_CHUNK_CHARS && hasBody()) flush()

    if (block.kind === 'para' && size > MAX_CHUNK_CHARS) {
      for (const piece of splitLongParagraph(text, block)) {
        group.push({ ...piece, kind: 'para' })
        groupChars += piece.end - piece.start
        flush()
      }
      continue
    }

    group.push({ start: block.start, end: block.end, kind: block.kind })
    groupChars += size
    // 代码块/表格整块独占，不与后续段落挤在一起
    if (block.kind === 'code' || block.kind === 'table') flush()
  }
  flush()
  return drafts
}
