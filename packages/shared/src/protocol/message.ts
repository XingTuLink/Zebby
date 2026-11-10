import { z } from 'zod'
import { ARTIFACT_REFS_MAX, artifactRefSchema, artifactRefsSchema } from './artifact.js'
import { messageStatusSchema, messageTypeSchema, senderKindSchema } from './enums.js'
import { PLAN_GOAL_MAX, PLAN_MAX_STEPS, planCardStepSchema, planStatusSchema } from './plan.js'
import { taskRunPayloadSchema } from './task.js'

/** 房间域长度约束（前后端共用） */
export const MESSAGE_TEXT_MAX = 20_000
/** 一条消息最多带几张图片（成本与上下文预算） */
export const MESSAGE_IMAGES_MAX = 3
/** 单张图片的尺寸上限（字节），服务端再校验一次 */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024
/** 旁观批注正文上限：旁注要短，避免变成第二战场 */
export const COMMENT_TEXT_MAX = 2_000
const EXCERPT_MAX = 500
export const HISTORY_LIMIT_DEFAULT = 50
export const HISTORY_LIMIT_MAX = 100

/* --------------------------------- 载荷 --------------------------------- */

/** 一条消息最多带几个媒体附件（成本与上下文预算） */
export const MESSAGE_ATTACHMENTS_MAX = 4

/** 媒体附件的种类：语音、视频、工作区文档 */
export const mediaKindSchema = z.enum(['audio', 'video', 'doc'])
export type MediaKind = z.infer<typeof mediaKindSchema>

/**
 * 媒体附件：入站为 source（用户提供的证据），出站为 derived（由文本生成的呈现）。
 * 派生物可重建，source 原件必须保留。
 */
export const mediaAttachmentSchema = z
  .object({
    assetId: z.string().min(1),
    mediaKind: mediaKindSchema,
    role: z.enum(['source', 'derived']),
    status: z.enum(['processing', 'ready', 'failed']),
    /** 语音转写稿或视频描述；正文列已有时可省略，便于检索与引用定位 */
    transcript: z.string().max(MESSAGE_TEXT_MAX).optional(),
    /** 失败原因键，前端按 i18n 渲染 */
    errorKey: z.string().max(80).optional(),
  })
  .strict()
export type MediaAttachment = z.infer<typeof mediaAttachmentSchema>

/** 人言引用：指向房间内一条消息；摘录由服务端从原文截取/兜底 */
const humanRefSchema = z
  .object({
    kind: z.literal('human'),
    messageId: z.string().min(1),
    /** 引用片段逐字摘录，由服务端从原文截取/兜底 */
    excerpt: z.string().max(EXCERPT_MAX),
  })
  .strict()

/**
 * 资料引用（工作区文件/知识库）：v0.1 只约定形状与卡片渲染，
 * 没有数据生产方；文件权限链随知识库阶段落地。
 */
const kbRefSchema = z
  .object({
    kind: z.literal('kb'),
    fileId: z.string().min(1),
    fileName: z.string().min(1).max(200),
    /** 段落/章节标题等定位提示 */
    section: z.string().max(200).optional(),
    /** 可跳转的来源定位（无权限打开时前端仍只展示卡片） */
    anchor: z.string().max(500).optional(),
  })
  .strict()

/** 旧形状（无 kind）按人言引用兼容解析 */
export const messageRefSchema = z.preprocess((value) => {
  if (value && typeof value === 'object' && !('kind' in value)) {
    return { kind: 'human', ...(value as Record<string, unknown>) }
  }
  return value
}, z.discriminatedUnion('kind', [humanRefSchema, kbRefSchema]))
export type MessageRef = z.infer<typeof messageRefSchema>

/** 真人发消息时提交的人言引用（只需 id，摘录一律由服务端截取） */
export const humanRefInputSchema = z.object({ messageId: z.string().min(1) }).strict()

/** 真人发消息时附带的资料引用：只需工作区文档 id，文件名由服务端按库内标题补齐 */
export const docRefInputSchema = z.object({ docId: z.string().min(1) }).strict()

/** 真人入站引用：引用一条消息，或附带一份工作区文档 */
export const messageRefInputSchema = z.union([humanRefInputSchema, docRefInputSchema])
export type MessageRefInput = z.infer<typeof messageRefInputSchema>

/** 外部工具调用的执行状态；record 随工具消息一起广播 */
export const toolCallStatusSchema = z.enum([
  'running',
  'ok',
  'error',
  'timeout',
  'denied',
  'aborted',
  'skipped',
])
export type ToolCallStatus = z.infer<typeof toolCallStatusSchema>

/**
 * 工具被拒绝的具体原因：前端与模型据此判断该去改哪里，
 * 而不是把「未绑定 / 服务器停用 / 工具下线 / 房间开关」都笼统说成「没有权限」。
 */
export const toolDeniedReasonSchema = z.enum([
  /** 工具存在，但该分身没有勾选 */
  'notBound',
  /** 服务器被停用 */
  'serverDisabled',
  /** 服务器已删除（归档） */
  'serverArchived',
  /** 找不到模型写的服务器名 */
  'serverNotFound',
  /** 服务器仍可用但工具这一次取不到：连接池里在跑、或模型用的是合成服务器名 */
  'toolUnavailable',
  /** 工具已不在服务器的工具清单里 */
  'toolMissing',
  /** 归一后命中多台启用中的同名服务器，无法确定 */
  'serverAmbiguous',
  /** 房间关闭了工具能力（内置工具） */
  'roomToolsOff',
  /** 房间未开启脚本执行（内置 shell/fs 工具） */
  'shellOff',
  /** 配置类内置工具只对管理员/主持人开放 */
  'configOff',
  /** 房间未开启日志诊断 */
  'diagnosticsOff',
])
export type ToolDeniedReason = z.infer<typeof toolDeniedReasonSchema>

export const toolCallRecordSchema = z
  .object({
    callId: z.string(),
    serverId: z.string(),
    serverName: z.string(),
    toolName: z.string(),
    /** 已按敏感键名脱敏的参数，仅用于展示 */
    arguments: z.record(z.unknown()),
    status: toolCallStatusSchema,
    /** status 为 denied 时的具体原因；旧记录可能没有 */
    deniedReason: toolDeniedReasonSchema.optional(),
    /** 结果摘要（短），用于折叠态展示 */
    resultSummary: z.string().optional(),
    /** 结果全文（截断后），展开时展示 */
    resultText: z.string().optional(),
    errorKey: z.string().optional(),
    durationMs: z.number().int().optional(),
    /** 开始执行的时刻（epoch ms），前端据此显示已执行时长 */
    startedAt: z.number().int().optional(),
    /** 执行中的实时输出尾部（当前只用于 shell），完成后清空 */
    progressText: z.string().optional(),
  })
  .strict()
export type ToolCallRecord = z.infer<typeof toolCallRecordSchema>

/**
 * 载荷形状随 type 判别，渲染管线据此分发。
 * reasoning 为推理模型的思考过程全文（可空）；只用于展示，不进入模型上下文。
 */
export const messagePayloadSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('text'),
      text: z.string(),
      reasoning: z.string().optional(),
      /** 本条消息附带的图片资产 id；最多 MESSAGE_IMAGES_MAX 张 */
      imageAssetIds: z.array(z.string().min(1)).max(MESSAGE_IMAGES_MAX).optional(),
      /** 本条消息附带的媒体（语音等）；图片仍走 imageAssetIds 的多模态通道 */
      attachments: z.array(mediaAttachmentSchema).max(MESSAGE_ATTACHMENTS_MAX).optional(),
      /** 本轮生成的产物（最多 ARTIFACT_REFS_MAX 个），气泡内渲染为产物卡 */
      artifacts: artifactRefsSchema.optional(),
      /** 本条是并行批次的总结帖：指向被汇总的原帖 id，前端据此折叠展示 */
      summaryOf: z.array(z.string().min(1)).max(10).optional(),
      /** presentation 标记：facilitation=纯调度记录，前端渲染为单行动作条 */
      kind: z.literal('facilitation').optional(),
      /** 本次受理的任务锚点；旧消息没有，前端按父消息兼容旧并链 */
      invokeId: z.string().min(1).optional(),
      /** 本次受理内的消息片段序号；旧消息没有 */
      seq: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('image'),
      imageAssetIds: z.array(z.string().min(1)).max(MESSAGE_IMAGES_MAX),
      reasoning: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('quote'),
      text: z.string(),
      reasoning: z.string().optional(),
      refs: z.array(messageRefSchema),
      /** 超过引用上限而未展示的条数；旧数据缺省视为 0 */
      refsOmitted: z.number().int().nonnegative().optional(),
      /** 带引用的消息同样可以携带媒体（例如「引用这条并补一段语音」） */
      attachments: z.array(mediaAttachmentSchema).max(MESSAGE_ATTACHMENTS_MAX).optional(),
      /** 本次受理的任务锚点；旧消息没有，前端按父消息兼容旧并链 */
      invokeId: z.string().min(1).optional(),
      /** 本次受理内的消息片段序号；旧消息没有 */
      seq: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({ type: z.literal('system'), text: z.string(), kind: z.string().max(80).optional() })
    .strict(),
  z
    .object({
      type: z.literal('status'),
      text: z.string(),
      kind: z.string().max(80).optional(),
      /** 本次受理的任务锚点；旧消息没有 */
      invokeId: z.string().min(1).optional(),
      /** 本次受理内的消息片段序号；旧消息没有 */
      seq: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('tool'),
      /** 第几轮工具调用（从 1 开始） */
      round: z.number().int().nonnegative(),
      invokeId: z.string(),
      /** 发起该轮工具请求的分身消息 */
      parentMessageId: z.string(),
      calls: z.array(toolCallRecordSchema),
      /** 本轮工具调用新增/变更的工作区文件，挂在本轮工具消息上 */
      artifacts: artifactRefsSchema.optional(),
      /** 本次受理内的消息片段序号；旧消息没有 */
      seq: z.number().int().nonnegative().optional(),
      /** 计划中间步骤等内部工具记录：只落库追溯，不上时间线 */
      hidden: z.boolean().optional(),
    })
    .strict(),
  // 纯产物输出：没有正文，只承载产物卡（定时任务报告用）
  z
    .object({
      type: z.literal('artifact'),
      artifacts: z.array(artifactRefSchema).min(1).max(ARTIFACT_REFS_MAX),
      /** 兜底可读文本：旧客户端只认 text 时也能显示一句说明 */
      text: z.string().optional(),
      reasoning: z.string().optional(),
    })
    .strict(),
  // 旁观批注：作者名由服务端按席位/账号补齐，客户端不能自报
  z
    .object({
      type: z.literal('comment'),
      text: z.string(),
      authorName: z.string(),
    })
    .strict(),
  // 定时任务运行卡：摘要与状态上时间线，正文与完整报告不进消息
  taskRunPayloadSchema,
  // 群聊任务计划卡：整份计划挂一条消息，执行中通过 message.updated 刷新进度
  z
    .object({
      type: z.literal('plan'),
      planId: z.string().min(1),
      /** 本次受理锚点：停止按钮据此中止 */
      invokeId: z.string().min(1),
      /** 重规划版本号：首次为 0，每次重规划 +1 */
      revision: z.number().int().nonnegative(),
      status: planStatusSchema,
      goal: z.string().max(PLAN_GOAL_MAX),
      steps: z.array(planCardStepSchema).max(PLAN_MAX_STEPS),
    })
    .strict(),
])
export type MessagePayload = z.infer<typeof messagePayloadSchema>

/* --------------------------------- DTO --------------------------------- */

/**
 * 消息 DTO。流式期间 status='streaming'，正文随 delta 增长；
 * aborted 消息保留半截（灰色草稿，不计入 AI 上下文）。
 */
export const messageDtoSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  senderKind: senderKindSchema,
  /** 真人无账号阶段为 null；persona 消息同时给 personaId */
  senderId: z.string().nullable(),
  personaId: z.string().nullable(),
  type: messageTypeSchema,
  payload: messagePayloadSchema,
  status: messageStatusSchema,
  /** 被钉住的关键发言：不参与压缩，始终逐字注入会议模式上下文 */
  pinned: z.boolean(),
  threadRootId: z.string().nullable(),
  replyToId: z.string().nullable(),
  /** 用量与费用（done 时结算；估算记账 costEstimated=true） */
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  cost: z.number().nonnegative(),
  costEstimated: z.boolean(),
  modelConfigId: z.string().nullable(),
  /** 毫秒时间戳 */
  createdAt: z.number().int(),
})
export type MessageDto = z.infer<typeof messageDtoSchema>

/* ------------------------------ 真人发言请求 ------------------------------ */

/**
 * POST /api/rooms/:id/messages 入参。
 * 真人消息成功落库即为让路确认（R-02），并可按 @ 触发分身。
 */
export const messageCreateSchema = z
  .object({
    text: z.string().trim().max(MESSAGE_TEXT_MAX).optional(),
    refs: z.array(messageRefInputSchema).max(20).optional(),
    threadRootId: z.string().min(1).nullable().optional(),
    replyToId: z.string().min(1).nullable().optional(),
    /** 消息内 @ 的分身 id；空/缺省=不触发，'all' 语义走 invoke 接口 */
    mentionPersonaIds: z.array(z.string().min(1)).max(20).optional(),
    /** 本条消息附带的图片资产 id（图片须先通过 /api/assets/images 上传拿到 id）；最多 MESSAGE_IMAGES_MAX 张 */
    imageAssetIds: z.array(z.string().min(1)).max(MESSAGE_IMAGES_MAX).optional(),
    /** 本条消息附带的语音/视频资产 id（须先通过 /api/rooms/:id/media 上传）；最多 MESSAGE_ATTACHMENTS_MAX 个 */
    attachmentAssetIds: z.array(z.string().min(1)).max(MESSAGE_ATTACHMENTS_MAX).optional(),
  })
  .strict()
  .refine(
    (p) =>
      p.text ||
      (p.imageAssetIds && p.imageAssetIds.length > 0) ||
      (p.attachmentAssetIds && p.attachmentAssetIds.length > 0),
    { message: 'message.empty' },
  )
export type MessageCreate = z.infer<typeof messageCreateSchema>

/** 钉住/取消钉住请求体 */
export const messagePinRequestSchema = z.object({ pinned: z.boolean() }).strict()
export type MessagePinRequest = z.infer<typeof messagePinRequestSchema>

/* -------------------------------- 旁观批注 -------------------------------- */

/** POST /api/rooms/:id/comments 入参：只收正文，作者名由服务端按身份补齐 */
export const commentCreateSchema = z
  .object({ text: z.string().trim().min(1).max(COMMENT_TEXT_MAX) })
  .strict()
export type CommentCreate = z.infer<typeof commentCreateSchema>

/* ------------------------------ 历史游标分页 ------------------------------ */

export const historyQuerySchema = z
  .object({
    /** 传消息 id：返回该消息之前（更旧）的一页 */
    before: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(HISTORY_LIMIT_MAX).optional(),
  })
  .strict()
export type HistoryQuery = z.infer<typeof historyQuerySchema>

export const messagePageSchema = z.object({
  messages: z.array(messageDtoSchema),
  /** 更早一页的游标；无更多为 null */
  nextBefore: z.string().nullable(),
})
export type MessagePage = z.infer<typeof messagePageSchema>

/* ------------------------------- 全文搜索 ------------------------------- */

/** 搜索关键词上限（字符） */
export const MESSAGE_SEARCH_QUERY_MAX = 200
/** 搜索命中条数默认值 */
export const MESSAGE_SEARCH_LIMIT_DEFAULT = 30
/** 搜索命中条数上限 */
export const MESSAGE_SEARCH_LIMIT_MAX = 50
/** 上下文窗口：命中消息前后各取多少条 */
export const MESSAGE_CONTEXT_RADIUS = 20

/** GET /api/rooms/:id/search 查询参数 */
export const messageSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(MESSAGE_SEARCH_QUERY_MAX),
    limit: z.coerce.number().int().min(1).max(MESSAGE_SEARCH_LIMIT_MAX).optional(),
  })
  .strict()
export type MessageSearchQuery = z.infer<typeof messageSearchQuerySchema>

/** 单条命中：消息本体 + 服务端截取的纯文本片段 */
export const messageSearchHitSchema = z
  .object({
    message: messageDtoSchema,
    snippet: z.string(),
  })
  .strict()
export type MessageSearchHitDto = z.infer<typeof messageSearchHitSchema>

export const messageSearchResponseSchema = z
  .object({ hits: z.array(messageSearchHitSchema) })
  .strict()
export type MessageSearchResponse = z.infer<typeof messageSearchResponseSchema>

/** 命中消息的上下文窗口（按插入序正序） */
export const messageContextResponseSchema = z
  .object({ messages: z.array(messageDtoSchema) })
  .strict()
export type MessageContextResponse = z.infer<typeof messageContextResponseSchema>

/* --------------------------------- 线程 --------------------------------- */

/** 线程浮层数据：根消息 + 全部回复（按插入序） */
export const threadResponseSchema = z
  .object({
    root: messageDtoSchema,
    replies: z.array(messageDtoSchema),
  })
  .strict()
export type ThreadResponse = z.infer<typeof threadResponseSchema>
