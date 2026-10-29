import { readFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
import { XLSX_MIME } from '@zebby/shared'
import type { Repositories, RoomDocRow, RoomRow } from '@zebby/db'
import { artifactTypeOf, persistArtifact, resolveArtifactTarget } from '../domain/ai-write.js'
import { extractXlsxText, readXlsx } from '../domain/xlsx.js'
import {
  ARTIFACT_DIR,
  builtinError,
  type BuiltinToolContext,
  type BuiltinToolResult,
} from './common.js'

const DEFAULT_READ_ROWS = 50
const MAX_READ_ROWS = 200
const DEFAULT_READ_COLS = 12
const MAX_READ_COLS = 30
/** 单次写入上限：防止模型一次塞进超大表 */
const MAX_WRITE_ROWS = 500
const MAX_WRITE_COLS = 50

function stringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function intArg(
  args: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = args[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

/** A → 1、AA → 27 */
function colToIndex(letters: string): number {
  let index = 0
  for (const char of letters.toUpperCase()) {
    const code = char.charCodeAt(0)
    if (code < 65 || code > 90) return 0
    index = index * 26 + (code - 64)
  }
  return index
}

function indexToCol(index: number): string {
  let n = index
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function parseCellAddress(ref: string): { row: number; col: number } | null {
  const match = /^([A-Za-z]{1,3})(\d{1,6})$/.exec(ref.trim())
  if (!match) return null
  const col = colToIndex(match[1]!)
  const row = Number(match[2])
  if (col < 1 || row < 1) return null
  return { row, col }
}

/** 本房间可被工作表工具访问的文档：xlsx 类型或标题以 .xlsx 结尾 */
function xlsxDocuments(repos: Repositories, roomId: string): RoomDocRow[] {
  return repos.roomDocs
    .listByRoom(roomId)
    .filter((doc) => doc.mime === XLSX_MIME || /\.xlsx$/i.test(doc.title))
}

function stripXlsx(title: string): string {
  return title.replace(/\.xlsx$/i, '')
}

function findXlsxDoc(repos: Repositories, roomId: string, file: string): RoomDocRow | null {
  const docs = xlsxDocuments(repos, roomId)
  const target = file.trim().toLowerCase()
  return (
    docs.find((doc) => doc.title.toLowerCase() === target) ??
    docs.find((doc) => stripXlsx(doc.title.toLowerCase()) === stripXlsx(target)) ??
    docs.find((doc) => doc.id === file) ??
    null
  )
}

function assetPathOf(repos: Repositories, doc: RoomDocRow): string | null {
  const asset = doc.assetId ? repos.fileAssets.get(doc.assetId) : null
  return asset?.path || null
}

async function loadWorkbook(repos: Repositories, doc: RoomDocRow): Promise<ExcelJS.Workbook> {
  const path = assetPathOf(repos, doc)
  if (!path) throw new Error(`找不到「${doc.title}」的原始文件`)
  return readXlsx(readFileSync(path))
}

function availableTitles(repos: Repositories, roomId: string): string {
  const docs = xlsxDocuments(repos, roomId)
  return docs.length > 0 ? docs.map((doc) => doc.title).join('、') : '（本房间还没有 Excel 文件）'
}

/** 列出房间 Excel 文件，或列出指定工作簿的工作表 */
export async function sheetList(
  repos: Repositories,
  room: RoomRow,
  args: Record<string, unknown>,
): Promise<BuiltinToolResult> {
  const file = stringArg(args, 'file')
  if (!file) {
    const docs = xlsxDocuments(repos, room.id)
    if (docs.length === 0) return { text: '本房间还没有 Excel 文件。', isError: false }
    const lines = docs.map((doc) => `- ${doc.title}（文档 id：${doc.id}）`)
    return { text: `本房间的 Excel 文件：\n${lines.join('\n')}`, isError: false }
  }

  const doc = findXlsxDoc(repos, room.id, file)
  if (!doc) return builtinError(`找不到 Excel 文件「${file}」；可用文件：${availableTitles(repos, room.id)}`)
  const workbook = await loadWorkbook(repos, doc)
  const lines = workbook.worksheets.map(
    (worksheet) => `- ${worksheet.name}：${worksheet.rowCount} 行 × ${worksheet.columnCount} 列`,
  )
  const body = lines.length > 0 ? lines.join('\n') : '（这个工作簿没有任何工作表）'
  return { text: `文件：${doc.title}\n${body}`, isError: false }
}

/** 读取指定区域，输出制表符分隔的表格文本 */
export async function sheetRead(
  repos: Repositories,
  room: RoomRow,
  args: Record<string, unknown>,
): Promise<BuiltinToolResult> {
  const file = stringArg(args, 'file')
  if (!file) return builtinError('缺少参数 file（要用哪个 Excel 文件）')
  const doc = findXlsxDoc(repos, room.id, file)
  if (!doc) return builtinError(`找不到 Excel 文件「${file}」；可用文件：${availableTitles(repos, room.id)}`)

  const workbook = await loadWorkbook(repos, doc)
  const sheetName = stringArg(args, 'sheet')
  const worksheet = sheetName ? workbook.getWorksheet(sheetName) : workbook.worksheets[0]
  if (!worksheet) {
    const names = workbook.worksheets.map((item) => item.name).join('、')
    return builtinError(`工作表「${sheetName ?? ''}」不存在；可用工作表：${names || '（无）'}`)
  }

  const maxRows = intArg(args, 'maxRows', DEFAULT_READ_ROWS, 1, MAX_READ_ROWS)
  const maxCols = intArg(args, 'maxCols', DEFAULT_READ_COLS, 1, MAX_READ_COLS)

  let startRow = 1
  let startCol = 1
  let endRow = Math.min(worksheet.rowCount, maxRows)
  let endCol = Math.min(Math.max(worksheet.columnCount, 1), maxCols)
  const range = stringArg(args, 'range')
  if (range) {
    const parts = range.split(':')
    const from = parseCellAddress(parts[0] ?? '')
    if (!from) return builtinError(`无法识别区域「${range}」，格式应为 A1 或 A1:D20`)
    const to = parts.length > 1 ? parseCellAddress(parts[1] ?? '') : from
    if (!to) return builtinError(`无法识别区域「${range}」，格式应为 A1 或 A1:D20`)
    startRow = from.row
    startCol = from.col
    endRow = Math.min(to.row, from.row + maxRows - 1)
    endCol = Math.min(to.col, from.col + maxCols - 1)
  }
  if (endRow < startRow || endCol < startCol) {
    return { text: `（区域 ${indexToCol(startCol)}${startRow} 起没有可读取的单元格）`, isError: false }
  }

  const rows: string[] = []
  for (let r = startRow; r <= endRow; r += 1) {
    const row = worksheet.getRow(r)
    const cells: string[] = []
    for (let c = startCol; c <= endCol; c += 1) cells.push(cellTextOf(row.getCell(c)))
    if (rows.length === 0 || cells.some((cell) => cell !== '')) rows.push(cells.join('\t'))
  }
  const startAddr = `${indexToCol(startCol)}${startRow}`
  const endAddr = `${indexToCol(endCol)}${endRow}`
  const header = `文件：${doc.title} · 工作表：${worksheet.name}（共 ${worksheet.rowCount} 行 × ${worksheet.columnCount} 列）\n区域：${startAddr}:${endAddr}`
  if (rows.length === 0) return { text: `${header}\n（该区域为空）`, isError: false }
  return { text: `${header}\n${rows.join('\n')}`, isError: false }
}

function cellTextOf(cell: ExcelJS.Cell): string {
  const value = cell.value
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ')
  const record = value as unknown as Record<string, unknown>
  if (Array.isArray(record.richText)) {
    return record.richText
      .map((run) => (run && typeof run === 'object' ? String((run as { text?: unknown }).text ?? '') : ''))
      .join('')
  }
  if (typeof record.text === 'string') return record.text
  if (record.result !== undefined && record.result !== null) return String(record.result)
  if (typeof record.error === 'string') return record.error
  return String(value)
}

/** 二维数组 → 单元格值：只接受字符串/数字/布尔/null */
function normalizeCell(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  try {
    return JSON.stringify(value) ?? null
  } catch {
    return null
  }
}

/** 显示宽度估算：中文/全角按 2 计，用于自适应列宽 */
function displayWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xff00 && code <= 0xff60)
    width += wide ? 2 : 1
  }
  return width
}

/** 给新建的表格套默认样式：首行当表头（加粗 + 灰底），整表细边框，列宽自适应，冻结表头 */
function applyTableStyle(
  target: ExcelJS.Worksheet,
  startRow: number,
  startCol: number,
  matrix: Array<Array<string | number | boolean | null>>,
  maxCols: number,
): void {
  const thin: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FFD0D7E5' } }
  const medium: Partial<ExcelJS.Border> = { style: 'medium', color: { argb: 'FF9FB0CC' } }
  const lastRow = startRow + matrix.length - 1
  const lastCol = startCol + maxCols - 1

  for (let r = 0; r < matrix.length; r += 1) {
    const row = target.getRow(startRow + r)
    row.height = r === 0 ? 28 : 22
    for (let c = 0; c < maxCols; c += 1) {
      const value = matrix[r]?.[c] ?? null
      const cell = row.getCell(startCol + c)
      cell.border = { top: thin, left: thin, bottom: thin, right: thin }
      cell.alignment = {
        vertical: 'middle',
        horizontal: r === 0 ? 'center' : typeof value === 'number' ? 'right' : 'left',
        wrapText: false,
      }
      if (r === 0) {
        cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5597' } }
      } else {
        cell.font = { size: 11, color: { argb: 'FF333333' } }
        // 隔行浅底，长表格更好读
        if (r % 2 === 0) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F7FC' } }
        }
      }
    }
  }

  // 外框加粗一点，视觉上把表格收住
  for (let c = startCol; c <= lastCol; c += 1) {
    const topCell = target.getCell(startRow, c)
    const bottomCell = target.getCell(lastRow, c)
    topCell.border = { ...topCell.border, top: medium }
    bottomCell.border = { ...bottomCell.border, bottom: medium }
  }
  for (let r = startRow; r <= lastRow; r += 1) {
    const leftCell = target.getCell(r, startCol)
    const rightCell = target.getCell(r, lastCol)
    leftCell.border = { ...leftCell.border, left: medium }
    rightCell.border = { ...rightCell.border, right: medium }
  }

  // 列宽按内容自适应，给表头留余量
  for (let c = 0; c < maxCols; c += 1) {
    let width = 12
    for (let r = 0; r < matrix.length; r += 1) {
      width = Math.max(width, displayWidth(String(matrix[r]?.[c] ?? '')) + 3)
    }
    target.getColumn(startCol + c).width = Math.min(width, 48)
  }

  if (startRow === 1) {
    target.views = [{ state: 'frozen', ySplit: 1 }]
  }
  if (matrix.length > 1) {
    target.autoFilter = {
      from: { row: startRow, column: startCol },
      to: { row: lastRow, column: lastCol },
    }
  }
}

/** 复制原工作簿（或新建）后写入二维数组，另存为新文件 */
export async function sheetWrite(
  repos: Repositories,
  filesDir: string,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
  onArtifact: () => void,
): Promise<BuiltinToolResult> {
  const rawOutput = stringArg(args, 'output')
  if (!rawOutput) return builtinError('缺少参数 output（新文件名，可省略 .xlsx 后缀）')
  // 模型常漏写后缀：缺省时补 .xlsx；若明确给了其他产物扩展名则提示换用 run_js
  let output = rawOutput
  if (!/\.xlsx$/i.test(output)) {
    const known = artifactTypeOf(output)
    if (known && known.mime !== XLSX_MIME) {
      return builtinError('output 必须是 .xlsx 文件（其他文本产物请用 run_js）')
    }
    output = `${output}.xlsx`
  }

  const rowsArg = args.rows
  if (!Array.isArray(rowsArg) || rowsArg.length === 0) {
    return builtinError('rows 必须是非空的二维数组')
  }
  if (rowsArg.length > MAX_WRITE_ROWS) {
    return builtinError(`单次最多写入 ${MAX_WRITE_ROWS} 行`)
  }
  const matrix: Array<Array<string | number | boolean | null>> = []
  for (const entry of rowsArg) {
    if (!Array.isArray(entry)) return builtinError('rows 的每一项都必须是数组（一行）')
    if (entry.length > MAX_WRITE_COLS) {
      return builtinError(`单行最多写入 ${MAX_WRITE_COLS} 列`)
    }
    matrix.push(entry.map(normalizeCell))
  }

  const sourceFile = stringArg(args, 'file')
  let workbook: ExcelJS.Workbook
  if (sourceFile) {
    const doc = findXlsxDoc(repos, context.room.id, sourceFile)
    if (!doc) {
      return builtinError(
        `找不到 Excel 文件「${sourceFile}」；可用文件：${availableTitles(repos, context.room.id)}`,
      )
    }
    workbook = await loadWorkbook(repos, doc)
  } else {
    workbook = new ExcelJS.Workbook()
  }

  const sheetName = stringArg(args, 'sheet')
  if (sheetName && (sheetName.length > 31 || /[:\\/?*[\]]/.test(sheetName))) {
    return builtinError('工作表名不能超过 31 字符，也不能包含 : \\ / ? * [ ]')
  }
  let target: ExcelJS.Worksheet
  if (!sourceFile) {
    // 新建工作簿：按给出的名字建表，没给就用 Sheet1
    target = workbook.addWorksheet(sheetName ?? 'Sheet1')
  } else if (sheetName) {
    const found = workbook.getWorksheet(sheetName)
    if (!found) {
      const names = workbook.worksheets.map((item) => item.name).join('、')
      return builtinError(
        `工作表「${sheetName}」不存在；可用工作表：${names || '（无，源文件没有工作表）'}`,
      )
    }
    target = found
  } else {
    target = workbook.worksheets[0] ?? workbook.addWorksheet('Sheet1')
  }

  const startCell = stringArg(args, 'startCell')
  const append = args.append === true
  let startRow: number
  let startCol: number
  if (append) {
    startRow = Math.max(target.rowCount, 1) + (target.rowCount > 0 ? 1 : 0)
    startCol = 1
  } else {
    const address = parseCellAddress(startCell ?? 'A1')
    if (!address) return builtinError(`无法识别起始单元格「${startCell}」，格式应为 B2`)
    startRow = address.row
    startCol = address.col
  }

  let maxCols = 0
  matrix.forEach((row, rowIndex) => {
    row.forEach((value, colIndex) => {
      target.getCell(startRow + rowIndex, startCol + colIndex).value = value === null ? '' : value
    })
    maxCols = Math.max(maxCols, row.length)
  })

  // 只在新建工作簿时套样式，避免破坏用户已有文件的格式
  if (!sourceFile && args.styled !== false) {
    applyTableStyle(target, startRow, startCol, matrix, maxCols)
  }

  const buffer = await workbook.xlsx.writeBuffer()
  const bytes = new Uint8Array(buffer as ArrayBuffer)
  const text = extractXlsxText(workbook)
  // 同名文件直接覆盖，避免模型重复调用堆出副本
  const destination = resolveArtifactTarget(filesDir, context.room.id, ARTIFACT_DIR, output, bytes)
  if (!destination.ok) {
    return builtinError('output 文件名不合法')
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

  const startAddr = `${indexToCol(startCol)}${startRow}`
  const endAddr = `${indexToCol(startCol + Math.max(maxCols, 1) - 1)}${
    startRow + matrix.length - 1
  }`
  const note = destination.reused
    ? `（同名且内容一致，沿用已有文件「${destination.file}」）`
    : destination.overwrote
      ? `（已覆盖同名文件「${destination.file}」）`
      : ''
  return {
    text:
      `已生成 ${destination.file}（工作表 ${target.name}，写入 ${matrix.length} 行 × ${maxCols} 列，` +
      `区域 ${startAddr}:${endAddr}）${note}。已登记为工作区文档「${result.doc.title}」。`,
    isError: false,
  }
}
