/** 行内 Markdown 片段 */
export interface InlineRun {
  text: string
  bold: boolean
  italic: boolean
  code: boolean
}

/** 解析行内 Markdown：**粗体**、*斜体*、`代码`、[文本](链接)（链接只保留文本） */
export function parseInline(text: string): InlineRun[] {
  const runs: InlineRun[] = []
  const pattern = /(\*\*([^*]+)\*\*)|(\*([^*]+)\*)|(`([^`]+)`)|(\[([^\]]+)\]\(([^)]+)\))/g
  let cursor = 0

  const pushPlain = (value: string): void => {
    if (value) runs.push({ text: value, bold: false, italic: false, code: false })
  }

  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    pushPlain(text.slice(cursor, match.index))
    if (match[2] !== undefined) {
      runs.push({ text: match[2], bold: true, italic: false, code: false })
    } else if (match[4] !== undefined) {
      runs.push({ text: match[4], bold: false, italic: true, code: false })
    } else if (match[6] !== undefined) {
      runs.push({ text: match[6], bold: false, italic: false, code: true })
    } else if (match[8] !== undefined) {
      runs.push({ text: match[8], bold: false, italic: false, code: false })
    }
    cursor = match.index + match[0].length
  }
  pushPlain(text.slice(cursor))
  return runs.length > 0 ? runs : [{ text, bold: false, italic: false, code: false }]
}
