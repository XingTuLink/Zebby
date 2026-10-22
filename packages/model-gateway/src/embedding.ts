/**
 * 向量化客户端：OpenAI 兼容 /embeddings 与 Ollama /api/embed。
 * 只做「一批文本 → 一批向量」，不做重试、不做缓存；
 * 失败统一收敛成 GatewayError，供上层降级回关键词检索。
 */
import {
  GatewayError,
  mapHttpStatus,
  normalizeFetchError,
  readErrorDetail,
} from './errors.js'
import { joinUrl } from './http.js'
import type { FetchLike } from './types.js'

export interface EmbeddingConnection {
  protocol: 'openai_compatible' | 'ollama'
  baseUrl: string
  modelName: string
  /** Ollama 本地无鉴权时为空 */
  apiKey?: string | null
}

export interface EmbeddingRuntimeOptions {
  timeoutMs?: number
  /** 测试用：替换全局 fetch */
  fetchImpl?: FetchLike
}

export interface EmbeddingResult {
  vectors: number[][]
  dims: number
}

export interface EmbeddingProbeResult {
  ok: boolean
  latencyMs: number
  dims?: number
  errorKey?: string
  /** 仅供界面展示的简短失败信息，不含密钥与头部 */
  message?: string
}

const DEFAULT_TIMEOUT_MS = 30_000

/** 一批文本 → 一批向量；返回顺序与入参一致 */
export async function embedTexts(
  conn: EmbeddingConnection,
  inputs: readonly string[],
  runtime: EmbeddingRuntimeOptions = {},
): Promise<EmbeddingResult> {
  if (inputs.length === 0) return { vectors: [], dims: 0 }
  const fetchImpl = runtime.fetchImpl ?? fetch
  const timeoutMs = runtime.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let timedOut = false
  const onAbort = () => {
    timedOut = true
  }
  controller.signal.addEventListener('abort', onAbort, { once: true })

  try {
    const url =
      conn.protocol === 'ollama'
        ? joinUrl(conn.baseUrl, '/api/embed')
        : joinUrl(conn.baseUrl, '/embeddings')
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    }
    if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`

    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: conn.modelName, input: inputs }),
      signal: controller.signal,
    })

    if (!res.ok) {
      const detail = await readErrorDetail(res)
      throw new GatewayError(
        mapHttpStatus(res.status),
        `向量化请求失败（HTTP ${res.status}）`,
        res.status,
        detail,
      )
    }

    let payload: unknown
    try {
      payload = await res.json()
    } catch {
      throw new GatewayError('model.bad_response', '向量化响应不是合法 JSON')
    }

    const vectors =
      conn.protocol === 'ollama'
        ? readOllamaVectors(payload)
        : readOpenAiVectors(payload)
    if (vectors.length !== inputs.length) {
      throw new GatewayError(
        'model.bad_response',
        `向量数量不符：期望 ${inputs.length}，实际 ${vectors.length}`,
      )
    }
    const dims = vectors[0]?.length ?? 0
    if (dims <= 0 || vectors.some((v) => v.length !== dims)) {
      throw new GatewayError('model.bad_response', '向量维度不一致或为空')
    }
    return { vectors, dims }
  } catch (err) {
    throw normalizeFetchError(err, timedOut)
  } finally {
    clearTimeout(timer)
    controller.signal.removeEventListener('abort', onAbort)
  }
}

/** 单条文本向量化（检索时把查询转成向量） */
export async function embedOne(
  conn: EmbeddingConnection,
  input: string,
  runtime: EmbeddingRuntimeOptions = {},
): Promise<number[]> {
  const { vectors } = await embedTexts(conn, [input], runtime)
  return vectors[0]!
}

/** 连通性探测：发一条短文本，确认端点可用并拿到维度 */
export async function probeEmbedding(
  conn: EmbeddingConnection,
  runtime: EmbeddingRuntimeOptions = {},
): Promise<EmbeddingProbeResult> {
  const started = Date.now()
  try {
    const { dims } = await embedTexts(conn, ['ping'], {
      timeoutMs: runtime.timeoutMs ?? 10_000,
      fetchImpl: runtime.fetchImpl,
    })
    return { ok: true, latencyMs: Date.now() - started, dims }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      ...(err instanceof GatewayError
        ? { errorKey: err.errorKey, message: err.message }
        : { errorKey: 'model.network_error' as const, message: '探测失败' }),
    }
  }
}

function readOpenAiVectors(payload: unknown): number[][] {
  const data = (payload as { data?: unknown })?.data
  if (!Array.isArray(data)) return []
  const sorted = [...data].sort((a, b) => {
    const ia = typeof (a as { index?: unknown })?.index === 'number' ? (a as { index: number }).index : 0
    const ib = typeof (b as { index?: unknown })?.index === 'number' ? (b as { index: number }).index : 0
    return ia - ib
  })
  return sorted.map((item) => {
    const embedding = (item as { embedding?: unknown })?.embedding
    return Array.isArray(embedding)
      ? embedding.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : []
  })
}

function readOllamaVectors(payload: unknown): number[][] {
  const embeddings = (payload as { embeddings?: unknown })?.embeddings
  if (!Array.isArray(embeddings)) return []
  return embeddings.map((embedding) =>
    Array.isArray(embedding)
      ? embedding.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : [],
  )
}
