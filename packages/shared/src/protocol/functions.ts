import { z } from 'zod'
import {
  AI_WRITE_DIR_MAX,
  AI_WRITE_FILE_MAX,
} from './write.js'
import { ROOM_DOC_TITLE_MAX } from './workspace.js'

/** 展示名/议程文本统一限长，防止模型把整段发言塞进动作字段 */
const nameField = z.string().trim().min(1).max(100)
const reasonField = z.string().max(500).optional()

/**
 * 主持人动作白名单（zebby-fac）。
 * LLM 只提议；不在联合里的 type（如 mute_user/close_room）在校验阶段整条丢弃。
 */
export const facActionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('call_on'),
      target: nameField,
      reason: reasonField,
      /** 并行分工：给被点名者的子问题/视角，批量点名时每人一条 */
      task: z.string().trim().max(200).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('queue_order'),
      order: z.array(nameField).min(1).max(20),
      reason: reasonField,
    })
    .strict(),
  z
    .object({
      type: z.literal('return_to_agenda'),
      item: z.string().trim().min(1).max(300),
    })
    .strict(),
  z
    .object({
      type: z.literal('pivot_agenda'),
      new_item: z.string().trim().min(1).max(300),
      parked: z.string().trim().max(300).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('propose_board_item'),
      title: z.string().trim().min(1).max(500),
      owner: z.string().trim().max(100).optional(),
      origin_message_id: z.string().max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('propose_close'),
      condition: z.enum(['max_rounds', 'budget', 'converged', 'timeout']),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_assumption'),
      text: z.string().trim().min(1).max(500),
      basis: z.string().trim().max(500).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('ask_user'),
      question: z.string().trim().min(1).max(500),
      options: z.array(z.string().trim().min(1).max(200)).min(2).max(10),
      multi: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('correct_bias'),
      target: nameField,
      violation: z.string().trim().min(1).max(500),
      instruction: z.string().trim().max(500).optional(),
    })
    .strict(),
])
export type FacAction = z.infer<typeof facActionSchema>

export const facBlockSchema = z
  .object({ actions: z.array(facActionSchema).min(1).max(10) })
  .strict()
export type FacBlock = z.infer<typeof facBlockSchema>

/** 秘书看板操作白名单（zebby-board） */
export const boardOpSchema = z
  .discriminatedUnion('op', [
    z
      .object({
        op: z.literal('create'),
        title: z.string().trim().min(1).max(500),
        owner: z.string().trim().max(100).optional(),
        origin_message_id: z.string().max(100).optional(),
      })
      .strict(),
    z
      .object({
        op: z.literal('suspend'),
        item: z.string().trim().min(1).max(500),
      })
      .strict(),
    z
      .object({
        op: z.literal('transfer'),
        item: z.string().trim().min(1).max(500),
        to: z.string().trim().min(1).max(100),
      })
      .strict(),
  ])
  .superRefine((op, ctx) => {
    if (op.op === 'transfer' && !op.to.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'transfer requires to' })
    }
  })
export type BoardOp = z.infer<typeof boardOpSchema>

export const boardOpBlockSchema = z
  .object({ ops: z.array(boardOpSchema).min(1).max(10) })
  .strict()
export type BoardOpBlock = z.infer<typeof boardOpBlockSchema>

/** 起草人元数据块（zebby-draft）；草案正文本身是普通房间消息 */
export const draftMetaSchema = z
  .object({
    topic: z.string().trim().min(1).max(300),
    decisions: z.number().int().nonnegative().max(100),
    objections: z.number().int().nonnegative().max(100),
    non_respondents: z.array(z.string().trim().max(100)).max(50),
  })
  .strict()
export type DraftMeta = z.infer<typeof draftMetaSchema>

/** 会议阶段结构化产物：单条决议/待办/未决项 */
export const meetingStageItemSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    detail: z.string().trim().max(2000).optional(),
    /** 待办的负责人；只作展示，不强制解析成席位 */
    owner: z.string().trim().max(100).optional(),
  })
  .strict()
export type MeetingStageItem = z.infer<typeof meetingStageItemSchema>

/** 会议阶段结构化产物：一条假设（未确认但被当作前提） */
export const meetingStageAssumptionSchema = z
  .object({
    text: z.string().trim().min(1).max(500),
    /** 依据或来源；没有可留空 */
    basis: z.string().trim().max(500).optional(),
  })
  .strict()
export type MeetingStageAssumption = z.infer<typeof meetingStageAssumptionSchema>

/**
 * 阶段收口产物（状态机在轮次/超时/停滞后强制要求起草人产出）。
 * 四类必须出现；没有内容时给空数组，并在 emptyReasons 写明为什么。
 */
export const meetingStageSchema = z
  .object({
    decisions: z.array(meetingStageItemSchema).max(30),
    todos: z.array(meetingStageItemSchema).max(30),
    openItems: z.array(meetingStageItemSchema).max(30),
    assumptions: z.array(meetingStageAssumptionSchema).max(30),
    emptyReasons: z
      .object({
        decisions: z.string().trim().max(300).optional(),
        todos: z.string().trim().max(300).optional(),
        openItems: z.string().trim().max(300).optional(),
        assumptions: z.string().trim().max(300).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
export type MeetingStageResult = z.infer<typeof meetingStageSchema>

/**
 * AI 写作意图块（zebby-write）：只描述目标位置，正文取该条发言的已清洗正文。
 * 正文不放进围栏，避免 Markdown 代码块提前闭合围栏。
 */
export const writeBlockSchema = z
  .object({
    dir: z.string().trim().min(1).max(AI_WRITE_DIR_MAX),
    file: z.string().trim().min(1).max(AI_WRITE_FILE_MAX),
    title: z.string().trim().min(1).max(ROOM_DOC_TITLE_MAX).optional(),
  })
  .strict()
export type WriteBlock = z.infer<typeof writeBlockSchema>
