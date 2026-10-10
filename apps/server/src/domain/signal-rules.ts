import { PERSONA_TAG_DISPLAY_LIMIT, PERSONA_TAG_TEXT_MAX } from '@zebby/shared'

/**
 * 分身标签规则（业务稿 13.2）：
 * - 标签描述表达风格，不描述智力、正确性、人品；
 * - 攻击性词表服务端持有（Q-16：预留热更位置，v0.1 用内置常量，不做重审核）。
 */
export const ABUSIVE_TAG_BLOCKLIST: readonly string[] = [
  // 智力/能力侮辱
  '弱智',
  '智障',
  '白痴',
  '蠢货',
  '蠢',
  '傻子',
  '傻',
  '脑残',
  '低能',
  '笨',
  // 人品/诚信攻击
  '骗子',
  '骗人',
  '撒谎',
  '人渣',
  '垃圾',
  '废物',
  '混蛋',
  '恶心',
  '狗东西',
  // 英文同类
  'stupid',
  'idiot',
  'moron',
  'dumb',
  'liar',
  'scammer',
  'trash',
]

/** emoji/杂项符号区间：保留正常文字，剥掉表情、图形、箭头与变体选择符 */
const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}]/gu

/** 归一化：剥 emoji/控制符 → 折叠空白 → trim → 长度上限；返回空串表示无效 */
export function normalizeTagText(raw: string): string {
  const stripped = raw.replace(EMOJI_RE, '').replace(/[\u0000-\u001F\u007F]/g, '')
  return stripped.replace(/\s+/g, ' ').trim().slice(0, PERSONA_TAG_TEXT_MAX)
}

/** 归一化键：展示文本基础上小写化（中英文均适用），用于同标签聚合 */
export function tagKeyOf(text: string): string {
  return text.toLocaleLowerCase('zh-CN')
}

/** 攻击性判定：归一化键命中词表子串即拦截（创建侧 + 展示侧共用同一口径） */
export function isAbusiveTag(key: string, blocklist: readonly string[] = ABUSIVE_TAG_BLOCKLIST): boolean {
  const k = key.toLocaleLowerCase('zh-CN')
  return blocklist.some((w) => k.includes(w.toLocaleLowerCase('zh-CN')))
}

export interface RankedTag {
  votes: number
  createdAt: number
}

/**
 * 不变量 15：最多展示 5 个；未撤销标签按票数 desc、createdAt asc 排序后截取。
 * 第 6+ 标签保留票数，将来票数上浮即可进入——本函数是唯一排序口径，便于表驱动单测。
 * rank 提取器让仓储行（createdAt 嵌套在 tag 上）与测试夹具共用同一实现。
 */
export function selectTopTags<T>(
  tags: readonly T[],
  rank: (tag: T) => RankedTag,
  limit: number = PERSONA_TAG_DISPLAY_LIMIT,
): T[] {
  return [...tags]
    .sort((a, b) => {
      const ra = rank(a)
      const rb = rank(b)
      return rb.votes - ra.votes || ra.createdAt - rb.createdAt
    })
    .slice(0, limit)
}
