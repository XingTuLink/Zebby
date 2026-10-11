/** 可替换的 fetch（测试注入用；全局 fetch 结构兼容） */
export type FetchLike = (input: Request | string, init?: RequestInit) => Promise<Response>

/** 网关需要的模型配置连接字段（与存储行结构解耦） */
export interface ProviderConnection {
  protocol: 'openai_compatible' | 'ollama'
  baseUrl: string
  modelName: string
  /** Ollama 本地无鉴权时为空 */
  apiKey?: string | null
  /** Ollama 上下文窗口 token 数；null/缺省沿用 Ollama 默认 */
  numCtx?: number | null
}

export interface ProviderRuntimeOptions {
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  maxRetries?: number
  /** 测试用：替换全局 fetch */
  fetchImpl?: FetchLike
}
