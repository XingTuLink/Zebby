/**
 * @zebby/model-gateway —— 模型提供商适配层。
 * OpenAI 兼容 / Ollama 的流式归一化、真中止、usage 折算、
 * 密钥信封加密与连通性探测。
 */

export {
  createCipher,
  loadOrCreateCipher,
  loadOrCreateMasterKey,
  newTraceId,
  MASTER_KEY_ENC_VERSION,
  SecretSealError,
} from './crypto.js'
export type { SecretCipher } from './crypto.js'

export {
  GatewayError,
  isRetriableErrorKey,
  mapHttpStatus,
  normalizeFetchError,
  readErrorDetail,
  redactHeaders,
} from './errors.js'
export type { ModelErrorKey } from './errors.js'

export { parseSseEvents, parseNdjson, splitLines } from './streaming.js'
export { estimateInputTokens, estimateTokens } from './tokens.js'

export { OpenAICompatibleProvider } from './providers/openai-compatible.js'
export type { OpenAICompatOptions } from './providers/openai-compatible.js'
export { OllamaProvider } from './providers/ollama.js'
export type { OllamaOptions } from './providers/ollama.js'

export { createProvider } from './factory.js'
export { probeConnection } from './probe.js'
export type { ProbeResult } from './probe.js'
export { listModels } from './models.js'
export type { ModelListConnection, ModelListResult } from './models.js'
export { embedTexts, embedOne, probeEmbedding } from './embedding.js'
export type {
  EmbeddingConnection,
  EmbeddingProbeResult,
  EmbeddingResult,
  EmbeddingRuntimeOptions,
} from './embedding.js'

export { generateImage, generateVideo } from './media.js'
export type {
  GeneratedMedia,
  ImageGenInput,
  MediaConnection,
  MediaRuntimeOptions,
  VideoGenInput,
} from './media.js'

export { transcribe, synthesize, DEFAULT_AUDIO_TIMEOUT_MS } from './audio.js'
export type {
  AudioConnection,
  AudioRuntimeOptions,
  SynthesizeInput,
  SpeechFormat,
  TranscribeInput,
} from './audio.js'

export {
  speak,
  speakStream,
  transcribeAudio,
  probeSpeech,
  listSpeechAdapters,
  resolveSpeechAdapter,
  resolveDashscopeWsUrl,
  openaiHttpAdapter,
  dashscopeWsAdapter,
  templateHttpAdapter,
  concatBytes,
  silentWav,
} from './speech/index.js'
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
  AsrTemplate,
  TtsTemplate,
  HttpTemplateSpec,
} from './speech/index.js'

export type { FetchLike, ProviderConnection, ProviderRuntimeOptions } from './types.js'
