/**
 * 会议职能动作块（zebby-fac / zebby-board / zebby-draft）的尾部围栏解析。
 * 与引用块（zebby-refs）同一策略：
 * - 只认正文【最末尾】连续出现的围栏块；
 * - 容忍模型把连字符打成 en/em dash 等 Unicode 短横；
 * - 围栏损坏（非 JSON/校验失败）一律剥离围栏，正文降级为普通发言，绝不裸奔到读者侧。
 */

export const FUNCTION_TAGS = ['zebby-fac', 'zebby-board', 'zebby-draft', 'zebby-write'] as const
export type FunctionTag = (typeof FUNCTION_TAGS)[number]

export interface ExtractedBlock {
  tag: FunctionTag
  /** 围栏内原文；JSON 是否合法由调用方 zod 裁决 */
  body: string
}

/**
 * 从尾部连续剥离职能围栏块，返回剥离后的正文与块（按出现顺序）。
 * 非末尾位置出现的围栏不处理（视为正文内容）。
 */
export function extractTrailingFunctionBlocks(raw: string): {
  text: string
  blocks: ExtractedBlock[]
} {
  // zebby 与后缀之间的短横容忍常见 Unicode 替代
  const tagPattern = 'zebby[-\\u2010-\\u2015\\u2212\\uFF0D]?(?:fac|board|draft|write)'
  // body 不允许内含围栏，保证匹配在最近的闭合 ``` 收口，连续多块逐个剥离
  const fenceAtEnd = new RegExp(
    '```(' + tagPattern + ')[ \\t]*\\r?\\n((?:(?!```)[\\s\\S])*)```[ \\t]*$',
  )
  let text = raw.trimEnd()
  const found: ExtractedBlock[] = []
  for (;;) {
    const match = fenceAtEnd.exec(text)
    if (!match) break
    const rawTag = match[1]!
    const tag = normalizeTag(rawTag)
    if (!tag) break
    found.unshift({ tag, body: match[2]!.trim() })
    text = text.slice(0, match.index).trimEnd()
  }
  return { text, blocks: found }
}

function normalizeTag(rawTag: string): FunctionTag | null {
  if (/fac$/i.test(rawTag)) return 'zebby-fac'
  if (/board$/i.test(rawTag)) return 'zebby-board'
  if (/draft$/i.test(rawTag)) return 'zebby-draft'
  if (/write$/i.test(rawTag)) return 'zebby-write'
  return null
}
