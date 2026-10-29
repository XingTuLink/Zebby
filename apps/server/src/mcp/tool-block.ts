import { z } from 'zod'

/** 单轮最多采纳的工具请求数 */
export const TOOL_REQUESTS_PER_ROUND = 3
/** 单个请求块的正文上限（大脚本命令靠 fs.write 落盘，这里留出余量） */
const REQUEST_BODY_MAX = 12000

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

/**
 * 从模型输出中提取工具请求：
 * 1. 先从尾部连续剥离工具围栏块；
 * 2. 再把正文中间残留的工具围栏整块剥掉（内容丢弃），避免原始 JSON 上墙；
 * 3. 逐块做 schema 校验，非法块只计数、不影响正文。
 */
export function extractToolRequests(
  raw: string,
  maxCalls: number = TOOL_REQUESTS_PER_ROUND,
): ToolBlockExtraction {
  const trailing = new RegExp(
    '```(' + TAG_PATTERN + ')[ \\t]*\\r?\\n((?:(?!```)[\\s\\S])*)```[ \\t]*$',
    'i',
  )
  let text = raw.trimEnd()
  const bodies: string[] = []
  for (;;) {
    const match = trailing.exec(text)
    if (!match) break
    bodies.unshift(match[2]!.trim())
    text = text.slice(0, match.index).trimEnd()
  }

  const strayRe = new RegExp('```\\s*' + TAG_PATTERN + '[ \\t]*\\r?\\n[\\s\\S]*?```', 'gi')
  let stray = 0
  text = text.replace(strayRe, () => {
    stray += 1
    return ''
  })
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
