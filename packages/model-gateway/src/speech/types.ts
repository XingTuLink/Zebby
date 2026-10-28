import type { FetchLike } from '../types.js'

/**
 * 语音能力的**中性契约**。
 *
 * 外面有几十家厂商、四五种线格式（HTTP 二进制 / HTTP 返回 URL / multipart /
 * WebSocket 双向流 / 异步任务轮询），但 Zebby 内部只认这里的四个形状。
 * 适配器负责把厂商的差异全部吃掉；上层永远不知道背后是谁。
 */

export type SpeechCapability = 'tts' | 'asr'

/** 一次调用的连接信息（密钥已解密，仅在内存中） */
export interface SpeechConnection {
  /** 适配器 id，例如 openai_compatible / dashscope_ws / custom_http */
  protocol: string
  /** HTTP 的 baseUrl 或 WS 的完整地址 */
  baseUrl: string
  modelName: string
  apiKey?: string | null
  /** 已解析的能力参数（capability JSON），模板类适配器从这里取 template */
  options?: Record<string, unknown> | null
}

export interface SpeechRuntimeOptions {
  timeoutMs?: number
  /** 测试注入：替换全局 fetch（WS 适配器忽略此项） */
  fetchImpl?: FetchLike
}

export interface SynthesizeRequest {
  text: string
  voice: string
  format?: 'mp3' | 'wav' | 'opus'
  /** 0.25–4.0，仅部分厂商支持 */
  speed?: number
}

export interface SynthesizeResult {
  bytes: Uint8Array
  mime: string
  /** 厂商给出的计量（按字符计费的能力通常有） */
  usage?: { characters?: number }
}

/** 流式合成的回调：每收到一段音频就交出去，调用方负责立即写入响应流 */
export interface SynthesizeStreamHandlers {
  onChunk: (chunk: Uint8Array) => void
  /** 客户端断开时触发，适配器应尽快中止上游，避免白烧额度 */
  signal?: AbortSignal
}

export interface SynthesizeStreamResult {
  mime: string
  usage?: { characters?: number }
}

export interface TranscribeRequest {
  bytes: Uint8Array
  filename: string
  mime: string
  language?: string
}

export interface TranscribeResult {
  text: string
  usage?: { audioSeconds?: number }
}

export interface ProbeOutcome {
  ok: boolean
  latencyMs: number
  /** 给管理员看的短说明，不含密钥 */
  detail?: string
  errorKey?: string
}

export interface SpeechAdapter {
  /** 与 model_configs.protocol 对应 */
  id: string
  /** 界面展示名 */
  label: string
  supports: readonly SpeechCapability[]
  synthesize?(
    conn: SpeechConnection,
    req: SynthesizeRequest,
    opts?: SpeechRuntimeOptions,
  ): Promise<SynthesizeResult>
  /**
   * 流式合成：边收边回调，Promise 结束时表示音频已全部发出。
   * 未实现该方法的适配器由调用方回退到 synthesize（一次性拿到全部再发一片）。
   */
  synthesizeStream?(
    conn: SpeechConnection,
    req: SynthesizeRequest,
    handlers: SynthesizeStreamHandlers,
    opts?: SpeechRuntimeOptions,
  ): Promise<SynthesizeStreamResult>
  transcribe?(
    conn: SpeechConnection,
    req: TranscribeRequest,
    opts?: SpeechRuntimeOptions,
  ): Promise<TranscribeResult>
  /** 连接自检：语音配置不能靠 chat 接口探测，必须真的合成/识别一次 */
  probe?(
    conn: SpeechConnection,
    kind: SpeechCapability,
    opts?: SpeechRuntimeOptions,
  ): Promise<ProbeOutcome>
}

/** 拼接分片音频 */
export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** 1 秒静音 WAV：ASR 自检用，不依赖任何外部文件 */
export function silentWav(seconds = 1, sampleRate = 16000): Uint8Array {
  const samples = Math.floor(sampleRate * seconds)
  const data = new Uint8Array(samples * 2)
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(i + offset, text.charCodeAt(i))
  }
  write(0, 'RIFF')
  view.setUint32(4, 36 + data.length, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, data.length, true)
  const out = new Uint8Array(44 + data.length)
  out.set(new Uint8Array(header), 0)
  out.set(data, 44)
  return out
}
