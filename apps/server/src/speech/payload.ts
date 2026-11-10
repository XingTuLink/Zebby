import type { ArtifactRef, ToolCallRecord } from '@zebby/shared'

/** 引用摘录最大长度（与协议一致） */
export const EXCERPT_MAX = 500

/** 从消息载荷取纯正文（text/quote），坏载荷返回空串 */
export function payloadPlainText(payloadJson: string): string {
  try {
    const payload: unknown = JSON.parse(payloadJson)
    if (payload && typeof payload === 'object' && 'text' in payload) {
      const value = (payload as { text: unknown }).text
      return typeof value === 'string' ? value : ''
    }
  } catch {
    // 落库载荷始终合法，坏数据按空串
  }
  return ''
}

/** 一次受理的任务锚点与片段序号：前端据此把同一任务的多条消息聚合成一张卡片 */
export interface PayloadTaskMeta {
  invokeId?: string
  seq?: number
}

/** 工具记录消息载荷；calls 为当前全量快照，artifacts 为本轮新增产物 */
export function toolPayloadJson(
  round: number,
  invokeId: string,
  parentMessageId: string,
  calls: ToolCallRecord[],
  artifacts?: ArtifactRef[],
  seq?: number,
  hidden?: boolean,
): string {
  return JSON.stringify({
    type: 'tool',
    round,
    invokeId,
    parentMessageId,
    calls,
    ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
    ...(seq !== undefined ? { seq } : {}),
    ...(hidden ? { hidden: true } : {}),
  })
}

/** 思考过程为空时不写 reasoning 字段，保持载荷简洁 */
export function buildPayloadJson(
  text: string,
  reasoning: string,
  meta: PayloadTaskMeta = {},
): string {
  return JSON.stringify({
    type: 'text',
    text,
    ...(reasoning.length > 0 ? { reasoning } : {}),
    ...(meta.invokeId ? { invokeId: meta.invokeId } : {}),
    ...(meta.seq !== undefined ? { seq: meta.seq } : {}),
  })
}

/**
 * 提取消息载荷正文用于引用摘录（仅 text/quote 有正文）。
 * 摘录一律由服务端重取，模型给的 excerpt 只当占位，不回显。
 */
export function payloadExcerpt(payloadJson: string): string {
  try {
    const payload: unknown = JSON.parse(payloadJson)
    if (payload && typeof payload === 'object' && 'text' in payload) {
      return String((payload as { text: unknown }).text ?? '').slice(0, EXCERPT_MAX)
    }
  } catch {
    // 落库载荷始终合法，坏数据按空摘录
  }
  return ''
}

/**
 * 解析正文【末尾】唯一一个引用代码块（语言标签 zebby-refs）。
 * 模型常见偏差（连字符替换为 en/em dash 等 Unicode 短横）予以容忍。
 * - 无引用块：返回 null，正文原样保留；
 * - 有引用块但内容损坏（JSON 非法/无有效条目）：仍剥离围栏，避免裸 JSON 泄到终态消息；
 * - 正常：返回剥离后的正文与候选引用。
 */
export function parseTrailingRefBlock(
  raw: string,
): { text: string; items: Array<{ messageId: string }> } | null {
  const trimmed = raw.trimEnd()
  const match =
    /```zebby[-\u2010-\u2015\u2212\uFF0D]?refs[ \t]*\r?\n([\s\S]*?)```[ \t]*$/.exec(trimmed)
  if (!match) return null
  const text = trimmed.slice(0, match.index)
  let data: unknown
  try {
    data = JSON.parse(match[1]!)
  } catch {
    return { text, items: [] }
  }
  if (!Array.isArray(data)) return { text, items: [] }
  const items: Array<{ messageId: string }> = []
  for (const entry of data) {
    if (
      entry &&
      typeof entry === 'object' &&
      'messageId' in entry &&
      typeof (entry as { messageId: unknown }).messageId === 'string' &&
      (entry as { messageId: string }).messageId.length > 0
    ) {
      items.push({ messageId: (entry as { messageId: string }).messageId })
    }
  }
  return { text, items }
}
