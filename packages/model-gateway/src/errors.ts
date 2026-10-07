/**
 * 模型网关错误归一化。
 * 所有出站失败都收敛成 GatewayError + errorKey，
 * 错误对象只保留可展示信息：状态码、可重试标记、截断后的上游片段；
 * 严禁携带请求头、URL query 或解密后的密钥。
 */
export type ModelErrorKey =
  | 'model.auth_failed'
  | 'model.rate_limited'
  | 'model.upstream_error'
  | 'model.config_invalid'
  | 'model.timeout'
  | 'model.network_error'
  | 'model.bad_response'
  | 'model.aborted'

/** 各错误 key 是否允许在连接建立阶段自动重试一次 */
const RETRIABLE: Record<ModelErrorKey, boolean> = {
  'model.auth_failed': false,
  'model.rate_limited': true,
  'model.upstream_error': true,
  'model.config_invalid': false,
  'model.timeout': true,
  'model.network_error': true,
  'model.bad_response': false,
  'model.aborted': false,
}

export function isRetriableErrorKey(key: ModelErrorKey): boolean {
  return RETRIABLE[key]
}

export class GatewayError extends Error {
  readonly retriable: boolean

  constructor(
    readonly errorKey: ModelErrorKey,
    message: string,
    /** 上游 HTTP 状态码（连接类失败为空） */
    readonly status?: number,
    /** 上游响应体截断片段，仅供诊断，已剥离敏感头 */
    readonly upstreamDetail?: string,
  ) {
    super(message)
    this.name = 'GatewayError'
    this.retriable = RETRIABLE[errorKey]
  }

  /** 序列化时显式枚举字段，防止把上游原始错误（可能含 URL/头）挂上来 */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      errorKey: this.errorKey,
      message: this.message,
      status: this.status ?? null,
      retriable: this.retriable,
      upstreamDetail: this.upstreamDetail ?? null,
    }
  }
}

/** HTTP 状态码 → errorKey */
export function mapHttpStatus(status: number): ModelErrorKey {
  if (status === 401 || status === 403) return 'model.auth_failed'
  if (status === 429) return 'model.rate_limited'
  if (status === 400 || status === 404 || status === 422) return 'model.config_invalid'
  if (status >= 500) return 'model.upstream_error'
  return 'model.bad_response'
}

const MAX_DETAIL_CHARS = 400

/** 读取并截断错误响应体，去掉换行，供诊断展示 */
export async function readErrorDetail(res: Response): Promise<string> {
  let text: string
  try {
    text = await res.text()
  } catch {
    return ''
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL_CHARS)
}

/**
 * 归一化 fetch/流处理阶段抛出的异常。
 * timedOut=true 表示是本端超时计时器触发的中止。
 */
export function normalizeFetchError(err: unknown, timedOut = false): GatewayError {
  if (err instanceof GatewayError) return err
  if (timedOut) {
    return new GatewayError('model.timeout', '模型响应超时')
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') {
      return new GatewayError('model.aborted', '请求已中止')
    }
    // fetch 在 DNS/连接拒绝/重置时抛 TypeError；不回显 cause 里可能带的完整 URL 细节
    return new GatewayError('model.network_error', `网络连接失败：${err.name}`)
  }
  return new GatewayError('model.network_error', '网络连接失败')
}

/** 构造日志用的头部快照：Authorization/api-key 等一律掩码 */
export function redactHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key] = /authorization|api[-_]?key|proxy-authorization/i.test(key)
      ? '***redacted***'
      : value
  })
  return out
}
