/**
 * 媒体生成客户端：OpenAI 兼容 /images/generations 与 /videos。
 * 只做「提示词 → 字节」，不做落盘与计价；失败统一收敛成 GatewayError。
 * 生视频是异步任务：创建后按固定间隔轮询，超时或外部中止即停。
 */
import {
  GatewayError,
  mapHttpStatus,
  normalizeFetchError,
  readErrorDetail,
} from './errors.js'
import { joinUrl } from './http.js'
import type { FetchLike } from './types.js'

/** 与 llm/asr/tts 共用的连接信息；媒体生成只看 baseUrl/modelName/apiKey */
export interface MediaConnection {
  protocol: string
  baseUrl: string
  modelName: string
  /** 本地自建网关可能无鉴权 */
  apiKey?: string | null
}

export interface MediaRuntimeOptions {
  /** 单次 HTTP 请求超时（生视频为整个任务的总超时） */
  timeoutMs?: number
  /** 测试用：替换全局 fetch */
  fetchImpl?: FetchLike
  /** 发言中止信号 */
  signal?: AbortSignal
}

export interface ImageGenInput {
  prompt: string
  /** 如 1024x1024 / 16:9；各厂商取值不同，透传给上游 */
  size?: string
  n?: number
}

export interface VideoGenInput {
  prompt: string
  size?: string
  /** 视频时长（秒），上游按自身支持的档位取整 */
  seconds?: number
  /** 轮询间隔，缺省 5 秒 */
  pollMs?: number
  /** 任务状态变化回调，用于工具进度回显 */
  onProgress?: (status: string) => void
}

export interface GeneratedMedia {
  bytes: Uint8Array
  mime: string
}

const DEFAULT_IMAGE_TIMEOUT_MS = 120_000
const DEFAULT_VIDEO_TIMEOUT_MS = 600_000
const DEFAULT_POLL_MS = 5_000

/** 生图：POST /images/generations，兼容 b64_json 与 url 两种返回 */
export async function generateImage(
  conn: MediaConnection,
  input: ImageGenInput,
  runtime: MediaRuntimeOptions = {},
): Promise<GeneratedMedia> {
  if (conn.protocol === 'ollama') {
    throw new GatewayError('model.config_invalid', 'Ollama 不支持生图接口')
  }
  const fetchImpl = runtime.fetchImpl ?? fetch
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, runtime.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS)
  const detach = bindExternalSignal(runtime.signal, controller)
  try {
    try {
      return await requestOpenAiImage(fetchImpl, conn, input, controller.signal)
    } catch (err) {
      // 千问（DashScope）及其中转网关只开放原生生图端点，
      // 兼容模式的 /images/generations 会回 400「url error」。
      // 命中这个签名时改走原生形状，用户不必换地址或改协议才能出图。
      if (!isDashscopeUrlError(err)) throw err
      return await requestDashscopeImage(fetchImpl, conn, input, controller.signal)
    }
  } catch (err) {
    throw normalizeFetchError(err, timedOut)
  } finally {
    clearTimeout(timer)
    detach()
  }
}

/** OpenAI 形状的生图请求：POST {baseUrl}/images/generations */
async function requestOpenAiImage(
  fetchImpl: FetchLike,
  conn: MediaConnection,
  input: ImageGenInput,
  signal: AbortSignal,
): Promise<GeneratedMedia> {
  const res = await fetchImpl(joinUrl(conn.baseUrl, '/images/generations'), {
    method: 'POST',
    headers: authHeaders(conn, 'application/json'),
    body: JSON.stringify({
      model: conn.modelName,
      prompt: input.prompt,
      n: input.n ?? 1,
      ...(input.size ? { size: input.size } : {}),
    }),
    signal,
  })
  if (!res.ok) {
    throw new GatewayError(
      mapHttpStatus(res.status),
      `生图请求失败（HTTP ${res.status}）`,
      res.status,
      await readErrorDetail(res),
    )
  }
  const payload = await readJson(res, '生图')
  const first = firstImageItem(payload)
  if (!first) {
    throw new GatewayError('model.bad_response', '生图响应里没有图片数据')
  }
  if (typeof first.b64_json === 'string' && first.b64_json.length > 0) {
    const bytes = Buffer.from(first.b64_json, 'base64')
    return { bytes, mime: sniffImageMime(bytes) }
  }
  if (typeof first.url === 'string' && first.url.length > 0) {
    return downloadImage(fetchImpl, first.url, signal)
  }
  throw new GatewayError('model.bad_response', '生图响应缺少 b64_json 或 url')
}

/** DashScope 原生多模态生成路径（相对服务根） */
const DASHSCOPE_IMAGE_PATH = '/api/v1/services/aigc/multimodal-generation/generation'

/** 兼容模式（…/compatible-mode/v1）与原生模式（…/api/v1）都折回服务根再拼原生路径 */
function dashscopeRoot(baseUrl: string): string {
  return baseUrl.trim().replace(/\/(?:compatible-mode(?:\/v1)?|api\/v1)$/i, '')
}

/** OpenAI 的 size 用 1024x1024，DashScope 原生要 1024*1024 */
function dashscopeSize(size: string | undefined): string | undefined {
  if (!size) return undefined
  return size.includes('*') ? size : size.replace(/x/i, '*')
}

/** DashScope 原生形状的生图请求：POST {root}/api/v1/services/aigc/multimodal-generation/generation */
async function requestDashscopeImage(
  fetchImpl: FetchLike,
  conn: MediaConnection,
  input: ImageGenInput,
  signal: AbortSignal,
): Promise<GeneratedMedia> {
  const size = dashscopeSize(input.size)
  const res = await fetchImpl(joinUrl(dashscopeRoot(conn.baseUrl), DASHSCOPE_IMAGE_PATH), {
    method: 'POST',
    headers: authHeaders(conn, 'application/json'),
    body: JSON.stringify({
      model: conn.modelName,
      input: { messages: [{ role: 'user', content: [{ text: input.prompt }] }] },
      parameters: { n: input.n ?? 1, ...(size ? { size } : {}) },
    }),
    signal,
  })
  if (!res.ok) {
    throw new GatewayError(
      mapHttpStatus(res.status),
      `生图请求失败（HTTP ${res.status}）`,
      res.status,
      await readErrorDetail(res),
    )
  }
  const payload = await readJson(res, '生图')
  const imageUrl = firstDashscopeImageUrl(payload)
  if (!imageUrl) {
    throw new GatewayError('model.bad_response', '生图响应里没有图片数据')
  }
  return downloadImage(fetchImpl, imageUrl, signal)
}

/** 兼容模式的 /images/generations 不存在时，DashScope 回的就是这个签名 */
function isDashscopeUrlError(err: unknown): boolean {
  if (!(err instanceof GatewayError)) return false
  if (err.status !== 400 && err.status !== 404) return false
  return /url error|check url/i.test(err.upstreamDetail ?? '')
}

async function downloadImage(
  fetchImpl: FetchLike,
  url: string,
  signal: AbortSignal,
): Promise<GeneratedMedia> {
  const downloaded = await fetchImpl(url, { signal })
  if (!downloaded.ok) {
    throw new GatewayError(
      mapHttpStatus(downloaded.status),
      `下载生成的图片失败（HTTP ${downloaded.status}）`,
      downloaded.status,
    )
  }
  const bytes = new Uint8Array(await downloaded.arrayBuffer())
  return { bytes, mime: sniffImageMime(bytes) }
}


/**
 * 生视频：兼容 OpenAI /videos 的异步任务形状。
 * 创建任务 → 轮询直到完成/失败 → 取内容端点（或上游直接给出的下载地址）。
 */
export async function generateVideo(
  conn: MediaConnection,
  input: VideoGenInput,
  runtime: MediaRuntimeOptions = {},
): Promise<GeneratedMedia> {
  if (conn.protocol === 'ollama') {
    throw new GatewayError('model.config_invalid', 'Ollama 不支持生视频接口')
  }
  const fetchImpl = runtime.fetchImpl ?? fetch
  const timeoutMs = runtime.timeoutMs ?? DEFAULT_VIDEO_TIMEOUT_MS
  const pollMs = input.pollMs ?? DEFAULT_POLL_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const detach = bindExternalSignal(runtime.signal, controller)
  let lastStatus = ''
  try {
    const created = await postJson(
      fetchImpl,
      joinUrl(conn.baseUrl, '/videos'),
      { model: conn.modelName, prompt: input.prompt, ...videoParams(input) },
      conn,
      controller.signal,
    )
    const taskId = readTaskId(created)
    if (!taskId) {
      throw new GatewayError('model.bad_response', '生视频响应里没有任务 id')
    }

    // 创建即完成时可能直接带下载地址，省一次轮询
    const immediate = readVideoUrl(created)
    if (immediate && isCompletedStatus(readStatus(created))) {
      return downloadMedia(fetchImpl, immediate, controller.signal, 'video/mp4')
    }

    const deadline = Date.now() + timeoutMs
    let payload: unknown = created
    for (;;) {
      const status = readStatus(payload)
      if (status && status !== lastStatus) {
        lastStatus = status
        input.onProgress?.(status)
      }
      if (isCompletedStatus(status)) {
        const url = readVideoUrl(payload)
        if (url) return downloadMedia(fetchImpl, url, controller.signal, 'video/mp4')
        return downloadMedia(
          fetchImpl,
          joinUrl(conn.baseUrl, `/videos/${encodeURIComponent(taskId)}/content`),
          controller.signal,
          'video/mp4',
          conn,
        )
      }
      if (isFailedStatus(status)) {
        throw new GatewayError('model.upstream_error', `视频生成失败（上游状态 ${status}）`)
      }
      if (Date.now() >= deadline) {
        throw new GatewayError('model.timeout', '视频生成超时，任务可能仍在上游排队')
      }
      await sleep(pollMs, controller.signal)
      payload = await getJson(
        fetchImpl,
        joinUrl(conn.baseUrl, `/videos/${encodeURIComponent(taskId)}`),
        conn,
        controller.signal,
      )
    }
  } catch (err) {
    throw normalizeFetchError(err, timedOut)
  } finally {
    clearTimeout(timer)
    detach()
  }
}

function videoParams(input: VideoGenInput): Record<string, unknown> {
  return {
    ...(input.size ? { size: input.size } : {}),
    ...(input.seconds ? { seconds: String(input.seconds) } : {}),
  }
}

function authHeaders(conn: MediaConnection, accept: string): Record<string, string> {
  const headers: Record<string, string> = { accept }
  if (accept === 'application/json') headers['content-type'] = 'application/json'
  if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`
  return headers
}

async function readJson(res: Response, what: string): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    throw new GatewayError('model.bad_response', `${what}响应不是合法 JSON`)
  }
}

async function postJson(
  fetchImpl: FetchLike,
  url: string,
  body: Record<string, unknown>,
  conn: MediaConnection,
  signal: AbortSignal,
): Promise<unknown> {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: authHeaders(conn, 'application/json'),
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok) {
    throw new GatewayError(
      mapHttpStatus(res.status),
      `创建任务失败（HTTP ${res.status}）`,
      res.status,
      await readErrorDetail(res),
    )
  }
  return readJson(res, '创建任务')
}

async function getJson(
  fetchImpl: FetchLike,
  url: string,
  conn: MediaConnection,
  signal: AbortSignal,
): Promise<unknown> {
  const res = await fetchImpl(url, { headers: authHeaders(conn, 'application/json'), signal })
  if (!res.ok) {
    throw new GatewayError(
      mapHttpStatus(res.status),
      `查询任务失败（HTTP ${res.status}）`,
      res.status,
      await readErrorDetail(res),
    )
  }
  return readJson(res, '查询任务')
}

/** 下载成品：带鉴权（内容端点）或不带（上游给出的临时地址） */
async function downloadMedia(
  fetchImpl: FetchLike,
  url: string,
  signal: AbortSignal,
  fallbackMime: string,
  conn?: MediaConnection,
): Promise<GeneratedMedia> {
  const res = await fetchImpl(url, {
    headers: conn ? authHeaders(conn, '*/*') : { accept: '*/*' },
    signal,
  })
  if (!res.ok) {
    throw new GatewayError(
      mapHttpStatus(res.status),
      `下载生成的媒体失败（HTTP ${res.status}）`,
      res.status,
    )
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  const header = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  const mime = header.startsWith('video/') || header.startsWith('audio/') ? header : fallbackMime
  return { bytes, mime }
}

function firstImageItem(payload: unknown): { url?: unknown; b64_json?: unknown } | null {
  const data = (payload as { data?: unknown })?.data
  if (!Array.isArray(data) || data.length === 0) return null
  const item = data[0]
  if (!item || typeof item !== 'object') return null
  return item as { url?: unknown; b64_json?: unknown }
}

/**
 * DashScope 原生响应里的图片地址：
 * output.choices[0].message.content[] 的 image 字段，兼容 output.results[].url。
 */
function firstDashscopeImageUrl(payload: unknown): string | null {
  const output = (payload as { output?: unknown }).output
  if (!output || typeof output !== 'object') return null
  const raw = output as {
    choices?: Array<{ message?: { content?: Array<{ image?: unknown; url?: unknown }> } }>
    results?: Array<{ url?: unknown }>
  }
  for (const choice of raw.choices ?? []) {
    for (const part of choice?.message?.content ?? []) {
      const value = part?.image ?? part?.url
      if (typeof value === 'string' && /^https?:/i.test(value)) return value
    }
  }
  for (const item of raw.results ?? []) {
    if (typeof item?.url === 'string' && /^https?:/i.test(item.url)) return item.url
  }
  return null
}

function readTaskId(payload: unknown): string | null {
  const raw = payload as { id?: unknown; task_id?: unknown; video_id?: unknown }
  const value = raw?.id ?? raw?.task_id ?? raw?.video_id
  return typeof value === 'string' && value.length > 0 ? value : null
}

function readStatus(payload: unknown): string {
  const raw = payload as { status?: unknown; task_status?: unknown }
  const value = raw?.status ?? raw?.task_status
  return typeof value === 'string' ? value.toLowerCase() : ''
}

function readVideoUrl(payload: unknown): string | null {
  const raw = payload as {
    url?: unknown
    video_url?: unknown
    output?: { url?: unknown; video_url?: unknown }
    data?: Array<{ url?: unknown }>
  }
  const candidates = [
    raw?.url,
    raw?.video_url,
    raw?.output?.url,
    raw?.output?.video_url,
    Array.isArray(raw?.data) ? raw.data[0]?.url : undefined,
  ]
  for (const value of candidates) {
    if (typeof value === 'string' && /^https?:/i.test(value)) return value
  }
  return null
}

function isCompletedStatus(status: string): boolean {
  return status === 'completed' || status === 'succeeded' || status === 'success'
}

function isFailedStatus(status: string): boolean {
  return status === 'failed' || status === 'error' || status === 'cancelled' || status === 'canceled'
}

/** 图片容器嗅探：识别不了时按 png 兜底（多数网关默认输出 png） */
function sniffImageMime(bytes: Uint8Array): string {
  if (bytes.length >= 8) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png'
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp'
    }
  }
  return 'image/png'
}

/** 外部中止信号透传到内部 controller */
function bindExternalSignal(external: AbortSignal | undefined, controller: AbortController): () => void {
  if (!external) return () => {}
  if (external.aborted) {
    controller.abort()
    return () => {}
  }
  const onAbort = () => controller.abort()
  external.addEventListener('abort', onAbort, { once: true })
  return () => external.removeEventListener('abort', onAbort)
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new GatewayError('model.aborted', '请求已中止'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new GatewayError('model.aborted', '请求已中止'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
