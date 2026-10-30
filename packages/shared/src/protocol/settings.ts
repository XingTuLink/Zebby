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
/** 工作区注入字符预算上限（模型级覆盖） */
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

/** 能力类型：三类共用连接层，只有调用端点与特有参数不同 */
export const modelConfigKindSchema = z.enum(['llm', 'asr', 'tts'])
export type ModelConfigKindDto = z.infer<typeof modelConfigKindSchema>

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

export const modelConfigSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  /** 能力类型：llm 对话 / asr 语音识别 / tts 语音合成 */
  kind: modelConfigKindSchema,
  /** 能力特有参数；llm 为 null */
  capability: modelCapabilitySchema.nullable(),
  protocol: protocolSchema,
  baseUrl: z.string(),
  modelName: z.string(),
  /** 每百万 token 单价（输入/输出） */
  priceInputPerMtok: z.number(),
  priceOutputPerMtok: z.number(),
  /** Ollama 上下文窗口 token 数；null = 沿用 Ollama 默认 */
  numCtx: z.number().int().nullable(),
  /** 工作区注入字符预算；null = 跟随全局默认 16000 */
  contextBudget: z.number().int().nullable(),
  enabled: z.boolean(),
  /** 每种能力至多一个默认：设默认 ASR 不会顶掉默认 LLM */
  isDefault: z.boolean(),
  createdAt: z.number().int(),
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
    priceInputPerMtok: price.default(0),
    priceOutputPerMtok: price.default(0),
    numCtx: numCtx.nullish(),
    contextBudget: contextBudget.nullish(),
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
    enabled: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
export type ModelConfigPatch = z.infer<typeof modelConfigPatchSchema>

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
