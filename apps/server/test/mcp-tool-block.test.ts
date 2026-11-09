import { describe, expect, test } from 'bun:test'
import { extractToolRequests } from '../src/mcp/tool-block.js'

const block = (body: unknown) => '```zebby-tool\n' + String(body) + '\n```'

describe('zebby-tool 块解析', () => {
  test('尾部单块被采纳，正文保留', () => {
    const result = extractToolRequests(
      '我查一下最新资料。\n\n' +
        block('{"server":"搜索","tool":"web_search","arguments":{"query":"MCP"}}'),
    )
    expect(result.text).toBe('我查一下最新资料。')
    expect(result.requests).toEqual([
      { server: '搜索', tool: 'web_search', arguments: { query: 'MCP' } },
    ])
    expect(result.invalid).toBe(0)
    expect(result.stray).toBe(0)
  })

  test('连续多块按出现顺序保留，最多 4 个', () => {
    const one = block('{"server":"a","tool":"one","arguments":{}}')
    const two = block('{"server":"a","tool":"two","arguments":{}}')
    const three = block('{"server":"a","tool":"three","arguments":{}}')
    const four = block('{"server":"a","tool":"four","arguments":{}}')
    const five = block('{"server":"a","tool":"five","arguments":{}}')
    const result = extractToolRequests(['问题', one, two, three, four, five].join('\n\n'))
    expect(result.text).toBe('问题')
    expect(result.requests.map((r) => r.tool)).toEqual(['one', 'two', 'three', 'four'])
    expect(result.dropped).toBe(1)
  })

  test('容忍 Unicode 短横与大小写', () => {
    const result = extractToolRequests('正文\n```Zebby–Tool\n{"server":"s","tool":"t"}\n```')
    expect(result.requests).toHaveLength(1)
    expect(result.requests[0]!.arguments).toEqual({})
  })

  test('非法 JSON / 非对象参数只计数，不影响正文', () => {
    const broken = extractToolRequests('正文\n' + block('{不是 JSON'))
    expect(broken.text).toBe('正文')
    expect(broken.invalid).toBe(1)
    expect(broken.requests).toHaveLength(0)

    const wrongArgs = extractToolRequests('正文\n' + block('{"server":"s","tool":"t","arguments":[]}'))
    expect(wrongArgs.invalid).toBe(1)
  })

  test('正文中间的工具围栏整块剥离，不泄漏原始 JSON', () => {
    const raw = '开头' + block('{"server":"s","tool":"t"}') + '结尾'
    const result = extractToolRequests(raw)
    expect(result.text).toBe('开头结尾')
    expect(result.stray).toBe(1)
    expect(result.requests).toHaveLength(0)
  })

  test('块后换行跟一句短收尾：请求仍被采纳，收尾保留在正文', () => {
    const result = extractToolRequests(
      '我先查一下。\n' +
        block('{"server":"s","tool":"t","arguments":{"query":"x"}}') +
        '\n（正在执行）',
    )
    expect(result.requests).toHaveLength(1)
    expect(result.stray).toBe(0)
    expect(result.text).toContain('我先查一下。')
    expect(result.text).toContain('（正在执行）')
  })

  test('超长请求块判为非法', () => {
    const huge = block(
      JSON.stringify({ server: 's', tool: 't', arguments: { blob: 'x'.repeat(13000) } }),
    )
    expect(extractToolRequests(huge).invalid).toBe(1)
  })

  test('尾部围栏没闭合（输出被截断）时剥离残块并标记 truncated', () => {
    const cut = '```zebby-tool\n{"server":"内置工具","tool":"shell.run","arguments":{"command":"echo hi'
    const result = extractToolRequests('正文\n\n' + cut)
    expect(result.text).toBe('正文')
    expect(result.truncated).toBe(1)
    expect(result.requests).toHaveLength(0)
    expect(result.invalid).toBe(0)
  })
})
