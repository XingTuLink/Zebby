import { DEFAULT_AUDIO_TIMEOUT_MS } from '../audio.js'
import { GatewayError } from '../errors.js'
import {
  concatBytes,
  type SpeechAdapter,
  type SpeechConnection,
  type SynthesizeRequest,
  type SynthesizeResult,
} from './types.js'

/**
 * 千问（DashScope）WebSocket 语音合成。
 *
 * 千问的语音**只走 WebSocket**：HTTP 的 /audio/speech 在 MaaS 网关上不存在
 * （任何非兼容模式路径都返回 url error）。协议是双向有状态的，无法用
 * 声明式模板表达，所以必须有这个适配器。
 *
 * 帧序列：
 *   连接 → run-task → task-started → continue-task(文本) → finish-task
 *        → 若干二进制音频帧 → task-finished（带 usage.characters）
 */

const DEFAULT_WS_PATH = '/api-ws/v1/inference'

/** 允许填完整 wss 地址，也允许只填 https://host，自动补协议路径 */
export function resolveDashscopeWsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (/^wss?:\/\//i.test(trimmed)) return trimmed
  const hostPath = trimmed.replace(/^https?:\/\//i, '')
  if (hostPath.endsWith(DEFAULT_WS_PATH)) return `wss://${hostPath}`
  return `wss://${hostPath}${DEFAULT_WS_PATH}`
}

function mimeOf(format: string): string {
  if (format === 'wav') return 'audio/wav'
  if (format === 'opus') return 'audio/opus'
  return 'audio/mpeg'
}

/** Bun 的 WebSocket 客户端支持 options.headers；DOM 类型里没有，本地声明 */
type WsCtor = new (url: string, options?: { headers?: Record<string, string> }) => WebSocket
const openSocket = WebSocket as unknown as WsCtor

export interface DashscopeWsOptions {
  /** 采样率，默认 24000 */
  sampleRate?: number
}

async function synthesizeWs(
  conn: SpeechConnection,
  req: SynthesizeRequest,
  opts: { timeoutMs?: number } = {},
): Promise<SynthesizeResult> {
  const url = resolveDashscopeWsUrl(conn.baseUrl)
  const timeoutMs = opts.timeoutMs ?? DEFAULT_AUDIO_TIMEOUT_MS
  const format = req.format ?? 'mp3'
  const wsOptions = (conn.options ?? {}) as DashscopeWsOptions
  const taskId = crypto.randomUUID()

  return await new Promise<SynthesizeResult>((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let usage: { characters?: number } | undefined
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let ws: WebSocket

    const finish = (err?: Error, value?: SynthesizeResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        ws?.close()
      } catch {
        // 关闭失败不影响结果
      }
      if (err) reject(err)
      else if (value) resolve(value)
    }

    const send = (obj: unknown) => {
      if (!settled) ws.send(JSON.stringify(obj))
    }

    ws = new openSocket(url, {
      headers: { authorization: `bearer ${conn.apiKey ?? ''}` },
    })
    timer = setTimeout(
      () => finish(new GatewayError('model.timeout', 'ws tts timed out')),
      timeoutMs,
    )

    ws.onopen = () => {
      send({
        header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
        payload: {
          task_group: 'audio',
          task: 'tts',
          function: 'SpeechSynthesizer',
          model: conn.modelName,
          parameters: {
            text_type: 'PlainText',
            voice: req.voice,
            format,
            sample_rate: wsOptions.sampleRate ?? 24000,
          },
          input: {},
        },
      })
    }

    const handle = async (data: unknown): Promise<void> => {
      if (settled) return

      if (typeof data === 'string') {
        let msg: {
          header?: { event?: string; error_message?: string; error_code?: string }
          payload?: { usage?: { characters?: number } }
        }
        try {
          msg = JSON.parse(data)
        } catch {
          return
        }
        const event = msg.header?.event
        if (event === 'task-started') {
          send({
            header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: { text: req.text } },
          })
          send({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: {} },
          })
          return
        }
        if (event === 'task-finished') {
          const characters = msg.payload?.usage?.characters
          if (typeof characters === 'number') usage = { characters }
          const bytes = concatBytes(chunks)
          if (bytes.byteLength === 0) {
            finish(new GatewayError('model.bad_response', 'ws tts returned no audio'))
            return
          }
          finish(undefined, { bytes, mime: mimeOf(format), usage })
          return
        }
        if (event === 'task-failed') {
          const detail = msg.header?.error_message ?? msg.header?.error_code ?? 'task failed'
          finish(
            new GatewayError('model.upstream_error', `ws tts failed: ${String(detail).slice(0, 160)}`),
          )
        }
        return
      }

      // 二进制帧 = 音频分片
      if (data instanceof ArrayBuffer) {
        chunks.push(new Uint8Array(data))
        return
      }
      if (data instanceof Uint8Array) {
        chunks.push(data)
        return
      }
      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        chunks.push(new Uint8Array(await data.arrayBuffer()))
      }
    }

    ws.onmessage = (ev) => {
      void handle((ev as MessageEvent).data)
    }
    ws.onerror = () => {
      finish(new GatewayError('model.network_error', 'ws tts connection error'))
    }
    ws.onclose = (ev) => {
      if (!settled) {
        finish(
          new GatewayError('model.network_error', `ws closed before finish (code ${(ev as CloseEvent).code})`),
        )
      }
    }
  })
}

export const dashscopeWsAdapter: SpeechAdapter = {
  id: 'dashscope_ws',
  label: '千问（WebSocket）',
  supports: ['tts'],

  synthesize: synthesizeWs,

  async transcribe() {
    throw new GatewayError(
      'model.config_invalid',
      '千问 WebSocket 目前只支持语音合成；识别请另配一条 ASR 配置',
    )
  },

  async probe(conn, kind, opts = {}) {
    const startedAt = Date.now()
    if (kind !== 'tts') {
      return {
        ok: false,
        latencyMs: 0,
        errorKey: 'model.config_invalid',
        detail: '该协议只支持语音合成',
      }
    }
    const voices = Array.isArray(conn.options?.voices)
      ? (conn.options.voices as Array<{ id?: unknown }>)
      : []
    const voice =
      (typeof conn.options?.defaultVoiceId === 'string' && conn.options.defaultVoiceId) ||
      (typeof voices[0]?.id === 'string' ? (voices[0].id as string) : '')
    if (!voice) {
      return {
        ok: false,
        latencyMs: 0,
        errorKey: 'model.config_invalid',
        detail: '未配置音色，无法自检合成',
      }
    }
    try {
      const out = await synthesizeWs(conn, { text: '语音自检', voice, format: 'mp3' }, opts)
      return {
        ok: out.bytes.byteLength > 0,
        latencyMs: Date.now() - startedAt,
        detail: `合成 ${out.bytes.byteLength} 字节`,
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
