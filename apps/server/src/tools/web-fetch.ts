import { isIP } from 'node:net'
import TurndownService from 'turndown'
import type { Repositories } from '@zebby/db'
import type { BuiltinToolContext, BuiltinToolResult } from './common.js'
import { builtinError } from './common.js'

/** 请求超时 */
const FETCH_TIMEOUT_MS = 15_000
/** 响应体大小上限（5MB），超出截断 */
const MAX_BODY_BYTES = 5 * 1024 * 1024
/** 正文输出上限（给模型的） */
const MAX_OUTPUT_CHARS = 120_000

/** SSRF 防护：内网/回环/链路本地 IP 段 */
const BLOCKED_RANGES = [
  // IPv4
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '0.0.0.0/8',
  '100.64.0.0/10',
  '198.18.0.0/15',
  // IPv6
  '::1/128',
  'fc00::/7',
  'fe80::/10',
]

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '_',
})
// 忽略 script/style 标签
turndown.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas'])

/** CIDR → 子网掩码整数 */
function cidrToMask(cidr: number): bigint {
  if (cidr <= 0) return 0n
  if (cidr >= 128) return (1n << 128n) - 1n
  return ((1n << BigInt(cidr)) - 1n) << BigInt(128 - cidr)
}

/** IP 字符串 → 128 位 bigint（IPv4 自动映射到 IPv6 兼容段 ::ffff:x.x.x.x） */
function ipToBigint(ip: string): bigint | null {
  if (isIP(ip) === 4) {
    const parts = ip.split('.')
    if (parts.length !== 4) return null
    const nums = parts.map((n) => parseInt(n, 10))
    if (nums.some((p) => isNaN(p) || p < 0 || p > 255)) return null
    const [p0, p1, p2, p3] = nums
    return (0xffffn << 32n) | BigInt(((p0 ?? 0) << 24) | ((p1 ?? 0) << 16) | ((p2 ?? 0) << 8) | (p3 ?? 0))
  }
  if (isIP(ip) === 6) {
    const normalized = normalizeV6(ip)
    if (!normalized) return null
    const groups = normalized.split(':')
    if (groups.length !== 8) return null
    let result = 0n
    for (const g of groups) {
      const n = parseInt(g, 16)
      if (isNaN(n) || n < 0 || n > 0xffff) return null
      result = (result << 16n) | BigInt(n)
    }
    return result
  }
  return null
}

function normalizeV6(ip: string): string | null {
  const expanded = ip.includes('::')
    ? ip.replace('::', ':'.repeat(9 - ip.split(':').filter(Boolean).length))
    : ip
  const groups = expanded.split(':')
  if (groups.length !== 8) return null
  return groups.map((g) => g.padStart(4, '0')).join(':')
}

function ipInRanges(ip: string): boolean {
  const big = ipToBigint(ip)
  if (big === null) return true // 解析失败保守拦截
  for (const range of BLOCKED_RANGES) {
    const [net, cidrStr] = range.split('/')
    if (!net || !cidrStr) continue
    const cidr = parseInt(cidrStr, 10)
    const netBig = ipToBigint(net)
    if (netBig === null) continue
    const mask = cidrToMask(cidr)
    if ((big & mask) === (netBig & mask)) return true
  }
  return false
}

/** SSRF 校验：URL 协议和主机 IP 段 */
function validateUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'URL 格式无效' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: '仅支持 http / https 协议' }
  }
  const hostname = url.hostname
  const asIp = isIP(hostname)
  if (asIp) {
    if (ipInRanges(hostname)) {
      return { ok: false, reason: '目标地址在内网段，出于安全考虑不允许访问' }
    }
  }
  // 域名不做 DNS 解析（避免 TOCTOU 和额外延迟），只拦明显的 localhost 字样
  const lower = hostname.toLowerCase()
  if (lower === 'localhost' || lower.endsWith('.local')) {
    return { ok: false, reason: '目标地址在内网段，出于安全考虑不允许访问' }
  }
  return { ok: true, url }
}

/** 根据 Content-Type 判断类型 */
function classify(contentType: string): 'html' | 'markdown' | 'text' | 'json' | 'binary' {
  const ct = contentType.toLowerCase()
  if (ct.includes('html')) return 'html'
  if (ct.includes('markdown') || ct.includes('text/md')) return 'markdown'
  if (ct.includes('json')) return 'json'
  if (ct.startsWith('text/')) return 'text'
  return 'binary'
}

/** 从 Content-Type 头里提取 charset，返回规范化的解码器 label（如 'gbk'、'utf-8'） */
function extractCharsetFromContentType(contentType: string): string | null {
  const m = contentType.match(/charset\s*=\s*['"]?([a-zA-Z0-9_\-:.]+)['"]?/i)
  if (!m) return null
  return normalizeCharset(m[1]!).toLowerCase()
}

/** 从 HTML meta charset 标签里提取，返回规范化的解码器 label */
function extractCharsetFromHtml(html: string): string | null {
  const m = html.match(/<meta[^>]+charset\s*=\s*['"]?([a-zA-Z0-9_\-:.]+)['"]?/i)
  if (!m) return null
  return normalizeCharset(m[1]!).toLowerCase()
}

/** 把各种别名（gb2312、gb_2312-80、ms936）规范化成 TextDecoder 能识别的 label */
function normalizeCharset(raw: string): string {
  const lower = raw.toLowerCase().trim()
  // TextDecoder 标准 label：https://encoding.spec.whatwg.org/
  // 常见别名 → 标准名
  const aliases: Record<string, string> = {
    gb2312: 'gbk',
    'gb_2312': 'gbk',
    'gb_2312-80': 'gbk',
    ms936: 'gbk',
    'x-gbk': 'gbk',
    gb18030: 'gb18030',
    'gb_18030-2000': 'gb18030',
    'shift_jis': 'shift-jis',
    sjis: 'shift-jis',
    'euc-kr': 'euc-kr',
    'iso-2022-kr': 'euc-kr',
    big5: 'big5',
    'x-big5': 'big5',
    windows1251: 'windows-1251',
    windows1252: 'windows-1252',
    cp1251: 'windows-1251',
    cp1252: 'windows-1252',
  }
  return aliases[lower] ?? lower
}

/** 尝试用给定 label 解码 buf，失败则 fallback utf-8 */
function decodeWithFallback(buf: Uint8Array, label: string): { text: string; used: string } {
  try {
    const dec = new TextDecoder(label as never, { fatal: true })
    return { text: dec.decode(buf), used: label }
  } catch {
    // label 不被支持或解码报错 → 再试 relaxed 模式（非法字符替换）
    try {
      const dec = new TextDecoder(label as never)
      return { text: dec.decode(buf), used: `${label}(relaxed)` }
    } catch {
      // 最终 fallback utf-8
      return { text: new TextDecoder('utf-8').decode(buf), used: 'utf-8(fallback)' }
    }
  }
}

/** 从 HTML 里尽量提 title */
function extractTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([^<]*?)<\/title>/i)
  if (!m) return null
  const text = m[1]
  return text ? text.trim() || null : null
}

export async function webFetch(
  _repos: Repositories,
  _filesDir: string,
  _context: BuiltinToolContext,
  args: Record<string, unknown>,
): Promise<BuiltinToolResult> {
  const urlArg = typeof args.url === 'string' ? args.url.trim() : ''
  if (!urlArg) return builtinError('缺少参数 url（要访问的网页地址）')

  const validated = validateUrl(urlArg)
  if (!validated.ok) return builtinError(validated.reason)

  const { url } = validated
  const maxBytes =
    typeof args.maxBytes === 'number' && Number.isFinite(args.maxBytes)
      ? Math.min(MAX_BODY_BYTES, Math.max(1024, Math.trunc(args.maxBytes)))
      : MAX_BODY_BYTES

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Zebby-WebFetch/1.0 (+local)',
        Accept: 'text/html,application/xhtml+xml,text/markdown,application/json;q=0.9,*/*;q=0.1',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      redirect: 'follow',
    })
  } catch (err) {
    clearTimeout(timer)
    if ((err as { name?: string })?.name === 'AbortError') {
      return builtinError(`请求超时（${FETCH_TIMEOUT_MS}ms）`)
    }
    return builtinError(err instanceof Error ? err.message : String(err))
  }
  clearTimeout(timer)

  if (!response.ok) {
    return builtinError(`HTTP ${response.status} ${response.statusText}`)
  }

  const finalUrl = response.url || url.toString()
  const contentType = response.headers.get('content-type') || 'text/plain'
  const contentLengthHeader = response.headers.get('content-length')
  const contentLength = contentLengthHeader ? parseInt(contentLengthHeader, 10) : NaN
  if (!isNaN(contentLength) && contentLength > maxBytes) {
    return builtinError(
      `响应体 ${contentLength} 字节超过上限 ${maxBytes}，拒绝下载（可以调大 maxBytes 参数）`,
    )
  }

  const type = classify(contentType)
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body?.getReader()
  if (!reader) return builtinError('响应体无法读取')

  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      total += value.length
      if (total > maxBytes) {
        truncated = true
        break
      }
    }
  } catch (err) {
    return builtinError(err instanceof Error ? err.message : String(err))
  }

  const buf = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    buf.set(c, offset)
    offset += c.length
  }

  // 编码检测和文本解码
  let charsetUsed = 'utf-8'
  let rawText: string
  if (type === 'html') {
    // HTML：先拿 UTF-8 试着解一版来读 meta charset 标签
    const utf8Preview = new TextDecoder('utf-8', { fatal: false }).decode(buf)
    const declared = extractCharsetFromContentType(contentType) ?? extractCharsetFromHtml(utf8Preview)
    const label = declared ?? 'utf-8'
    const decoded = decodeWithFallback(buf, label)
    rawText = decoded.text
    charsetUsed = decoded.used
  } else if (type === 'markdown' || type === 'text' || type === 'json') {
    // 纯文本类：Content-Type charset 优先，没有默认 utf-8
    const declared = extractCharsetFromContentType(contentType) ?? 'utf-8'
    const decoded = decodeWithFallback(buf, declared)
    rawText = decoded.text
    charsetUsed = decoded.used
  } else {
    rawText = ''
  }

  let bodyText: string
  let title: string | null = null

  if (type === 'html') {
    title = extractTitle(rawText)
    const markdown = turndown.turndown(rawText)
    bodyText = markdown
  } else if (type === 'markdown' || type === 'text' || type === 'json') {
    bodyText = rawText
  } else {
    // binary：给个头部提示
    const headBytes = buf.slice(0, 64)
    const hex = Array.from(headBytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
    bodyText = `（二进制文件，Content-Type: ${contentType}）\n\n头部字节预览：${hex}`
  }

  // 正文截断
  if (bodyText.length > MAX_OUTPUT_CHARS) {
    bodyText = bodyText.slice(0, MAX_OUTPUT_CHARS) + '\n…（正文已截断）'
  }

  const parts: string[] = []
  parts.push(`已读取 ${finalUrl}`)
  if (title) parts.push(`标题：${title}`)
  parts.push(
    `Content-Type：${contentType} | 编码：${charsetUsed} | 大小：${total} 字节${
      truncated ? '（已截断至 ' + maxBytes + ' 字节）' : ''
    }`,
  )
  parts.push('')
  parts.push(bodyText)

  return { text: parts.join('\n'), isError: false }
}
