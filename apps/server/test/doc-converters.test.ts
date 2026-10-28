import { describe, expect, test } from 'bun:test'
import type { RoomDocMime } from '@zebby/shared'
import {
  NotTextDocumentError,
  pickConverter,
  safeDocExt,
} from '../src/domain/doc-parse.js'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])
const PDF = enc('%PDF-1.7\n')

describe('转换器选择：二进制格式按魔数 + 后缀判定', () => {
  test('PDF 按 %PDF- 文件头选中 pdf 转换器', () => {
    expect(pickConverter(PDF, 'report.bin').id).toBe('pdf')
    expect(pickConverter(PDF, undefined).id).toBe('pdf')
  })

  test('ZIP 头必须配合后缀，否则不当作 docx/xlsx', () => {
    expect(pickConverter(ZIP, 'a.docx').id).toBe('docx')
    expect(pickConverter(ZIP, 'a.xlsx').id).toBe('xlsx')
    // 同为 ZIP 头但后缀不是 docx/xlsx：落到纯文本兜底，随后因含 NUL 被拒绝
    expect(pickConverter(ZIP, 'a.zip').id).toBe('text')
    expect(pickConverter(ZIP, 'a.docx.txt').id).toBe('text')
  })

  test('二进制格式的上限更宽松，纯文本沿用 2MB', () => {
    expect(pickConverter(PDF, 'a.pdf').maxBytes).toBe(20 * 1024 * 1024)
    expect(pickConverter(enc('hello'), 'a.txt').maxBytes).toBe(2 * 1024 * 1024)
  })
})

describe('纯文本兜底：按内容判定，MIME 由后缀提示', () => {
  test('未登记的脚本与配置格式不再被拒，保留原扩展名', async () => {
    for (const name of ['app.py', 'main.ts', 'conf.yml', 'run.log', 'init.sql']) {
      const ext = name.slice(name.lastIndexOf('.') + 1)
      const out = await pickConverter(enc('print(1)\n'), name).convert(enc('print(1)\n'), name)
      expect(out.status).toBe('ready')
      expect(out.mime).toBe('text/plain')
      // 磁盘上保留原扩展名，下载时才能还原正确的文件名后缀
      expect(out.ext).toBe(ext)
      expect(out.text).toContain('print(1)')
    }
  })

  test('已知文本后缀映射到对应 MIME', async () => {
    const cases: Array<[string, string, RoomDocMime]> = [
      ['a.md', 'md', 'text/markdown'],
      ['a.markdown', 'markdown', 'text/markdown'],
      ['a.csv', 'csv', 'text/csv'],
      ['a.tsv', 'tsv', 'text/csv'],
      ['a.json', 'json', 'application/json'],
      ['a.html', 'html', 'text/html'],
      ['a.htm', 'htm', 'text/html'],
      ['a.txt', 'txt', 'text/plain'],
    ]
    for (const [name, ext, mime] of cases) {
      const body = name.endsWith('.json') ? '{"a":1}' : 'body'
      const out = await pickConverter(enc(body), name).convert(enc(body), name)
      expect(out.ext).toBe(ext)
      expect(out.mime).toBe(mime)
    }
  })

  test('大写后缀归一化为小写', async () => {
    const out = await pickConverter(enc('a'), 'README.MD').convert(enc('a'), 'README.MD')
    expect(out.ext).toBe('md')
    expect(out.mime).toBe('text/markdown')
  })

  test('BOM 被剥离，正文不含 \\uFEFF', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc('hi')])
    const out = await pickConverter(bytes, 'a.txt').convert(bytes, 'a.txt')
    expect(out.text).toBe('hi')
  })
})

describe('非文本内容一律拒绝（NotTextDocumentError）', () => {
  const conv = (bytes: Uint8Array, name: string) => pickConverter(bytes, name).convert(bytes, name)

  test('空文件', async () => {
    await expect(conv(new Uint8Array(0), 'empty.txt')).rejects.toBeInstanceOf(NotTextDocumentError)
  })

  test('含 NUL 字节的二进制', async () => {
    const bytes = new Uint8Array([0x61, 0x00, 0x62])
    await expect(conv(bytes, 'bin.txt')).rejects.toBeInstanceOf(NotTextDocumentError)
  })

  test('非法 UTF-8', async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0xfd])
    await expect(conv(bytes, 'bad.txt')).rejects.toBeInstanceOf(NotTextDocumentError)
  })

  test('换行制表以外的控制字符', async () => {
    const bytes = new Uint8Array([0x61, 0x07, 0x62])
    await expect(conv(bytes, 'ctrl.txt')).rejects.toBeInstanceOf(NotTextDocumentError)
  })

  test('换行与制表允许通过', async () => {
    const bytes = enc('a\tb\r\nc\nd')
    const out = await conv(bytes, 'ok.txt')
    expect(out.text).toBe('a\tb\r\nc\nd')
  })
})

describe('safeDocExt：扩展名净化防路径穿越', () => {
  test('正常后缀小写返回', () => {
    expect(safeDocExt('a.PY')).toBe('py')
    expect(safeDocExt('archive.tar.gz')).toBe('gz')
  })

  test('无后缀、隐藏文件、非法字符一律回落', () => {
    expect(safeDocExt(undefined)).toBe('txt')
    expect(safeDocExt('noext')).toBe('txt')
    expect(safeDocExt('.bashrc')).toBe('txt')
    expect(safeDocExt('a../../evil')).toBe('txt')
    expect(safeDocExt('a.doc set')).toBe('txt')
  })

  test('超过 8 位的后缀回落', () => {
    expect(safeDocExt('a.verylongext')).toBe('txt')
  })
})
