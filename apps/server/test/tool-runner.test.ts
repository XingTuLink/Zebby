import { describe, expect, test } from 'bun:test'
import { RESULT_INJECT_MAX, capResultTexts } from '../src/mcp/tool-runner.js'

describe('工具结果注入预算', () => {
  test('单条超过上限时截断并给出续读方式', () => {
    const text = 'a'.repeat(RESULT_INJECT_MAX + 100)
    const [capped] = capResultTexts([text])
    expect(capped!.length).toBeLessThan(text.length)
    expect(capped).toContain('已截断')
    expect(capped).toContain('fs.read')
  })

  test('单轮总量用完后，后续结果给出未注入说明', () => {
    const text = 'b'.repeat(RESULT_INJECT_MAX)
    const capped = capResultTexts([text, text], RESULT_INJECT_MAX)
    expect(capped[0]).toBe(text)
    expect(capped[1]).toContain('总量已达上限')
    expect(capped[1]).not.toContain('bbb')
  })
})
