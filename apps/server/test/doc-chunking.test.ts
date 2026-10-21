import { describe, expect, test } from 'bun:test'
import { chunkDocument } from '../src/domain/doc-chunking.js'

describe('chunkDocument', () => {
  test('Markdown 按标题分段并保留标题链', () => {
    const text = [
      '# 架构',
      '',
      '整体分为三层。',
      '',
      '## 服务端',
      '',
      '服务端负责鉴权与检索。',
      '',
      '## 客户端',
      '',
      '客户端负责展示。',
    ].join('\n')

    const chunks = chunkDocument(text, { markdown: true })
    expect(chunks.map((c) => c.headingPath)).toEqual(['架构', '架构 / 服务端', '架构 / 客户端'])
    expect(chunks[0]?.content).toContain('整体分为三层')
    expect(chunks[1]?.content).toContain('服务端负责鉴权与检索')
    expect(chunks[1]?.charStart).toBe(text.indexOf('## 服务端'))
  })

  test('纯文本不把 # 当标题，按空行分段并合并到块内', () => {
    const text = '# 不是标题\n\n第二段内容。'
    const chunks = chunkDocument(text, { markdown: false })
    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.headingPath).toBe('')
    expect(chunks[0]?.content).toContain('# 不是标题')
    expect(chunks[0]?.content).toContain('第二段内容')
  })

  test('代码块整块保留，即使超过单块上限也不拆', () => {
    const body = Array.from({ length: 200 }, (_, i) => `const v${i} = ${i}`).join('\n')
    const text = `# 示例\n\n\`\`\`ts\n${body}\n\`\`\`\n\n尾段。`
    const chunks = chunkDocument(text, { markdown: true })

    const codeChunk = chunks.find((c) => c.content.includes('const v0'))
    expect(codeChunk?.content).toContain('const v199')
    expect(codeChunk!.content.length).toBeGreaterThan(1200)
    expect(codeChunk?.content.trimEnd().endsWith('```')).toBe(true)
  })

  test('表格视为整体，不与其他段落挤在同一块', () => {
    const text = ['# 数据', '', '| 名称 | 值 |', '| --- | --- |', '| 成本 | 12 |', '', '表后段落。'].join(
      '\n',
    )
    const chunks = chunkDocument(text, { markdown: true })
    const tableChunk = chunks.find((c) => c.content.includes('| 成本 |'))
    expect(tableChunk?.content).not.toContain('表后段落')
    expect(tableChunk?.content).toContain('| --- | --- |')
  })

  test('超长普通段落被切分，偏移与原文对得上', () => {
    const paragraph = '这是一段很长的说明。'.repeat(150)
    const text = `# 长文\n\n${paragraph}`
    const chunks = chunkDocument(text, { markdown: true })

    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(text.slice(chunk.charStart, chunk.charEnd).trim()).toBe(chunk.content)
      // 首块可能带上所属标题，允许标题长度的少量溢出
      expect(chunk.content.length).toBeLessThanOrEqual(1220)
    }
    expect(chunks.map((c) => c.seq)).toEqual(chunks.map((_, i) => i))
  })

  test('空文本返回空数组', () => {
    expect(chunkDocument('   \n\n  ', { markdown: true })).toEqual([])
  })
})
