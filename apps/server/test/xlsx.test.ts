import { describe, expect, test } from 'bun:test'
import ExcelJS from 'exceljs'
import {
  XlsxParseError,
  cellToText,
  extractXlsxText,
  readXlsx,
  xlsxPreview,
} from '../src/domain/xlsx.js'

async function workbookBytes(build: (workbook: ExcelJS.Workbook) => void): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  build(workbook)
  return new Uint8Array((await workbook.xlsx.writeBuffer()) as ArrayBuffer)
}

describe('XLSX 解析', () => {
  test('抽取正文包含工作表名与单元格值', async () => {
    const bytes = await workbookBytes((workbook) => {
      const sheet = workbook.addWorksheet('数据')
      sheet.addRow(['名称', '数量'])
      sheet.addRow(['甲', 3])
    })
    const text = extractXlsxText(await readXlsx(bytes))
    expect(text).toContain('## 数据')
    expect(text).toContain('名称\t数量')
    expect(text).toContain('甲\t3')
  })

  test('公式取缓存结果，富文本拼接纯文本', async () => {
    const bytes = await workbookBytes((workbook) => {
      const sheet = workbook.addWorksheet('计算')
      sheet.getCell('A1').value = { formula: '2*3', result: 6 }
      sheet.getCell('B1').value = { richText: [{ text: '前' }, { text: '后' }] }
    })
    const workbook = await readXlsx(bytes)
    const sheet = workbook.getWorksheet('计算')!
    expect(cellToText(sheet.getCell('A1'))).toBe('6')
    expect(cellToText(sheet.getCell('B1'))).toBe('前后')
  })

  test('预览返回矩形网格并去掉尾部空行', async () => {
    const bytes = await workbookBytes((workbook) => {
      const sheet = workbook.addWorksheet('表一')
      sheet.addRow(['a', 'b'])
      sheet.getCell('A5').value = 'x'
    })
    const preview = xlsxPreview(await readXlsx(bytes))
    expect(preview.truncated).toBe(false)
    expect(preview.sheets).toHaveLength(1)
    expect(preview.sheets[0]!.name).toBe('表一')
    expect(preview.sheets[0]!.rows[0]).toEqual(['a', 'b'])
    expect(preview.sheets[0]!.rows[4]).toEqual(['x', ''])
  })

  test('工作表超过 5 张时标记截断', async () => {
    const bytes = await workbookBytes((workbook) => {
      for (let i = 1; i <= 6; i += 1) workbook.addWorksheet(`S${i}`).addRow([i])
    })
    const preview = xlsxPreview(await readXlsx(bytes))
    expect(preview.truncated).toBe(true)
    expect(preview.sheets).toHaveLength(5)
  })

  test('损坏的文件抛出 XlsxParseError', async () => {
    await expect(readXlsx(new Uint8Array([1, 2, 3, 4]))).rejects.toBeInstanceOf(XlsxParseError)
  })
})
