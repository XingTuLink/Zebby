import { transcribe as httpTranscribe, synthesize as httpSynthesize } from '../audio.js'
import { GatewayError } from '../errors.js'
import type {
  SpeechAdapter,
  SpeechConnection,
  SynthesizeRequest,
  SynthesizeResult,
  TranscribeRequest,
} from './types.js'

/**
 * OpenAI 兼容的 HTTP 音频接口（最常见的形状）：
 * - POST {base}/audio/speech        JSON → 二进制音频
 * - POST {base}/audio/transcriptions multipart → { text }
 *
 * 硅基流动、GPT-SoVITS 兼容层、faster-whisper-server 等都属于这一类。
 */
export const openaiHttpAdapter: SpeechAdapter = {
  id: 'openai_compatible',
  label: 'OpenAI 兼容（HTTP）',
  supports: ['tts', 'asr'],

  synthesize(
    conn: SpeechConnection,
    req: SynthesizeRequest,
    opts = {},
  ): Promise<SynthesizeResult> {
    return httpSynthesize(
      { baseUrl: conn.baseUrl, modelName: conn.modelName, apiKey: conn.apiKey ?? null },
      { text: req.text, voice: req.voice, format: req.format, speed: req.speed },
      { timeoutMs: opts.timeoutMs, fetchImpl: opts.fetchImpl },
    )
  },

  async transcribe(conn: SpeechConnection, req: TranscribeRequest, opts = {}) {
    return httpTranscribe(
      { baseUrl: conn.baseUrl, modelName: conn.modelName, apiKey: conn.apiKey ?? null },
      {
        bytes: req.bytes,
        filename: req.filename,
        mime: req.mime,
        language: req.language,
      },
      { timeoutMs: opts.timeoutMs, fetchImpl: opts.fetchImpl },
    )
  },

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
        const out = await this.synthesize!(
          conn,
          { text: '语音自检', voice, format: 'mp3' },
          opts,
        )
        return {
          ok: out.bytes.byteLength > 0,
          latencyMs: Date.now() - startedAt,
          detail: `合成 ${out.bytes.byteLength} 字节`,
        }
      }
      // ASR：用 1 秒静音 WAV 探，返回 text 字段即视为通路正常
      const { silentWav } = await import('./types.js')
      const out = await this.transcribe!(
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
