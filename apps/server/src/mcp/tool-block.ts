import { TOOL_CALLS_PER_ROUND_DEFAULT } from '@zebby/shared'
import { TOOL_REQUEST_BODY_MAX } from '@zebby/prompts'
import { z } from 'zod'

/** 单轮最多采纳的工具请求数 */
export const TOOL_REQUESTS_PER_ROUND = TOOL_CALLS_PER_ROUND_DEFAULT
/** 单个请求块的正文上限（大脚本命令靠 fs.write 落盘，这里留出余量）；与提示词同源 */
const REQUEST_BODY_MAX = TOOL_REQUEST_BODY_MAX
/** 块后单独一行收尾语的字数上限：模型常写"（正在执行）"这类收尾，不该把请求作废 */
const TAIL_SLACK = 40

/** 短横容忍字符类：模型常把连字符打成 en/em dash、减号或全角横线 */
const DASH = '[-\\u2010-\\u2015\\u2212\\uFF0D]?'
const TAG_PATTERN = `zebby${DASH}tool`

const requestSchema = z
  .object({
    server: z.string().trim().min(1).max(120),
    tool: z.string().trim().min(1).max(120),
    arguments: z.record(z.unknown()).optional(),
  })
  .strip()

export interface ToolRequest {
  server: string
  tool: string
  arguments: Record<string, unknown>
  /** 原生 function calling 的调用 id；文本围栏路径没有这个字段 */
  id?: string
  /** 原生调用的函数名（回填 assistant 消息时必须原样带回） */
  nativeName?: string
}

export interface ToolBlockExtraction {
  /** 剥离工具块后的正文 */
  text: string
  /** 合法请求（最多 3 个） */
  requests: ToolRequest[]
  /** 围栏内 JSON 非法或字段不合规的块数 */
  invalid: number
  /** 超过单轮上限被丢弃的请求数 */
  dropped: number
  /** 出现在正文中间、被强制剥离的围栏数 */
  stray: number
  /** 尾部工具块没有闭合（通常是输出撞上长度上限被截断），已从正文剥离 */
  truncated: number
}

/** 块后是否还能算有效调用：空尾，或换行之后只有一句短收尾（同行紧接正文则不算） */
function tailAllowsRequest(after: string): boolean {
  if (after.trim().length === 0) return true
  return /^\r?\n/.test(after) && after.trim().length <= TAIL_SLACK
}

/**
 * 从模型输出中提取工具请求：
 * 1. 从尾部往前识别可执行的连续围栏块：块之间只允许空白，最后一块之后允许
 *    空行 + 一句短收尾（模型常写"（正在执行）"，以前会让整次调用作废）；
 * 2. 其余围栏块（正文中间、或块后同行紧接正文）整块剥掉、计为 stray，
 *    避免原始 JSON 上墙，也不执行可能被引用的示例；
 * 3. 逐块做 schema 校验，非法块只计数、不影响正文。
 */
export function extractToolRequests(
  raw: string,
  maxCalls: number = TOOL_REQUESTS_PER_ROUND,
): ToolBlockExtraction {
  let text = raw.trimEnd()
  const blockRe = new RegExp(
    '```(' + TAG_PATTERN + ')[ \\t]*\\r?\\n((?:(?!```)[\\s\\S])*)```',
    'gi',
  )
  const blocks: Array<{ start: number; end: number; body: string }> = []
  for (const match of text.matchAll(blockRe)) {
    const index = match.index ?? 0
    blocks.push({ start: index, end: index + match[0].length, body: (match[2] ?? '').trim() })
  }

  const accepted: boolean[] = new Array(blocks.length).fill(false)
  let stray = 0
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!
    accepted[i] =
      i === blocks.length - 1
        ? tailAllowsRequest(text.slice(block.end))
        : accepted[i + 1] === true &&
          text.slice(block.end, blocks[i + 1]!.start).trim().length === 0
    if (!accepted[i]) stray += 1
  }

  // 从后往前删除，保证前面的索引仍然有效；被采纳块按出现顺序收集
  const bodies: string[] = []
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!
    if (accepted[i]) bodies.unshift(block.body)
    text = text.slice(0, block.start) + text.slice(block.end)
  }
  text = text.trim()

  // 没有闭合围栏的残块：模型输出被长度上限截断时常见，从正文剥离并单独计数，
  // 由调用方给出可见说明，而不是把半截 JSON 当正文上墙
  const danglingRe = new RegExp('```\\s*' + TAG_PATTERN + '[ \\t]*\\r?\\n[\\s\\S]*$', 'i')
  let truncated = 0
  const dangling = danglingRe.exec(text)
  if (dangling) {
    truncated = 1
    text = text.slice(0, dangling.index).trim()
  }

  const requests: ToolRequest[] = []
  let invalid = 0
  let dropped = 0
  for (const body of bodies) {
    if (body.length > REQUEST_BODY_MAX) {
      invalid += 1
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      invalid += 1
      continue
    }
    const result = requestSchema.safeParse(parsed)
    if (!result.success) {
      invalid += 1
      continue
    }
    if (requests.length >= maxCalls) {
      dropped += 1
      continue
    }
    requests.push({
      server: result.data.server,
      tool: result.data.tool,
      arguments: (result.data.arguments ?? {}) as Record<string, unknown>,
    })
  }

  return { text, requests, invalid, dropped, stray, truncated }
}
