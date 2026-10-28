import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GatewayError } from '../errors.js'
import { joinUrl } from '../http.js'
import {
  silentWav,
  type SpeechAdapter,
  type SpeechConnection,
  type TranscribeRequest,
  type TranscribeResult,
  type SpeechRuntimeOptions,
  type SynthesizeRequest,
  type SynthesizeResult,
} from './types.js'

/**
 * 声明式 HTTP 模板：把「任意厂商的 HTTP 形状」映射成中性请求。
 *
 * 覆盖两类最常见的厂商，且**不需要改代码**：
 *   POST JSON → 二进制音频
 *   POST JSON → 返回一个音频 URL，再下载
 *   以及 multipart → JSON（ASR）
 *
 * 模板存放在模型的 capability.template 里，示例：
 * {
 *   "tts": {
 *     "path": "/v1/audio/speech",
 *     "headers": { "authorization": "Bearer $apiKey" },
 *     "body": { "model": "$model", "input": "$text", "voice": "$voice" },
 *     "response": { "kind": "binary" }
 *   },
 *   "asr": {
 *     "path": "/v1/audio/transcriptions",
 *     "fields": { "model": "$model" },
 *     "response": { "kind": "json", "path": "text" }
 *   }
 * }
 *
 * 注意：WebSocket 与异步任务轮询无法用模板表达，必须写独立适配器。
 */

export interface TtsTemplate {
  method?: string
  path: string
  headers?: Record<string, string>
  body?: Record<string, unknown>
  /** 返回音频的 mime；不填按格式推断 */
  mime?: string
  response?:
    | { kind: 'binary'; mime?: string }
    | { kind: 'json'; path: string; then?: 'download' | 'base64'; mime?: string }
}

export interface AsrTemplate {
  method?: string
  path: string
  headers?: Record<string, string>
  /** multipart 模式：额外的表单字段，支持 $model / $language 等变量 */
  fields?: Record<string, string>
  /** 文件字段名，默认 file */
  fileField?: string
  /**
   * JSON 模式：与 fields 二选一。
   * 支持 $audioDataUri（带 mime 前缀的 data URI）与 $audioBase64（裸 base64），
   * 这样 Google / 腾讯 / 千问这类「音频塞进 JSON」的接口也能用模板表达。
   */
  body?: Record<string, unknown>
  /**
   * 上传前用 ffmpeg 转码：浏览器录音是 webm/mp4/ogg，
   * 多数厂商只吃 wav/pcm/mp3，转码是覆盖率的最大杠杆。
   */
  transcode?: { format: 'wav' | 'mp3'; sampleRate?: number; channels?: number }
  /**
   * 把这些状态码视为「没有识别到语音」而不是错误。
   * 静音录音在部分厂商那里会返回 4xx + 空响应体（千问就是 400 + {}），
   * 若当成错误，用户明明只是没说话却会看到上游故障提示。
   * 仅当响应体为空或 `{}` 时才按空结果处理，真正的错误体仍会抛出。
   */
  emptyIfStatus?: number[]
  response?: { kind: 'json'; path: string }
}

/** 转码结果（格式统一后交给后续请求） */
interface PreparedAudio {
  bytes: Uint8Array
  filename: string
  mime: string
}

const MIME_BY_AUDIO_FORMAT: Record<string, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
}

/** 用 ffmpeg 把任意音频转成厂商要求的格式；没有 ffmpeg 时给出可读的配置错误 */
async function transcodeAudio(
  input: Uint8Array,
  filename: string,
  spec: { format: 'wav' | 'mp3'; sampleRate?: number; channels?: number },
): Promise<PreparedAudio> {
  const dir = await mkdtemp(join(tmpdir(), 'zebby-asr-'))
  const safeName = filename.replace(/[^\w.-]/g, '_') || 'input'
  const inPath = join(dir, safeName)
  const outPath = join(dir, `out.${spec.format}`)
  try {
    await writeFile(inPath, input)
    const args = [
      '-y',
      '-loglevel',
      'error',
      '-i',
      inPath,
      '-ar',
      String(spec.sampleRate ?? 16000),
      '-ac',
      String(spec.channels ?? 1),
    ]
    if (spec.format === 'mp3') args.push('-b:a', '32k')
    args.push(outPath)
    await new Promise<void>((resolve, reject) => {
      execFile(
        process.env.ZEBBY_FFMPEG_PATH || 'ffmpeg',
        args,
        { timeout: 60_000 },
        (err) => (err ? reject(err) : resolve()),
      )
    })
    const out = await readFile(outPath)
    return {
      bytes: new Uint8Array(out),
      filename: `audio.${spec.format}`,
      mime: MIME_BY_AUDIO_FORMAT[spec.format] ?? 'application/octet-stream',
    }
  } catch (err) {
    throw new GatewayError(
      'model.config_invalid',
      `音频转码失败（需要 ffmpeg）：${err instanceof Error ? err.message.slice(0, 120) : '未知错误'}`,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export interface HttpTemplateSpec {
  /** 覆盖配置里的 baseUrl */
  baseUrl?: string
  tts?: TtsTemplate
  asr?: AsrTemplate
}

const VAR_RE = /\$(\w+)/g

/** 递归替换字符串里的 $变量 */
function substitute(value: unknown, ctx: Record<string, string>): unknown {
  if (typeof value === 'string') return value.replace(VAR_RE, (_, name: string) => ctx[name] ?? '')
  if (Array.isArray(value)) return value.map((v) => substitute(v, ctx))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = substitute(v, ctx)
    }
    return out
  }
  return value
}

function getByPath(root: unknown, path: string): unknown {
  let cur = root
  for (const seg of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

function mimeOf(format: string): string {
  if (format === 'wav') return 'audio/wav'
  if (format === 'opus') return 'audio/opus'
  return 'audio/mpeg'
}

function readTemplate(conn: SpeechConnection): HttpTemplateSpec {
  const raw = conn.options?.template
  if (!raw || typeof raw !== 'object') {
    throw new GatewayError(
      'model.config_invalid',
      'custom_http 需要 capability.template 来描述厂商的请求形状',
    )
  }
  return raw as HttpTemplateSpec
}

async function httpError(res: Response, what: string): Promise<GatewayError> {
  const detail = await res.text().catch(() => '')
  const key =
    res.status === 401 || res.status === 403
      ? 'model.auth_failed'
      : res.status === 429
        ? 'model.rate_limited'
        : res.status >= 500
          ? 'model.upstream_error'
          : 'model.bad_response'
  return new GatewayError(key, `${what} returned HTTP ${res.status}`, res.status, detail.slice(0, 200))
}

async function synthesizeTemplate(
  conn: SpeechConnection,
  req: SynthesizeRequest,
  opts: SpeechRuntimeOptions = {},
): Promise<SynthesizeResult> {
  const spec = readTemplate(conn)
  const tpl = spec.tts
  if (!tpl) throw new GatewayError('model.config_invalid', '模板里没有 tts 段')
  const fetchImpl = (opts.fetchImpl ?? fetch) as unknown as typeof fetch
  const format = req.format ?? 'mp3'
  const ctx: Record<string, string> = {
    text: req.text,
    voice: req.voice,
    model: conn.modelName,
    format,
    apiKey: conn.apiKey ?? '',
  }
  const url = joinUrl(spec.baseUrl || conn.baseUrl, tpl.path)
  const headers = substitute(tpl.headers ?? {}, ctx) as Record<string, string>
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000)
  let res: Response
  try {
    res = await fetchImpl(url, {
      method: tpl.method ?? 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(
        substitute(tpl.body ?? { model: '$model', input: '$text', voice: '$voice' }, ctx),
      ),
      signal: controller.signal,
    })
  } catch (err) {
    throw new GatewayError(
      controller.signal.aborted ? 'model.timeout' : 'model.network_error',
      `模板合成失败: ${err instanceof Error ? err.message.slice(0, 120) : '未知错误'}`,
    )
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw await httpError(res, 'template tts')

  const responseSpec = tpl.response ?? { kind: 'binary' as const }
  if (responseSpec.kind === 'binary') {
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength === 0) {
      throw new GatewayError('model.bad_response', '模板合成返回空音频')
    }
    return { bytes, mime: responseSpec.mime ?? tpl.mime ?? mimeOf(format) }
  }

  const json = await res.json().catch(() => null)
  const target = getByPath(json, responseSpec.path)
  if (typeof target !== 'string' || !target) {
    throw new GatewayError(
      'model.bad_response',
      `模板响应里 ${responseSpec.path} 不是字符串，检查 response.path`,
    )
  }
  if (responseSpec.then === 'base64') {
    const bytes = new Uint8Array(Buffer.from(target, 'base64'))
    if (bytes.byteLength === 0) throw new GatewayError('model.bad_response', 'base64 音频为空')
    return { bytes, mime: responseSpec.mime ?? tpl.mime ?? mimeOf(format) }
  }
  // 默认按 URL 处理：再下载一次
  const dl = await fetchImpl(target)
  if (!dl.ok) throw await httpError(dl, 'template tts download')
  const bytes = new Uint8Array(await dl.arrayBuffer())
  if (bytes.byteLength === 0) throw new GatewayError('model.bad_response', '下载到的音频为空')
  return {
    bytes,
    mime: responseSpec.mime ?? dl.headers.get('content-type') ?? mimeOf(format),
  }
}

async function transcribeTemplate(
  conn: SpeechConnection,
  req: TranscribeRequest,
  opts: SpeechRuntimeOptions = {},
): Promise<TranscribeResult> {
  const spec = readTemplate(conn)
  const tpl = spec.asr
  if (!tpl) throw new GatewayError('model.config_invalid', '模板里没有 asr 段')
  const fetchImpl = (opts.fetchImpl ?? fetch) as unknown as typeof fetch

  // 需要时先把浏览器录音（webm/mp4/ogg）转成厂商要求的格式
  const audio: PreparedAudio = tpl.transcode
    ? await transcodeAudio(req.bytes, req.filename, tpl.transcode)
    : { bytes: req.bytes, filename: req.filename, mime: req.mime }

  const base64 = tpl.body ? Buffer.from(audio.bytes).toString('base64') : ''
  const ctx: Record<string, string> = {
    model: conn.modelName,
    apiKey: conn.apiKey ?? '',
    language: req.language ?? '',
    filename: audio.filename,
    mime: audio.mime,
    audioBase64: base64,
    audioDataUri: base64 ? `data:${audio.mime};base64,${base64}` : '',
  }

  const url = joinUrl(spec.baseUrl || conn.baseUrl, tpl.path)
  const headers = substitute(tpl.headers ?? {}, ctx) as Record<string, string>
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000)

  // 两种请求体：JSON（音频塞进字段）与 multipart（文件上传）
  let body: FormData | string
  if (tpl.body) {
    headers['content-type'] = headers['content-type'] ?? 'application/json'
    body = JSON.stringify(substitute(tpl.body, ctx))
  } else {
    const form = new FormData()
    form.set(
      tpl.fileField ?? 'file',
      new File([audio.bytes], audio.filename, { type: audio.mime }),
    )
    const fields = substitute(tpl.fields ?? { model: '$model' }, ctx) as Record<string, string>
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    body = form
  }

  let res: Response
  try {
    res = await fetchImpl(url, {
      method: tpl.method ?? 'POST',
      headers,
      body,
      signal: controller.signal,
    })
  } catch (err) {
    throw new GatewayError(
      controller.signal.aborted ? 'model.timeout' : 'model.network_error',
      `模板识别失败: ${err instanceof Error ? err.message.slice(0, 120) : '未知错误'}`,
    )
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    if (tpl.emptyIfStatus?.includes(res.status)) {
      const body = (await res.text()).trim()
      // 只有空体/空对象才算「没说话」；带错误码的响应体仍然要暴露出来
      if (body === '' || body === '{}') return { text: '' }
      throw new GatewayError(
        'model.bad_response',
        `template asr returned HTTP ${res.status}`,
        res.status,
        body.slice(0, 200),
      )
    }
    throw await httpError(res, 'template asr')
  }

  const json = await res.json().catch(() => null)
  const text = getByPath(json, tpl.response?.path ?? 'text')
  if (typeof text !== 'string') {
    throw new GatewayError(
      'model.bad_response',
      `模板响应里 ${tpl.response?.path ?? 'text'} 不是字符串，检查 response.path`,
    )
  }
  return { text: text.trim() }
}

export const templateHttpAdapter: SpeechAdapter = {
  id: 'custom_http',
  label: '自定义 HTTP 模板',
  supports: ['tts', 'asr'],
  synthesize: synthesizeTemplate,
  transcribe: transcribeTemplate,

  async probe(conn, kind, opts = {}) {
    const startedAt = Date.now()
    try {
      if (kind === 'tts') {
        const voice =
          (typeof conn.options?.defaultVoiceId === 'string' && conn.options.defaultVoiceId) ||
          (Array.isArray(conn.options?.voices) &&
            typeof (conn.options.voices[0] as { id?: unknown })?.id === 'string' &&
            (conn.options.voices[0] as { id: string }).id) ||
          ''
        if (!voice) {
          return {
            ok: false,
            latencyMs: 0,
            errorKey: 'model.config_invalid',
            detail: '未配置音色，无法自检合成',
          }
        }
        const out = await synthesizeTemplate(conn, { text: '语音自检', voice, format: 'mp3' }, opts)
        return {
          ok: out.bytes.byteLength > 0,
          latencyMs: Date.now() - startedAt,
          detail: `合成 ${out.bytes.byteLength} 字节`,
        }
      }
      const out = await transcribeTemplate(
        conn,
        { bytes: silentWav(1), filename: 'probe.wav', mime: 'audio/wav' },
        opts,
      )
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: out.text ? `返回 ${out.text.length} 字` : '返回空文本（静音，属正常）',
      }
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        errorKey: err instanceof GatewayError ? err.errorKey : 'model.network_error',
        detail: err instanceof Error ? err.message.slice(0, 120) : '未知错误',
      }
    }
  },
}
