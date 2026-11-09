/**
 * 前端错误落盘：POST /api/client-logs → `<dataDir>/logs/web.log`。
 *
 * 安全边界：
 * - 前端上报内容一律视为不可信数据，这里再脱敏一次（复用 log-sanitize 的同一套规则）；
 * - 只接受白名单字段，单条长度硬截断，正文/输入/表单值/URL 不在协议里，服务端也不落；
 * - 同一会话同一指纹在时间窗内只落一条并累加次数，窗口结束时补一条聚合计数；
 * - 每会话总条数、全局与单 IP 速率都有硬上限，超限静默丢弃；
 * - 写入失败静默降级：日志采集绝不能引发新的错误循环。
 */

import type { ClientLogEntry, ClientLogReport } from '@zebby/shared'
import { fingerprintLogText, redactLogText } from './log-sanitize.js'
import { logStamp } from './logging.js'

/** 同一指纹的合并窗口：窗口内只落一条，窗口结束时补聚合计数 */
export const WEB_LOG_MERGE_WINDOW_MS = 60_000
/** 单个前端会话最多接受多少条（含被合并的重复次数） */
export const WEB_LOG_MAX_PER_SESSION = 200
/** 全局每分钟最多接受多少条 */
export const WEB_LOG_RATE_PER_MINUTE = 120
/** 单个 IP 每分钟最多接受多少条 */
export const WEB_LOG_IP_RATE_PER_MINUTE = 30
/** 会话状态空闲多久后回收，避免内存随页面数量累积 */
const WEB_LOG_SESSION_IDLE_MS = 10 * 60_000

/** 落盘前的字段上限（前端协议上限更宽松，服务端再收一次） */
const MESSAGE_MAX = 300
const STACK_MAX = 1200
const COMPONENT_STACK_MAX = 600
const ROUTE_MAX = 120
const VERSION_MAX = 40

type WebLogLevel = 'INFO' | 'WARN' | 'ERROR'

interface NormalizedEntry {
  kind: ClientLogEntry['kind']
  level: WebLogLevel
  route: string
  message: string
  stack: string
  componentStack: string
  status: number | null
  version: string
  fingerprint: string
}

interface Aggregate {
  kind: ClientLogEntry['kind']
  fingerprint: string
  level: WebLogLevel
  route: string
  message: string
  version: string
  count: number
  windowStart: number
}

interface SessionState {
  accepted: number
  lastSeen: number
}

interface WindowCounter {
  start: number
  count: number
}

export interface WebLogMeta {
  /** 请求来源标识；本地/局域网部署按 IP 限速 */
  ip: string
}

export interface WebLogAcceptResult {
  accepted: number
  dropped: number
  /** 本次实际写入 web.log 的行数（含窗口结束补写的聚合行） */
  written: number
}

export interface WebLogSinkOptions {
  write: (line: string) => void
  now?: () => number
  mergeWindowMs?: number
  maxPerSession?: number
  ratePerMinute?: number
  ipRatePerMinute?: number
}

export interface WebLogSink {
  accept(report: ClientLogReport, meta: WebLogMeta): WebLogAcceptResult
}

/** 折成单行：日志解析按“一行一条”处理，堆栈里的换行用可见符号代替 */
function oneLine(text: string): string {
  return text.replace(/\r?\n/g, ' ⏎ ').replace(/\s+/g, ' ').trim()
}

/** 先脱敏再截断：先截断可能把密钥截成半截而绕过规则 */
function safeField(raw: string | undefined, max: number): string {
  if (!raw) return ''
  const redacted = redactLogText(oneLine(raw))
  return redacted.length > max ? `${redacted.slice(0, Math.max(0, max - 1))}…` : redacted
}

function levelOf(kind: ClientLogEntry['kind'], status: number | undefined): WebLogLevel {
  if (kind === 'request-failed') return (status ?? 0) >= 500 ? 'ERROR' : 'WARN'
  if (kind === 'resource-error') return 'WARN'
  return 'ERROR'
}

function normalize(raw: ClientLogEntry, appVersion: string): NormalizedEntry {
  const message = safeField(raw.message, MESSAGE_MAX)
  const route = safeField(raw.route, ROUTE_MAX).split(/[?#]/)[0] ?? ''
  // 指纹只取稳定形状：错误信息里的 id、时间、数字不影响合并
  const fingerprint = fingerprintLogText(`${raw.kind} ${route} ${message}`)
  return {
    kind: raw.kind,
    level: levelOf(raw.kind, raw.status),
    route,
    message,
    stack: safeField(raw.stack, STACK_MAX),
    componentStack: safeField(raw.componentStack, COMPONENT_STACK_MAX),
    status: typeof raw.status === 'number' ? raw.status : null,
    version: safeField(appVersion, VERSION_MAX),
    fingerprint,
  }
}

function entryLine(entry: NormalizedEntry, count: number, aggregated: boolean): string {
  const parts = [
    `${logStamp()} [${entry.level}] [web]`,
    `kind=${entry.kind}`,
    `fp=${entry.fingerprint}`,
    `count=${count}`,
  ]
  if (aggregated) parts.push('aggregated=1')
  parts.push(`ver=${entry.version || '-'}`)
  parts.push(`route=${entry.route || '-'}`)
  if (entry.status !== null) parts.push(`status=${entry.status}`)
  parts.push(`msg=${entry.message}`)
  if (entry.stack) parts.push(`stack=${entry.stack}`)
  if (entry.componentStack) parts.push(`cstack=${entry.componentStack}`)
  return `${parts.join(' ')}\n`
}

function aggregateLine(aggregate: Aggregate): string {
  const entry: NormalizedEntry = {
    kind: aggregate.kind,
    level: aggregate.level,
    route: aggregate.route,
    message: aggregate.message,
    stack: '',
    componentStack: '',
    status: null,
    version: aggregate.version,
    fingerprint: aggregate.fingerprint,
  }
  return entryLine(entry, aggregate.count, true)
}

export function createWebLogSink(options: WebLogSinkOptions): WebLogSink {
  const now = options.now ?? (() => Date.now())
  const mergeWindowMs = options.mergeWindowMs ?? WEB_LOG_MERGE_WINDOW_MS
  const maxPerSession = options.maxPerSession ?? WEB_LOG_MAX_PER_SESSION
  const ratePerMinute = options.ratePerMinute ?? WEB_LOG_RATE_PER_MINUTE
  const ipRatePerMinute = options.ipRatePerMinute ?? WEB_LOG_IP_RATE_PER_MINUTE

  const aggregates = new Map<string, Aggregate>()
  const sessions = new Map<string, SessionState>()
  const globalCounter: WindowCounter = { start: now(), count: 0 }
  const ipCounters = new Map<string, WindowCounter>()

  /** 写入失败静默忽略：日志采集自身不能产生新错误 */
  const emit = (line: string): number => {
    try {
      options.write(line)
      return 1
    } catch {
      return 0
    }
  }

  /** 滑窗计数：过期即重置 */
  const take = (counter: WindowCounter, limit: number, at: number): boolean => {
    if (at - counter.start >= 60_000) {
      counter.start = at
      counter.count = 0
    }
    if (counter.count >= limit) return false
    counter.count += 1
    return true
  }

  /** 窗口结束的聚合行与空闲会话回收 */
  const sweep = (at: number): void => {
    for (const [key, aggregate] of aggregates) {
      if (at - aggregate.windowStart < mergeWindowMs) continue
      if (aggregate.count > 1) emit(aggregateLine(aggregate))
      aggregates.delete(key)
    }
    for (const [sessionId, state] of sessions) {
      if (at - state.lastSeen > WEB_LOG_SESSION_IDLE_MS) sessions.delete(sessionId)
    }
  }

  return {
    accept(report: ClientLogReport, meta: WebLogMeta): WebLogAcceptResult {
      const at = now()
      sweep(at)

      const sessionId = report.sessionId
      const session = sessions.get(sessionId) ?? { accepted: 0, lastSeen: at }
      session.lastSeen = at
      sessions.set(sessionId, session)

      let accepted = 0
      let dropped = 0
      let written = 0
      for (const raw of report.entries) {
        if (session.accepted >= maxPerSession) {
          dropped += 1
          continue
        }
        const ipCounter = ipCounters.get(meta.ip) ?? { start: at, count: 0 }
        ipCounters.set(meta.ip, ipCounter)
        if (!take(ipCounter, ipRatePerMinute, at) || !take(globalCounter, ratePerMinute, at)) {
          dropped += 1
          continue
        }

        session.accepted += 1
        accepted += 1
        const entry = normalize(raw, report.appVersion)
        const key = `${sessionId}\u0000${entry.fingerprint}`
        const existing = aggregates.get(key)
        if (existing) {
          existing.count += 1
          continue
        }
        aggregates.set(key, {
          kind: entry.kind,
          fingerprint: entry.fingerprint,
          level: entry.level,
          route: entry.route,
          message: entry.message,
          version: entry.version,
          count: 1,
          windowStart: at,
        })
        written += emit(entryLine(entry, 1, false))
      }
      return { accepted, dropped, written }
    },
  }
}
