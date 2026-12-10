/**
 * 拉取供应商可用的模型清单。
 * 只支持能直接列举模型的协议：OpenAI 兼容（GET /v1/models）与 Ollama（GET /api/tags）。
 */
import { mapHttpStatus, normalizeFetchError, readErrorDetail } from './errors.js'
import type { FetchLike } from './types.js'

export interface ModelListConnection {
  protocol: string
  baseUrl: string
  apiKey?: string | null
}

export interface ModelListResult {
  ok: boolean
  models: string[]
  /** 失败时的归一化错误 key（前端按 i18n 渲染文案） */
  errorKey?: string
  message?: string
}

const DEFAULT_TIMEOUT_MS = 10_000

export async function listModels(
  conn: ModelListConnection,
  runtime: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<ModelListResult> {
  const baseUrl = conn.baseUrl.trim().replace(/\/+$/, '')
  if (!baseUrl) {
    return { ok: false, models: [], errorKey: 'model.config_invalid', message: '接口地址为空' }
  }
  if (conn.protocol !== 'openai_compatible' && conn.protocol !== 'ollama') {
    return {
      ok: false,
      models: [],
      errorKey: 'model.models_unsupported',
      message: '该协议不支持自动拉取模型',
    }
  }

  const url = conn.protocol === 'ollama' ? `${baseUrl}/api/tags` : `${baseUrl}/models`
  const headers: Record<string, string> = {}
  if (conn.apiKey) headers.Authorization = `Bearer ${conn.apiKey}`

  const fetchImpl = runtime.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), runtime.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal })
    if (!res.ok) {
      await readErrorDetail(res)
      return {
        ok: false,
        models: [],
        errorKey: mapHttpStatus(res.status),
        message: `HTTP ${res.status}`,
      }
    }
    const body = (await res.json()) as unknown
    return { ok: true, models: parseModels(conn.protocol, body) }
  } catch (err) {
    const gatewayError = normalizeFetchError(err, controller.signal.aborted)
    return {
      ok: false,
      models: [],
      errorKey: gatewayError.errorKey,
      message: gatewayError.message,
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 各家返回形状不同：OpenAI 用 data[].id，Ollama 用 models[].name，部分网关用 models[].id */
function parseModels(protocol: string, body: unknown): string[] {
  if (!body || typeof body !== 'object') return []
  const record = body as Record<string, unknown>
  const raw = protocol === 'ollama' || !Array.isArray(record.data) ? record.models : record.data
  if (!Array.isArray(raw)) return []
  const ids: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      ids.push(item)
      continue
    }
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const id = entry.id ?? entry.name ?? entry.model
    if (typeof id === 'string') ids.push(id)
  }
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))].sort()
}
