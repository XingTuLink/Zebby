import { describe, expect, test } from 'bun:test'
import {
  ABUSIVE_TAG_BLOCKLIST,
  isAbusiveTag,
  normalizeTagText,
  selectTopTags,
  tagKeyOf,
} from '../src/domain/signal-rules.js'

describe('标签归一化', () => {
  test('trim + 折叠空白 + 长度上限', () => {
    expect(normalizeTagText('  死板   话密 ')).toBe('死板 话密')
    expect(normalizeTagText('a'.repeat(50)).length).toBe(20)
  })

  test('剥除 emoji 但保留文字', () => {
    expect(normalizeTagText('死板😶‍🌫️!!')).toBe('死板!!')
    expect(normalizeTagText('😀😀')).toBe('')
  })

  test('归一化键小写化', () => {
    expect(tagKeyOf('Wordy 话密')).toBe('wordy 话密')
  })
})

describe('攻击性标签拦截（创建/展示同口径）', () => {
  test.each([
    ['弱智'],
    ['你个骗子'],
    ['stupid bot'],
    ['笨笨的'],
    ['LIAR'],
  ])('拦截：%s', (text) => {
    expect(isAbusiveTag(tagKeyOf(text))).toBe(true)
  })

  test.each([['死板'], ['话密'], ['太官方'], ['啰嗦'], ['sharp']])('放行风格描述：%s', (text) => {
    expect(isAbusiveTag(tagKeyOf(text))).toBe(false)
  })

  test('词表非空且覆盖中英文人格/智力攻击', () => {
    expect(ABUSIVE_TAG_BLOCKLIST.length).toBeGreaterThan(10)
  })
})

describe('selectTopTags（不变量 15）', () => {
  const tag = (id: string, votes: number, createdAt: number) => ({ id, votes, createdAt })

  test('票数降序，同票按创建时间升序', () => {
    const tags = [tag('a', 1, 300), tag('b', 3, 200), tag('c', 3, 100), tag('d', 2, 50)]
    expect(selectTopTags(tags, (t) => t).map((t) => t.id)).toEqual(['c', 'b', 'd', 'a'])
  })

  test('最多展示 5 个，第 6 个被截掉但输入不被修改', () => {
    const tags = Array.from({ length: 8 }, (_, i) => tag(`t${i}`, 8 - i, i))
    const top = selectTopTags(tags, (t) => t)
    expect(top.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3', 't4'])
    expect(tags).toHaveLength(8)
  })

  test('第 6 名票数上浮后可进入（重算即可）', () => {
    const tags = [
      tag('t0', 5, 0),
      tag('t1', 4, 1),
      tag('t2', 3, 2),
      tag('t3', 2, 3),
      tag('t4', 1, 4),
      tag('t5', 1, 5),
    ]
    expect(selectTopTags(tags, (t) => t).map((t) => t.id)).not.toContain('t5')
    tags[5]!.votes = 6
    expect(selectTopTags(tags, (t) => t)[0]!.id).toBe('t5')
  })

  test('空列表安全', () => {
    expect(selectTopTags([], (t) => t)).toEqual([])
  })
})
