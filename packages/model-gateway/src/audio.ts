import { GatewayError } from './errors.js'
import { joinUrl } from './http.js'
import type { FetchLike } from './types.js'

/**
 * 语音网关：OpenAI 兼容的音频端点。
 *
 * - 识别：POST {base}/audio/transcriptions（multipart，返回 { text }）
 * - 合成：POST {base}/audio/speech（JSON，返回音频字节）
 *
 * Ollama 只提供文本与嵌入模型，不在此覆盖范围内。
 * 失败一律归一化为 GatewayError + errorKey，不携带密钥与请求头。
 */

export const DEFAULT_AUDIO_TIMEOUT_MS = 60_000

export interface AudioConnection {
  baseUrl: string
  /** 端点侧的模型名，例如 whisper-1 / tts-1 / paraformer-v2 */
  modelName: string
  /** 无鉴权的本地服务留空 */
  apiKey?: string | null
}

export interface AudioRuntimeOptions {
  timeoutMs?: number
  /** 测试注入：替换全局 fetch */
  fetchImpl?: FetchLike
}

export interface TranscribeInput {
  bytes: Uint8Array
  filename: string
  mime: string
  /** 语言提示（如 zh），部分服务可省略 */
  language?: string
}

export type SpeechFormat = 'mp3' | 'wav' | 'opus'

export interface SynthesizeInput {
  text: string
  /** 音色 id，来自配置的 voices 清单 */
  voice: string
  format?: SpeechFormat
  /** 0.25 – 4.0，端点支持时才生效 */
  speed?: number
}

const MIME_BY_FORMAT: Record<SpeechFormat, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  opus: 'audio/opus',
}

function authHeaders(conn: AudioConnection): Record<string, string> {
  return conn.apiKey ? { authorization: `Bearer ${conn.apiKey}` } : {}
}

/** 上游失败按状态码归一化：401/403 鉴权、429 限流、5xx 上游、其余按坏响应 */
async function httpError(res: Response): Promise<GatewayError> {
  const detail = await res.text().catch(() => '')
  const key =
    res.status === 401 || res.status === 403
      ? 'model.auth_failed'
      : res.status === 429
        ? 'model.rate_limited'
        : res.status >= 500
          ? 'model.upstream_error'
          : 'model.bad_response'
  return new GatewayError(
    key,
    `audio endpoint returned HTTP ${res.status}`,
    res.status,
    detail.slice(0, 200),
  )
}

function mapFetchError(err: unknown, timedOut: boolean): GatewayError {
  if (err instanceof GatewayError) return err
  if (timedOut) return new GatewayError('model.timeout', 'audio request timed out')
  if (err instanceof Error && err.name === 'AbortError') {
    return new GatewayError('model.aborted', 'audio request aborted')
  }
  const message = err instanceof Error ? err.message : String(err)
  return new GatewayError('model.network_error', `audio request failed: ${message}`)
}

/** 语音识别：把一段音频转成文本；空文本是合法结果（静音录音） */
export async function transcribe(
  conn: AudioConnection,
  input: TranscribeInput,
  opts: AudioRuntimeOptions = {},
): Promise<{ text: string }> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const form = new FormData()
  form.set('file', new File([input.bytes], input.filename, { type: input.mime }))
  form.set('model', conn.modelName)
  if (input.language) form.set('language', input.language)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_AUDIO_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetchImpl(joinUrl(conn.baseUrl, '/audio/transcriptions'), {
      method: 'POST',
      headers: authHeaders(conn),
      body: form,
      signal: controller.signal,
    })
  } catch (err) {
    throw mapFetchError(err, controller.signal.aborted)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw await httpError(res)

  const data = (await res.json().catch(() => null)) as { text?: unknown } | null
  if (!data || typeof data.text !== 'string') {
    throw new GatewayError('model.bad_response', 'transcription response missing text', res.status)
  }
  return { text: data.text.trim() }
}

/** 语音合成：把文本转成音频字节；空音频按坏响应处理 */
export async function synthesize(
  conn: AudioConnection,
  input: SynthesizeInput,
  opts: AudioRuntimeOptions = {},
): Promise<{ bytes: Uint8Array; mime: string }> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const format: SpeechFormat = input.format ?? 'mp3'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_AUDIO_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetchImpl(joinUrl(conn.baseUrl, '/audio/speech'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(conn) },
      body: JSON.stringify({
        model: conn.modelName,
        input: input.text,
        voice: input.voice,
        response_format: format,
        ...(input.speed ? { speed: input.speed } : {}),
      }),
      signal: controller.signal,
    })
  } catch (err) {
    throw mapFetchError(err, controller.signal.aborted)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw await httpError(res)

  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length === 0) {
    throw new GatewayError('model.bad_response', 'speech response was empty', res.status)
  }
  return { bytes, mime: MIME_BY_FORMAT[format] }
}
