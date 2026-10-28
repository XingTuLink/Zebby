import { GatewayError } from '../errors.js'
import { dashscopeWsAdapter } from './dashscope-ws.js'
import { openaiHttpAdapter } from './openai-http.js'
import { templateHttpAdapter } from './template-http.js'
import type {
  ProbeOutcome,
  SpeechAdapter,
  SpeechCapability,
  SpeechConnection,
  SpeechRuntimeOptions,
  SynthesizeStreamHandlers,
  SynthesizeStreamResult,
  SynthesizeRequest,
  SynthesizeResult,
  TranscribeRequest,
  TranscribeResult,
} from './types.js'

/**
 * 语音适配器注册表。
 *
 * 加一家厂商只有两种情况：
 *   1. 它是普通 HTTP 形状 → 不用动代码，写一份模板存进 capability.template
 *   2. 它是 WebSocket 或异步任务 → 在 adapters 目录加一个文件，注册到下面数组
 *
 * 核心（消息、朗读、录音、附件）永远不需要知道厂商是谁。
 */

const BUILTIN: readonly SpeechAdapter[] = [
  openaiHttpAdapter,
  dashscopeWsAdapter,
  templateHttpAdapter,
]

/** 供界面生成协议下拉：id + 展示名 + 支持的能力 */
export function listSpeechAdapters(): Array<Pick<SpeechAdapter, 'id' | 'label' | 'supports'>> {
  return BUILTIN.map((a) => ({ id: a.id, label: a.label, supports: [...a.supports] }))
}

export function resolveSpeechAdapter(protocol: string): SpeechAdapter | null {
  return BUILTIN.find((a) => a.id === protocol) ?? null
}

function requireAdapter(conn: SpeechConnection, kind: SpeechCapability): SpeechAdapter {
  const adapter = resolveSpeechAdapter(conn.protocol)
  if (!adapter) {
    throw new GatewayError(
      'model.config_invalid',
      `协议 ${conn.protocol} 没有语音适配器；语音请选 openai_compatible / dashscope_ws / custom_http`,
    )
  }
  if (!adapter.supports.includes(kind)) {
    const what = kind === 'tts' ? '语音合成' : '语音识别'
    throw new GatewayError('model.config_invalid', `${adapter.label} 不支持${what}`)
  }
  return adapter
}

/** 合成一段语音；调用方只管给文本和音色 */
export async function speak(
  conn: SpeechConnection,
  req: SynthesizeRequest,
  opts: SpeechRuntimeOptions = {},
): Promise<SynthesizeResult> {
  const adapter = requireAdapter(conn, 'tts')
  if (!adapter.synthesize) {
    throw new GatewayError('model.config_invalid', `${adapter.label} 没有实现语音合成`)
  }
  return adapter.synthesize(conn, req, opts)
}

/**
 * 流式合成：适配器支持就边收边发（首字延迟降到 1~2 秒），
 * 否则回退成「一次性合成后交出去一片」，行为与 speak 等价。
 */
export async function speakStream(
  conn: SpeechConnection,
  req: SynthesizeRequest,
  handlers: SynthesizeStreamHandlers,
  opts: SpeechRuntimeOptions = {},
): Promise<SynthesizeStreamResult & { streamed: boolean }> {
  const adapter = requireAdapter(conn, 'tts')
  if (adapter.synthesizeStream) {
    const out = await adapter.synthesizeStream(conn, req, handlers, opts)
    return { ...out, streamed: true }
  }
  if (!adapter.synthesize) {
    throw new GatewayError('model.config_invalid', `${adapter.label} 没有实现语音合成`)
  }
  const out = await adapter.synthesize(conn, req, opts)
  handlers.onChunk(out.bytes)
  return { mime: out.mime, usage: out.usage, streamed: false }
}

/** 把一段音频转成文本 */
export async function transcribeAudio(
  conn: SpeechConnection,
  req: TranscribeRequest,
  opts: SpeechRuntimeOptions = {},
): Promise<TranscribeResult> {
  const adapter = requireAdapter(conn, 'asr')
  if (!adapter.transcribe) {
    throw new GatewayError('model.config_invalid', `${adapter.label} 没有实现语音识别`)
  }
  return adapter.transcribe(conn, req, opts)
}

/** 连接自检：语音配置不能靠 chat 接口探，必须真的合成/识别一次 */
export async function probeSpeech(
  conn: SpeechConnection,
  kind: SpeechCapability,
  opts: SpeechRuntimeOptions = {},
): Promise<ProbeOutcome> {
  const startedAt = Date.now()
  const adapter = resolveSpeechAdapter(conn.protocol)
  if (!adapter?.probe) {
    return {
      ok: false,
      latencyMs: 0,
      errorKey: 'model.config_invalid',
      detail: `协议 ${conn.protocol} 无法自检语音`,
    }
  }
  if (!adapter.supports.includes(kind)) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      errorKey: 'model.config_invalid',
      detail: `${adapter.label} 不支持${kind === 'tts' ? '语音合成' : '语音识别'}`,
    }
  }
  return adapter.probe(conn, kind, opts)
}

export { openaiHttpAdapter } from './openai-http.js'
export { dashscopeWsAdapter, resolveDashscopeWsUrl } from './dashscope-ws.js'
export { templateHttpAdapter } from './template-http.js'
export type { AsrTemplate, HttpTemplateSpec, TtsTemplate } from './template-http.js'
export type {
  ProbeOutcome,
  SpeechAdapter,
  SpeechCapability,
  SpeechConnection,
  SpeechRuntimeOptions,
  SynthesizeStreamHandlers,
  SynthesizeStreamResult,
  SynthesizeRequest,
  SynthesizeResult,
  TranscribeRequest,
  TranscribeResult,
} from './types.js'
export { concatBytes, silentWav } from './types.js'
