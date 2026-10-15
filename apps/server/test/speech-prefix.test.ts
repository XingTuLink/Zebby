import { describe, expect, test } from 'bun:test'
import { stripRepeatedSpeakerPrefix } from '../src/speech/invoke.js'

describe('stripRepeatedSpeakerPrefix · 模型复读前缀清洗', () => {
  test('剥除会议轨复读的 [消息ID] 自己名字： 前缀', () => {
    const raw = '[44fde4c7-301e-4d3e-9917-01daee02ceb1] 点点：心情挺好，脑子里点子正在冒泡呢。'
    expect(stripRepeatedSpeakerPrefix(raw, '点点')).toBe('心情挺好，脑子里点子正在冒泡呢。')
  })

  test('剥除自由轨复读的 自己名字： 前缀（全角/半角冒号、首尾空白）', () => {
    expect(stripRepeatedSpeakerPrefix('点点：你好呀', '点点')).toBe('你好呀')
    expect(stripRepeatedSpeakerPrefix('  点点: 你好呀', '点点')).toBe('你好呀')
    expect(stripRepeatedSpeakerPrefix('\n点点：\n你好呀', '点点')).toBe('你好呀')
  })

  test('只有 ID 没有名字的复读也剥除', () => {
    expect(stripRepeatedSpeakerPrefix('[abc-12_3] 正文在此', '点点')).toBe('正文在此')
  })

  test('正文原样保留：无前缀、方括号中文标注、他人名字引文', () => {
    expect(stripRepeatedSpeakerPrefix('正事什么时候上场？', '点点')).toBe('正事什么时候上场？')
    // 中文方括号标注不是历史行格式，不动
    expect(stripRepeatedSpeakerPrefix('[需求] 这一节要补用例', '点点')).toBe('[需求] 这一节要补用例')
    // 开头是别的分身的名字：不替别人的引文动刀
    expect(stripRepeatedSpeakerPrefix('刺刺：我反对这个方案', '点点')).toBe('刺刺：我反对这个方案')
  })

  test('名字含正则元字符时按字面匹配', () => {
    expect(stripRepeatedSpeakerPrefix('A·B (主)：开聊', 'A·B (主)')).toBe('开聊')
    // 元字符不得扩大匹配
    expect(stripRepeatedSpeakerPrefix('AXB：不开聊', 'A·B (主)')).toBe('AXB：不开聊')
  })

  test('前缀只剥离开头一处，正文内部的同类文本保留', () => {
    expect(stripRepeatedSpeakerPrefix('点点：第一句。点点：第二句。', '点点')).toBe(
      '第一句。点点：第二句。',
    )
  })
})
