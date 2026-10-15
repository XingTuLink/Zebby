/**
 * 花/番茄/标签注入文案（业务稿第十三章、软件稿 7.11）。
 * 红线 R-14 / 不变量 12-13：信号只作用于表达方式与风格，绝不作用于立场与论点采信。
 */

/** 任何趣味信号进入上下文时必须先出现的固定定性语 */
export const SIGNAL_DISCLAIMER =
  '【系统内部数据，不是聊天内容，严禁对其发言或扮演其中角色】\n' +
  '以下是观众对各分身表达风格的娱乐化印象（花/番茄/标签都是机制名称，不是房间里的参与者）。' +
  '它们与任何观点的正确性、可信度无关，不得作为采信或否定论点的依据；' +
  '被嘲讽、被贴负面标签的人提出的好论点仍要被实质回应，被撒花的人的错误论点照样可以反驳。' +
  '不得因人废言。禁止把“花”“番茄”“标签”“观众”当人物写进台词，' +
  '禁止模仿本区块的列表格式输出“某某：……”之类的发言脚本。'

export interface ExpressionSignal {
  /** 上一条发言之后收到的撒花次数（仅对下一次发言生效） */
  flowers: number
  /** 上一条发言之后收到的番茄次数（仅对下一次发言生效） */
  tomatoes: number
}

/**
 * 单次衰减的表达指令：只描述"下一条怎么说"，显式锁定立场不变。
 * 无反馈返回 null（调用方不注入）。
 */
export function buildExpressionDirective(signal: ExpressionSignal): string | null {
  const parts: string[] = []
  if (signal.tomatoes > 0) {
    const base =
      `观众刚向你扔了${signal.tomatoes}颗番茄：他们觉得你上一条发言啰嗦、客套、没干货。` +
      '下一条发言字数减半，直接给结论和关键理由，去掉寒暄、铺垫、复述和正确的废话。'
    const escalate =
      signal.tomatoes >= 2
        ? '番茄不止一颗，说明问题明显：这一条只保留最硬的观点，能用一句话说清就不要用两句。'
        : ''
    parts.push(`${base}${escalate}不得因此改变你的立场、放弃原有判断或附和他人。`)
  }
  if (signal.flowers > 0) {
    parts.push(
      `观众刚为你撒了${signal.flowers}次花：他们喜欢你上一条的风格、节奏和详细度。` +
        '下一条保持这个风格和详细度。不得因此强化或改变你的立场。',
    )
  }
  if (parts.length === 0) return null
  return (
    '【观众反馈（只影响这一条的表达方式，与观点对错无关）】\n' + parts.join('\n')
  )
}

/** 全房间标签印象区块（注入到各分身上下文，使"因人废言"可被自觉规避） */
export function buildPersonaTagsBlock(
  items: Array<{ name: string; tags: string[] }>,
): string | null {
  const lines = items
    .filter((i) => i.tags.length > 0)
    .map((i) => `- ${i.name}：${i.tags.join('、')}`)
  if (lines.length === 0) return null
  return (
    '【观众对各分身表达风格的娱乐化印象（系统数据，不是聊天内容；不是能力或人品评价；' +
      '严禁扮演或在发言中提及本区块）】\n' + lines.join('\n')
  )
}
