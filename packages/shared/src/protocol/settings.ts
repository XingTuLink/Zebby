import { z } from 'zod'

/** 设置域通用约束（前后端共用，后端入库前再 parse 一次） */
export const NAME_MAX = 40
const URL_MAX = 300
const MODEL_NAME_MAX = 120
const BIO_MAX = 500
const CONTACT_MAX = 200
export const PERSONALITY_MAX = 4000
/** 单个工作区未归档分身数量上限（配置中心配额守卫用） */
export const PERSONAS_MAX = 50
const PRICE_MAX = 10_000_000
const NUM_CTX_MAX = 131_072
/** 文档注入字符预算上限（模型级覆盖，不是模型总上下文） */
export const CONTEXT_BUDGET_MAX = 100_000

/**
 * 接口方言（不是传输方式）：决定用哪个适配器去说话。
 * - openai_compatible：OpenAI 形状的 HTTP 接口
 * - ollama：Ollama 形状的 HTTP 接口
 * - dashscope_ws：千问 WebSocket 语音协议
 * - custom_http：用户在 capability.template 里自定义的 HTTP 模板
 */
export const protocolSchema = z.enum([
  'openai_compatible',
  'ollama',
  'dashscope_ws',
  'custom_http',
])

/** 向量化接口只有两种方言：语音类协议不适用于 embedding */
export const embeddingProtocolSchema = z.enum(['openai_compatible', 'ollama'])
export const avatarKindSchema = z.enum(['default', 'upload'])
export const contactVisibilitySchema = z.enum(['workspace', 'private'])

/* ---------------------------------- 本人资料 ---------------------------------- */

export const profileSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  avatarKind: avatarKindSchema,
  /** 默认头像为内置资源键（default:<key>），上传为 asset:<id> */
  avatarRef: z.string().nullable(),
  bio: z.string(),
  contact: z.string(),
  contactVisibility: contactVisibilitySchema,
})
export type Profile = z.infer<typeof profileSchema>

export const profileUpdateSchema = z
  .object({
    displayName: z.string().trim().max(NAME_MAX).optional(),
    avatarKind: avatarKindSchema.optional(),
    avatarRef: z.string().max(200).nullable().optional(),
    bio: z.string().max(BIO_MAX).optional(),
    contact: z.string().max(CONTACT_MAX).optional(),
    contactVisibility: contactVisibilitySchema.optional(),
  })
  .strict()
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>

/* --------------------------------- 模型配置 --------------------------------- */

/**
 * 能力类型：连接层同构，只有调用端点与特有参数不同。
 * llm 对话 / asr 语音识别 / tts 语音合成 / image 生图 / video 生视频。
 */
export const modelConfigKindSchema = z.enum(['llm', 'asr', 'tts', 'image', 'video'])
export type ModelConfigKindDto = z.infer<typeof modelConfigKindSchema>

/** 模型可读入的模态：llm 声明能不能看图/看视频，决定群聊里是否把媒体交给它 */
export const modelModalitySchema = z.enum(['text', 'image', 'video', 'audio'])
export type ModelModality = z.infer<typeof modelModalitySchema>

/** 审批卡等对外界面里所有密钥一律显示成这个占位符 */
export const SECRET_MASK = '***'

/** 供应商预设 id；只影响表单带出，不限制用户改任何字段 */
export const providerPresetIdSchema = z.string().trim().max(60)
export type ProviderPresetId = z.infer<typeof providerPresetIdSchema>

/**
 * 供应商预设：只给「地址 + 协议 + 适用能力 + 提示」，不预填价格与模型名。
 * 厂商型号迭代很快，预填型号反而会引导用户填到过期值；模型名由用户自行填写。
 */
export interface ProviderPreset {
  id: ProviderPresetId
  label: string
  protocol: z.infer<typeof protocolSchema>
  baseUrl: string
  /** 这个地址适合配置成哪些能力 */
  kinds: ModelConfigKindDto[]
  /** 表单里的补充提示（例如百炼需要换成自己的 WorkspaceId 域名） */
  hint?: string
  /** 最近一次核对的日期与官方文档地址，避免把多年前的地址当成最新值 */
  verifiedAt: string
  sourceUrl: string
}

/** TTS 的一个可选音色；label 缺省时前端直接显示 id */
export const ttsVoiceSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    label: z.string().trim().max(80).optional(),
    /** 语言提示（如 zh-CN），用于按分身语言过滤音色 */
    lang: z.string().trim().max(20).optional(),
  })
  .strict()
export type TtsVoice = z.infer<typeof ttsVoiceSchema>

/**
 * 能力特有参数：asr 用语言与时长上限，tts 用音色清单与默认音色。
 * 两种能力共用同一对象形状，未用到的字段留空。
 */
export const modelCapabilitySchema = z
  .object({
    /** ASR：语言提示与单次时长上限 */
    languages: z.array(z.string().trim().max(20)).max(10).optional(),
    maxSeconds: z.number().int().min(1).max(3600).optional(),
    /** TTS：可用音色、默认音色、输出格式与单次字符上限 */
    voices: z.array(ttsVoiceSchema).max(200).optional(),
    defaultVoiceId: z.string().trim().max(120).optional(),
    format: z.enum(['mp3', 'wav', 'opus']).optional(),
    maxChars: z.number().int().min(1).max(20000).optional(),
    /** custom_http 的声明式模板：把任意厂商的 HTTP 形状映射成中性请求 */
    template: z.record(z.unknown()).optional(),
  })
  .strict()
export type ModelCapability = z.infer<typeof modelCapabilitySchema>

/**
 * 供应商预设目录。只维护「稳定地址 + 协议 + 适用能力」，不填价格与型号。
 * verifiedAt 只是最近一次核对时间，用户仍可自由改成自己的网关地址。
 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    kinds: ['llm', 'image', 'asr', 'tts'],
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://platform.openai.com/docs/api-reference',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek 开放平台',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    kinds: ['llm'],
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://api-docs.deepseek.com/',
  },
  {
    id: 'dashscope',
    label: '阿里云百炼（DashScope）',
    protocol: 'openai_compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    kinds: ['llm', 'image', 'video', 'asr', 'tts'],
    hint: '百炼的兼容模式地址可按业务空间换域名：https://{WorkspaceId}.dashscope.aliyuncs.com/compatible-mode/v1',
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://help.aliyun.com/zh/model-studio/',
  },
  {
    id: 'moonshot',
    label: '月之暗面 Kimi',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.moonshot.cn/v1',
    kinds: ['llm'],
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://platform.moonshot.cn/docs',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    protocol: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    kinds: ['llm', 'image', 'video'],
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://open.bigmodel.cn/dev/api',
  },
  {
    id: 'volcengine',
    label: '火山方舟（豆包）',
    protocol: 'openai_compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    kinds: ['llm', 'image', 'video', 'asr', 'tts'],
    hint: '模型名一般填方舟控制台的推理接入点 ID（ep-xxxx）',
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://www.volcengine.com/docs/82379',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    kinds: ['llm', 'image', 'video', 'asr', 'tts'],
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://docs.siliconflow.cn/',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    protocol: 'openai_compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    kinds: ['llm'],
    hint: 'Gemini 的 OpenAI 兼容端点，模型名如 gemini-2.5-flash',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://ai.google.dev/gemini-api/docs/openai',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    kinds: ['llm'],
    hint: '聚合多家模型，模型名形如 openai/gpt-5',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://openrouter.ai/docs',
  },
  {
    id: 'groq',
    label: 'Groq',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    kinds: ['llm'],
    hint: '模型名如 llama-3.3-70b-versatile',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://console.groq.com/docs/openai',
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    kinds: ['llm'],
    hint: '模型名如 mistral-large-latest',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://docs.mistral.ai/',
  },
  {
    id: 'xai',
    label: 'xAI（Grok）',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.x.ai/v1',
    kinds: ['llm'],
    hint: '模型名如 grok-4',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://docs.x.ai/docs/overview',
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    protocol: 'openai_compatible',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    kinds: ['llm'],
    hint: '模型名填 NIM API Catalog 中的模型 ID',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://docs.nvidia.com/nim/',
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.minimax.chat/v1',
    kinds: ['llm'],
    hint: '使用 MiniMax 的 OpenAI 兼容端点',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://platform.minimaxi.com/document',
  },
  {
    id: 'baidu',
    label: '百度千帆',
    protocol: 'openai_compatible',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    kinds: ['llm'],
    hint: '千帆 v2 兼容端点，模型名填控制台的模型 ID',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://cloud.baidu.com/doc/WENXINWORKSHOP/index.html',
  },
  {
    id: 'tencent',
    label: '腾讯混元',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    kinds: ['llm'],
    hint: '混元 OpenAI 兼容端点，模型名如 hunyuan-turbos-latest',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://cloud.tencent.com/document/product/1729',
  },
  {
    id: 'iflytek',
    label: '讯飞星火',
    protocol: 'openai_compatible',
    baseUrl: 'https://spark-api-open.xf-yun.com/v1',
    kinds: ['llm'],
    hint: '星火 OpenAI 兼容端点，模型名如 4.0Ultra',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://www.xfyun.cn/doc/spark/',
  },
  {
    id: 'stepfun',
    label: '阶跃星辰 StepFun',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.stepfun.com/v1',
    kinds: ['llm'],
    hint: '模型名如 step-2-16k',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://platform.stepfun.com/docs',
  },
  {
    id: 'lingyiwanwu',
    label: '零一万物 Yi',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.lingyiwanwu.com/v1',
    kinds: ['llm'],
    hint: '模型名如 yi-lightning',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://platform.lingyiwanwu.com/docs',
  },
  {
    id: 'baichuan',
    label: '百川智能',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.baichuan-ai.com/v1',
    kinds: ['llm'],
    hint: '模型名如 Baichuan4',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://platform.baichuan-ai.com/docs',
  },
  {
    id: 'huggingface',
    label: 'Hugging Face',
    protocol: 'openai_compatible',
    baseUrl: 'https://router.huggingface.co/v1',
    kinds: ['llm'],
    hint: 'HF Inference Providers 兼容端点，模型名形如 meta-llama/Llama-3.3-70B-Instruct',
    verifiedAt: '2026-12-10',
    sourceUrl: 'https://huggingface.co/docs/inference-providers',
  },
  {
    id: 'ollama',
    label: 'Ollama（本地）',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    kinds: ['llm'],
    verifiedAt: '2026-11-01',
    sourceUrl: 'https://github.com/ollama/ollama/blob/main/docs/api.md',
  },
  {
    id: 'custom',
    label: '自定义 / 自建网关',
    protocol: 'openai_compatible',
    baseUrl: '',
    kinds: ['llm', 'image', 'video', 'asr', 'tts'],
    verifiedAt: '2026-11-01',
    sourceUrl: '',
  },
]

export function findProviderPreset(id: string | null | undefined): ProviderPreset | null {
  if (!id) return null
  return PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null
}

export const modelConfigSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  /** 能力类型：llm 对话 / asr 语音识别 / tts 语音合成 / image 生图 / video 生视频 */
  kind: modelConfigKindSchema,
  /** 能力特有参数；llm 为 null */
  capability: modelCapabilitySchema.nullable(),
  protocol: protocolSchema,
  baseUrl: z.string(),
  modelName: z.string(),
  /** 每百万 token 单价（输入/输出）；0 表示用户尚未填写 */
  priceInputPerMtok: z.number(),
  priceOutputPerMtok: z.number(),
  /**
   * 模型真实上下文窗口（token）；Ollama 会作为 num_ctx 下发，
   * 其他协议只用于推导文档预算；null = 未知。
   */
  numCtx: z.number().int().nullable(),
  /** 文档注入字符预算；null = 按模型窗口推导，窗口未知时用 16000 */
  contextBudget: z.number().int().nullable(),
  /** 供应商预设 id；null 表示用户自己填的地址 */
  providerPreset: z.string().nullable(),
  /** 可读入的模态；llm 缺省只有 text，声明 image/video 后才会把媒体交给它 */
  inputModalities: z.array(modelModalitySchema),
  /** 是否支持原生工具调用；false 时仍可用文本动作块降级路径 */
  supportsTools: z.boolean(),
  /** 是否为推理模型（用于前端提示与调用参数） */
  supportsReasoning: z.boolean(),
  enabled: z.boolean(),
  /** 每种能力至多一个默认：设默认 ASR 不会顶掉默认 LLM */
  isDefault: z.boolean(),
  createdAt: z.number().int(),
  /** 归档时间（毫秒）；null = 未归档。删除即归档，可恢复 */
  archivedAt: z.number().int().nullable(),
})
export type ModelConfig = z.infer<typeof modelConfigSchema>

const price = z.number().min(0).max(PRICE_MAX)
const numCtx = z.number().int().min(1).max(NUM_CTX_MAX)
const contextBudget = z.number().int().min(1).max(CONTEXT_BUDGET_MAX)
const baseUrl = z.string().trim().min(1).max(URL_MAX)
const modelName = z.string().trim().min(1).max(MODEL_NAME_MAX)

export const modelConfigCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX),
    /** 缺省为对话模型，保证老调用方语义不变 */
    kind: modelConfigKindSchema.default('llm'),
    capability: modelCapabilitySchema.nullish(),
    protocol: protocolSchema,
    baseUrl,
    modelName,
    /** 明文密钥仅出现在写请求；空串/null 表示无密钥 */
    apiKey: z.string().max(400).nullish(),
    /** 价格留空交给用户填写：缺省 0 表示未填写 */
    priceInputPerMtok: price.default(0),
    priceOutputPerMtok: price.default(0),
    numCtx: numCtx.nullish(),
    contextBudget: contextBudget.nullish(),
    providerPreset: providerPresetIdSchema.nullish(),
    /** 可读入模态；llm 缺省只有 text */
    inputModalities: z.array(modelModalitySchema).max(4).optional(),
    supportsTools: z.boolean().optional(),
    supportsReasoning: z.boolean().optional(),
    enabled: z.boolean().default(true),
    /** 显式设为该能力的默认（同工作区同能力的其余配置自动取消标记） */
    isDefault: z.boolean().optional(),
  })
  .strict()
export type ModelConfigCreate = z.infer<typeof modelConfigCreateSchema>

/** kind 建库后不可改：分身按 llm 引用配置，改类型会让既有引用失去语义 */
export const modelConfigPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX).optional(),
    capability: modelCapabilitySchema.nullish(),
    protocol: protocolSchema.optional(),
    baseUrl: baseUrl.optional(),
    modelName: modelName.optional(),
    /** 给出非空串=更换密钥；null=清除；字段缺省=保持不变 */
    apiKey: z.string().max(400).nullish(),
    priceInputPerMtok: price.optional(),
    priceOutputPerMtok: price.optional(),
    numCtx: numCtx.nullish(),
    contextBudget: contextBudget.nullish(),
    providerPreset: providerPresetIdSchema.nullish(),
    inputModalities: z.array(modelModalitySchema).max(4).optional(),
    supportsTools: z.boolean().optional(),
    supportsReasoning: z.boolean().optional(),
    enabled: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
export type ModelConfigPatch = z.infer<typeof modelConfigPatchSchema>

/** llm 的默认模态：不声明就只能读文字，群里发图/视频时会被静默跳过 */
export function defaultInputModalities(kind: ModelConfigKindDto): ModelModality[] {
  return kind === 'llm' ? ['text'] : []
}

/** 该模型能否读入某种媒体 */
export function supportsModality(
  config: { kind: string; inputModalities?: readonly string[] | null },
  modality: 'image' | 'video' | 'audio',
): boolean {
  if (config.kind !== 'llm') return false
  return (config.inputModalities ?? []).includes(modality)
}

/* ---------------------------------- 分身 ---------------------------------- */

export const personaSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  modelConfigId: z.string(),
  name: z.string(),
  nameKey: z.string(),
  avatarKind: avatarKindSchema,
  avatarRef: z.string().nullable(),
  personality: z.string(),
  /** 默认议事席位；null=普通分身 */
  defaultSeatRole: z.enum(['facilitator', 'clerk', 'draftsperson']).nullable(),
  /** TTS 音色 id；null=跟随默认 TTS 配置的 defaultVoiceId */
  voiceId: z.string().max(120).nullable(),
  archivedAt: z.number().int().nullable(),
})
export type Persona = z.infer<typeof personaSchema>

export const personaCreateSchema = z
  .object({
    modelConfigId: z.string().min(1),
    name: z.string().trim().min(1).max(NAME_MAX),
    avatarKind: avatarKindSchema.default('default'),
    avatarRef: z.string().max(200).nullable().default(null),
    personality: z.string().max(PERSONALITY_MAX).default(''),
    /** 默认议事席位；缺省/null=普通分身 */
    defaultSeatRole: z.enum(['facilitator', 'clerk', 'draftsperson']).nullable().optional(),
    /** TTS 音色 id；缺省/null=跟随默认 TTS 配置 */
    voiceId: z.string().trim().max(120).nullable().default(null),
  })
  .strict()
export type PersonaCreate = z.infer<typeof personaCreateSchema>

export const personaPatchSchema = z
  .object({
    modelConfigId: z.string().min(1).optional(),
    name: z.string().trim().min(1).max(NAME_MAX).optional(),
    avatarKind: avatarKindSchema.optional(),
    avatarRef: z.string().max(200).nullable().optional(),
    personality: z.string().max(PERSONALITY_MAX).optional(),
    /** 三态：缺省保持、null 清除、非空更换 */
    defaultSeatRole: z.enum(['facilitator', 'clerk', 'draftsperson']).nullable().optional(),
    /** 三态：缺省保持、null 回落到默认音色、非空指定音色 */
    voiceId: z.string().trim().max(120).nullable().optional(),
  })
  .strict()
export type PersonaPatchInput = z.infer<typeof personaPatchSchema>

/** 性格「优化表达」：用所选模型把草稿/一句话扩写成完整分身性格 */
export const personaRefineSchema = z
  .object({
    modelConfigId: z.string().min(1),
    /** 分身名（可空）；帮助模型贴合身份 */
    name: z.string().trim().max(NAME_MAX).default(''),
    /** 现有性格草稿（可空，但 name/personality 至少一个非空） */
    personality: z.string().max(PERSONALITY_MAX).default(''),
  })
  .strict()
  .refine((d) => d.name.trim().length > 0 || d.personality.trim().length > 0, {
    message: 'name or personality required',
    path: ['personality'],
  })
export type PersonaRefineRequest = z.infer<typeof personaRefineSchema>

export const personaRefineResponseSchema = z
  .object({ personality: z.string().min(1).max(PERSONALITY_MAX) })
  .strict()
export type PersonaRefineResponse = z.infer<typeof personaRefineResponseSchema>

/* ---------------------------------- 头像资源 ---------------------------------- */

export const avatarAssetSchema = z.object({
  id: z.string(),
  /** 前端直接用于 <img src> 的地址 */
  url: z.string(),
  size: z.number().int(),
})
export type AvatarAsset = z.infer<typeof avatarAssetSchema>
