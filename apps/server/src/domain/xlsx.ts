import ExcelJS from 'exceljs'
import {
  ROOM_DOC_PREVIEW_COLS_MAX,
  ROOM_DOC_PREVIEW_ROWS_MAX,
  ROOM_DOC_PREVIEW_SHEETS_MAX,
  type RoomDocSheetPreview,
} from '@zebby/shared'

/** 抽取正文上限：每表最多这么多行 × 列，避免大表整篇注入上下文 */
export const XLSX_TEXT_ROWS_MAX = 200
export const XLSX_TEXT_COLS_MAX = 30

/** 解析失败：不是合法工作簿或文件损坏 */
export class XlsxParseError extends Error {
  constructor() {
    super('cannot parse xlsx workbook')
    this.name = 'XlsxParseError'
  }
}

/** 读取工作簿；任何底层异常统一收敛为 XlsxParseError */
export async function readXlsx(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook()
  // exceljs 的 Buffer 类型自带 Node 旧版接口，跨运行时用参数类型收口
  type LoadInput = Parameters<ExcelJS.Workbook['xlsx']['load']>[0]
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as LoadInput)
  } catch {
    throw new XlsxParseError()
  }
  return workbook
}

/**
 * 单元格展示文本：字符串/数字/布尔原样，公式取计算结果，富文本拼接纯文本。
 * 日期按本地时间展示，避免时区偏移把日期挪一天。
 */
export function cellToText(cell: ExcelJS.Cell): string {
  const value = cell.value
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (value instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}`
  }
  const record = value as unknown as Record<string, unknown>
  if (Array.isArray(record.richText)) {
    return record.richText
      .map((run) => (run && typeof run === 'object' ? String((run as { text?: unknown }).text ?? '') : ''))
      .join('')
  }
  if (typeof record.text === 'string') return record.text
  if (record.result !== undefined) {
    return record.result === null ? '' : String(record.result)
  }
  if (typeof record.error === 'string') return record.error
  if (typeof record.hyperlink === 'string') return record.hyperlink
  return String(value)
}

/** 读取矩形网格：行列均受上限约束，返回是否被截断 */
export function gridOf(
  worksheet: ExcelJS.Worksheet,
  maxRows: number,
  maxCols: number,
): { rows: string[][]; truncated: boolean } {
  const rowCount = worksheet.rowCount
  const colCount = worksheet.columnCount
  const rowLimit = Math.min(rowCount, maxRows)
  const colLimit = Math.min(Math.max(colCount, 1), maxCols)
  const rows: string[][] = []
  for (let r = 1; r <= rowLimit; r += 1) {
    const row = worksheet.getRow(r)
    const cells: string[] = []
    for (let c = 1; c <= colLimit; c += 1) cells.push(cellToText(row.getCell(c)))
    rows.push(cells)
  }
  // 尾部全空行不参与展示与检索
  while (rows.length > 0 && rows[rows.length - 1]!.every((cell) => cell === '')) rows.pop()
  return { rows, truncated: rowCount > maxRows || colCount > maxCols }
}

/** 抽取检索正文：按工作表分节，单元格用制表符分隔 */
export function extractXlsxText(workbook: ExcelJS.Workbook): string {
  const parts: string[] = []
  workbook.eachSheet((worksheet) => {
    const { rows, truncated } = gridOf(worksheet, XLSX_TEXT_ROWS_MAX, XLSX_TEXT_COLS_MAX)
    if (rows.length === 0) return
    const body = rows.map((row) => row.join('\t')).join('\n')
    parts.push(`## ${worksheet.name}\n${body}${truncated ? '\n（表格过大，仅索引前若干行列）' : ''}`)
  })
  return parts.join('\n\n')
}

/** 预览载荷：最多 5 个工作表、200 行、30 列 */
export function xlsxPreview(workbook: ExcelJS.Workbook): RoomDocSheetPreview {
  const worksheets = workbook.worksheets
  const sheets: RoomDocSheetPreview['sheets'] = []
  let truncated = worksheets.length > ROOM_DOC_PREVIEW_SHEETS_MAX
  for (const worksheet of worksheets.slice(0, ROOM_DOC_PREVIEW_SHEETS_MAX)) {
    const grid = gridOf(worksheet, ROOM_DOC_PREVIEW_ROWS_MAX, ROOM_DOC_PREVIEW_COLS_MAX)
    if (grid.truncated) truncated = true
    sheets.push({ name: worksheet.name, rows: grid.rows })
  }
  return { sheets, truncated }
}
