/**
 * 前端错误采集：只收界面层故障（白屏、组件崩溃、点击无反应、接口/资源失败），
 * 写入本机 web.log，不上传外部。所有失败路径静默降级，采集本身绝不抛出。
 *
 * 隐私边界：
 * - 只报错误信息、堆栈、组件栈、路由模板、应用版本与时间；
 * - 不上报用户输入、消息正文、表单值、文件路径、URL 查询串与请求体；
 * - 路由里的长 id / 邀请 token 统一折叠为 :id，避免把链接凭据写进日志。
 */

import type { ClientLogEntry, ClientLogReport } from '@zebby/shared'

/** 构建时由 vite define 注入（apps/web/package.json 的 version） */
declare const __APP_VERSION__: string

const ENDPOINT = '/api/client-logs'
const ENABLED_KEY = 'zebby.webLog.enabled'
const SESSION_KEY = 'zebby.webLog.session'
/** 攒批间隔与批大小：避免每次错误都发一次请求 */
const FLUSH_DELAY_MS = 5_000
const FLUSH_BATCH = 20
/** 单会话最多上报条数（服务端还会再限一次） */
const MAX_SENT_PER_SESSION = 120
/** 同一错误在客户端先去重，减少无效流量 */
const DEDUPE_WINDOW_MS = 10_000
const MAX_RECENT = 200

let installed = false
let queue: ClientLogEntry[] = []
let sent = 0
let timer: ReturnType<typeof setTimeout> | null = null
const recent = new Map<string, number>()
let sessionId = ''

/** 默认开启；localStorage 不可用时也按开启处理 */
export function isWebLogEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== '0'
  } catch {
    return true
  }
}

export function setWebLogEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0')
  } catch {
    // 忽略持久化失败
  }
  if (!enabled) {
    queue = []
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
}

function currentSessionId(): string {
  if (sessionId) return sessionId
  try {
    const saved = sessionStorage.getItem(SESSION_KEY)
    if (saved) {
      sessionId = saved
      return sessionId
    }
    sessionId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    sessionStorage.setItem(SESSION_KEY, sessionId)
  } catch {
    sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
  return sessionId
}

/** 路由模板：去掉查询串，把长 id / 邀请 token 折叠掉 */
function currentRoute(): string {
  try {
    const path = window.location.pathname || '/'
    return path
      .split('/')
      .map((segment) => (/^[A-Za-z0-9_-]{16,}$/.test(segment) ? ':id' : segment))
      .join('/')
      .slice(0, 120)
  } catch {
    return '/'
  }
}

function clip(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, max) : undefined
}

function enqueue(entry: ClientLogEntry): void {
  try {
    if (!isWebLogEnabled()) return
    if (sent + queue.length >= MAX_SENT_PER_SESSION) return
    const fingerprint = `${entry.kind}|${entry.route ?? ''}|${entry.message}`
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '<id>')
      .replace(/\d+/g, '<n>')
      .slice(0, 200)
    const now = Date.now()
    const last = recent.get(fingerprint)
    if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return
    if (recent.size >= MAX_RECENT) recent.clear()
    recent.set(fingerprint, now)

    queue.push(entry)
    if (queue.length >= FLUSH_BATCH) flush(false)
    else schedule()
  } catch {
    // 采集失败静默
  }
}

function schedule(): void {
  if (timer !== null) return
  timer = setTimeout(() => {
    timer = null
    flush(false)
  }, FLUSH_DELAY_MS)
}

/**
 * 批量发送。页面关闭/隐藏时用 sendBeacon 或 keepalive fetch 尽力送达；
 * 正常路径不等待响应，也不阻塞交互。
 */
function flush(keepalive: boolean): void {
  try {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (queue.length === 0) return
    const entries = queue.splice(0, FLUSH_BATCH)
    sent += entries.length
    const report: ClientLogReport = {
      sessionId: currentSessionId(),
      appVersion: __APP_VERSION__,
      entries,
    }
    const body = JSON.stringify(report)

    if (keepalive && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' })
      if (navigator.sendBeacon(ENDPOINT, blob)) return
    }
    if (queue.length > 0) schedule()
    void fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      credentials: 'same-origin',
      keepalive,
    }).catch(() => {
      // 上报失败静默降级，绝不触发新的错误
    })
  } catch {
    // 静默
  }
}

/**
 * 关键接口失败：网络中断、服务端 5xx、以及权限/冲突类 4xx（403/409）都记一条。
 * 其余 4xx 是预期内的表单校验反馈，不占用日志。
 */
export function reportRequestFailure(path: string, status: number): void {
  try {
    const clean = (path.split('?')[0] ?? path).slice(0, 160)
    if (clean.startsWith(ENDPOINT)) return
    if (status !== 0 && status < 500 && status !== 403 && status !== 409) return
    enqueue({
      kind: 'request-failed',
      message: status === 0 ? `网络请求失败 ${clean}` : `接口返回 ${status} ${clean}`,
      route: currentRoute(),
      status: status === 0 ? undefined : status,
    })
  } catch {
    // 静默
  }
}

/** React 组件崩溃：错误信息 + 堆栈 + 组件栈 */
export function reportComponentError(error: unknown, componentStack?: string): void {
  try {
    const failure = error instanceof Error ? error : null
    enqueue({
      kind: 'react-error',
      message: clip(failure?.message, 500) ?? 'React render error',
      stack: clip(failure?.stack, 2000),
      componentStack: clip(componentStack, 1000),
      route: currentRoute(),
    })
  } catch {
    // 静默
  }
}

/** 安装全局捕获；重复调用无副作用 */
export function installWebErrorReporting(): void {
  if (installed) return
  installed = true

  // 捕获阶段才能拿到资源加载失败（error 事件不冒泡）
  window.addEventListener(
    'error',
    (event: Event) => {
      try {
        const target = event.target
        if (target && target !== (window as unknown as EventTarget)) {
          const tag = (target as HTMLElement).tagName?.toLowerCase()
          if (tag === 'script' || tag === 'link' || tag === 'img') {
            enqueue({ kind: 'resource-error', message: `资源加载失败：${tag}`, route: currentRoute() })
          }
          return
        }
        const failure = event as ErrorEvent
        const error = failure.error instanceof Error ? failure.error : null
        enqueue({
          kind: 'js-error',
          message: clip(error?.message ?? failure.message, 500) ?? 'Unknown script error',
          stack: clip(error?.stack, 2000),
          route: currentRoute(),
        })
      } catch {
        // 静默
      }
    },
    true,
  )

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    try {
      const reason: unknown = event.reason
      if (reason instanceof Error) {
        enqueue({
          kind: 'unhandled-rejection',
          message: clip(reason.message, 500) ?? 'Unhandled rejection',
          stack: clip(reason.stack, 2000),
          route: currentRoute(),
        })
        return
      }
      // 非 Error 的 rejection 原因可能是任意对象，只留字符串本身，避免把业务数据带进日志
      enqueue({
        kind: 'unhandled-rejection',
        message: typeof reason === 'string' ? clip(reason, 300) ?? 'Unhandled rejection' : 'Unhandled rejection',
        route: currentRoute(),
      })
    } catch {
      // 静默
    }
  })

  // 页面即将关闭/切到后台：尽力送达剩余条目
  window.addEventListener('pagehide', () => flush(true))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(true)
  })
}
