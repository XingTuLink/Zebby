import { z } from 'zod'
import { errorPayloadSchema } from './common.js'
import { messageDtoSchema, messageRefSchema } from './message.js'
import { roomDtoSchema, roomMemberDtoSchema } from './room.js'
import { boardItemDtoSchema } from './board.js'
import { evidenceDtoSchema } from './evidence.js'
import { writeProposalDtoSchema } from './write.js'
import { configProposalDtoSchema } from './config.js'
import { roomSignalsSnapshotSchema } from './signals.js'
import { taskDtoSchema, taskProposalDtoSchema, taskRunDtoSchema } from './task.js'

/**
 * WebSocket 协议（/ws/room/:roomId）。
 * Client → Server：轻量实时指令；产生内容的动作仍走 REST。
 * Server → Client：全部事件带房间频道内单调递增 eventId。
 */

// ---------- Client → Server ----------

export const clientOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('hello'),
      clientTs: z.number().int(),
      /** 重连时携带最后收到的 eventId；命中事件窗则只收增量，否则重下快照 */
      lastEventId: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ op: z.literal('typing'), state: z.boolean() }).strict(),
  z.object({ op: z.literal('raise_hand') }).strict(),
  z.object({ op: z.literal('lower_hand') }).strict(),
  z.object({ op: z.literal('abort'), invokeId: z.string().min(1).nullable().optional() }).strict(),
  // 主持人 ask_user 后真人提交的决策选择：selected 为选项文本数组（单选长度 1）
  z
    .object({
      op: z.literal('decision.submit'),
      question: z.string().trim().min(1).max(500),
      selected: z.array(z.string().trim().min(1).max(200)).min(1).max(10),
    })
    .strict(),
  z.object({ op: z.literal('ack'), lastEventId: z.number().int() }).strict(),
])
export type ClientOp = z.infer<typeof clientOpSchema>

// ---------- Server → Client ----------

/** 每个下行事件的公共信封 */
const envelope = <T extends string, P extends z.ZodTypeAny>(event: T, payload: P) =>
  z.object({
    eventId: z.number().int().nonnegative(),
    event: z.literal(event),
    payload: payload,
  })

export const presenceStatusSchema = z.enum(['online', 'offline', 'typing', 'reconnecting'])

/** 工作区变更范围：只改文档、只改文件，或两者都变 */
export const workspaceScopeSchema = z.enum(['docs', 'files', 'all'])
export type WorkspaceScope = z.infer<typeof workspaceScopeSchema>

/**
 * 变更是否覆盖某一类资源：缺省 scope 视为两者都变（兼容不带 scope 的旧广播）。
 */
export function workspaceScopeMatches(
  scope: WorkspaceScope | undefined,
  target: 'docs' | 'files',
): boolean {
  return scope === undefined || scope === 'all' || scope === target
}

/** 合并同一房间的两次变更：文档 + 文件 → 全部 */
export function mergeWorkspaceScope(left: WorkspaceScope, right: WorkspaceScope): WorkspaceScope {
  return left === right ? left : 'all'
}

/**
 * 房间生命周期事件类型（落 event_logs，可审计）。
 * reconnecting 是宽限期内的易失态，只走 presence，不落事件流。
 */
export const roomEventKindSchema = z.enum(['member.join', 'member.leave', 'member.reconnect'])
export type RoomEventKind = z.infer<typeof roomEventKindSchema>

/** 生命周期事件中的席位描述 */
const lifecycleMemberSchema = z
  .object({
    memberId: z.string(),
    memberKind: z.enum(['human', 'persona']),
    displayName: z.string(),
  })
  .strict()
export type LifecycleMember = z.infer<typeof lifecycleMemberSchema>

/** 快照基线：房间元信息、席位、最近一页消息 */
const snapshotPayloadSchema = z
  .object({
    serverTs: z.number().int(),
    room: roomDtoSchema,
    members: z.array(roomMemberDtoSchema),
    messages: z.array(messageDtoSchema),
    /** 房间内各线程根消息的回复总数（含不在本页消息窗口内的回复） */
    threadCounts: z.record(z.string(), z.number().int().nonnegative()),
    /** 会议待办事项（含已处理，客户端按状态分两档展示） */
    board: z.array(boardItemDtoSchema),
    /** 花茄计数与分身信号基线 */
    signals: roomSignalsSnapshotSchema,
    /** 最近证据卡（时间线补显；旧事件窗不回放） */
    evidences: z.array(evidenceDtoSchema).optional(),
    /** 待真人确认的 AI 写作提案 */
    writeProposals: z.array(writeProposalDtoSchema).optional(),
    /** 待管理员确认的全局配置变更提案 */
    configProposals: z.array(configProposalDtoSchema).optional(),
    /** 待真人确认的定时任务草案（仅内存驻留，确认前不落库） */
    taskProposals: z.array(taskProposalDtoSchema).optional(),
    /** 议事模式旁观批注基线（不进时间线） */
    comments: z.array(messageDtoSchema).optional(),
  })
  .strict()

/**
 * 频道内可回放事件（重放窗口中持久化的事件）。
 * snapshot/replay 只是连接基线动作，本身不可回放，避免类型自引用。
 */
const broadcastEventSchema = z.discriminatedUnion('event', [
  envelope('room.updated', z.object({ room: roomDtoSchema }).strict()),
  envelope('message.created', z.object({ message: messageDtoSchema }).strict()),
  // 已有消息的整行更新（工具调用记录由 running 推进到终态）
  envelope('message.updated', z.object({ message: messageDtoSchema }).strict()),
  envelope(
    'message.delta',
    z.object({ messageId: z.string(), textDelta: z.string() }).strict(),
  ),
  envelope(
    'message.reasoning',
    z.object({ messageId: z.string(), textDelta: z.string() }).strict(),
  ),
  envelope(
    'message.done',
    z
      .object({
        messageId: z.string(),
        tokensIn: z.number().int(),
        tokensOut: z.number().int(),
        cost: z.number(),
        costEstimated: z.boolean(),
        /** 终态规范文本（AI 引用标记块剥离后的正文）；缺省表示沿用流式文本 */
        text: z.string().optional(),
        /** 终态引用；存在时消息落为 quote 类型 */
        refs: z.array(messageRefSchema).optional(),
        /** 超过引用上限而未下发的条数；缺省表示没有截断 */
        refsOmitted: z.number().int().nonnegative().optional(),
      })
      .strict(),
  ),
  envelope(
    'message.aborted',
    z.object({ messageId: z.string(), partialKept: z.boolean() }).strict(),
  ),
  envelope('message.failed', z.object({ messageId: z.string(), errorKey: z.string() }).strict()),
  // 自动接龙中分身判定本轮静默：流式占位消息撤回（用量仍计费，消息不进时间线）
  envelope('message.removed', z.object({ messageId: z.string() }).strict()),
  // 议事模式旁观批注：不进时间线，前端独立状态收集
  envelope('comment.created', z.object({ comment: messageDtoSchema }).strict()),
  envelope('message.pinned', z.object({ messageId: z.string(), pinned: z.boolean() }).strict()),
  envelope(
    'presence',
    z
      .object({
        memberId: z.string(),
        status: presenceStatusSchema,
        memberKind: z.enum(['human', 'persona']).optional(),
        displayName: z.string().optional(),
      })
      .strict(),
  ),
  // 成员席位全量（新入席或被移出后整体替换）
  envelope('members.updated', z.object({ members: z.array(roomMemberDtoSchema) }).strict()),
  // 房主移出席位：仅推给被移出的连接，随后服务端正常关闭该连接
  envelope('member.kicked', z.object({ memberId: z.string() }).strict()),
  envelope(
    'queue',
    z.object({ speak: z.array(z.string()), hands: z.array(z.string()) }).strict(),
  ),
  // 房间内是否有在途发言（含工具轮间隙）：前端据此常驻"中止"按钮与"仍在处理"提示
  envelope('invoke.busy', z.object({ active: z.boolean() }).strict()),
  // 自由模式串行接龙：下一位分身已起跑但正文尚未上墙时的"正在输入"指示；
  // personaId 为 null 表示接龙链结束（含中止/预算截断）
  envelope('chain.typing', z.object({ personaId: z.string().nullable() }).strict()),
  // 发言边界合并后的席位进出贴条（同批抖动的 join/leave 已抵消）；两数组至少一个非空
  envelope(
    'room.event.batch',
    z
      .object({
        at: z.number().int(),
        joins: z.array(lifecycleMemberSchema),
        leaves: z.array(lifecycleMemberSchema),
      })
      .strict()
      .refine((p) => p.joins.length > 0 || p.leaves.length > 0, {
        message: 'empty lifecycle batch',
      }),
  ),
  envelope('event.batch', z.object({ messages: z.array(messageDtoSchema) }).strict()),
  // 会议待办全量事项（含已处理，客户端整体替换）
  envelope('board.updated', z.object({ items: z.array(boardItemDtoSchema) }).strict()),
  envelope('summary.updated', z.object({ version: z.number().int() }).strict()),
  envelope('summary.failed', z.object({ errorKey: z.string() }).strict()),
  // 秘书开始压缩上下文：前端显示"秘书正在整理纪要…"
  envelope('summary.compressing', z.object({ by: z.string() }).strict()),
  // 秘书无法压缩（无可用分身/模型停用）：前端提示用户配置
  envelope('summary.skipped', z.object({ reason: z.string() }).strict()),
  // 会议职能动作提议经代码校验/执行后的结果广播（审计与未来贴条 UI 用）
  envelope(
    'meeting.action',
    z
      .object({
        messageId: z.string(),
        personaId: z.string(),
        actions: z.array(
          z
            .object({
              type: z.string(),
              applied: z.boolean(),
              detail: z.string().optional(),
            })
            .strict(),
        ),
      })
      .strict(),
  ),
  envelope('decision.updated', z.object({ decisionId: z.string(), status: z.string() }).strict()),
  // 主持人 ask_user 后讨论暂停，等待真人在弹窗里选择
  envelope(
    'discussion.paused',
    z
      .object({
        question: z.string(),
        options: z.array(z.string()),
        multi: z.boolean(),
        askedBy: z.string(),
      })
      .strict(),
  ),
  // 讨论恢复（真人已提交决策或插话重开）
  envelope('discussion.resumed', z.object({}).strict()),
  // 决议草案刚起草完成：前端主动弹出确认，不用等用户切到决议 tab
  envelope('decision.drafted', z.object({ decisionId: z.string() }).strict()),
  // 房间工作区文档或文件增删改：客户端按 scope 重取对应列表
  envelope(
    'workspace.updated',
    z.object({ roomId: z.string(), scope: workspaceScopeSchema.optional() }).strict(),
  ),
  // 宿主完成一轮工作区检索：证据卡上墙（不进入消息历史）
  envelope('evidence.created', z.object({ evidence: evidenceDtoSchema }).strict()),
  // 分身自判想写文档：只提议，等真人确认后才落盘
  envelope('write.proposed', z.object({ proposal: writeProposalDtoSchema }).strict()),
  // 分身提议全局配置变更：只登记，等管理员确认后才写入
  envelope('config.proposed', z.object({ proposal: configProposalDtoSchema }).strict()),
  envelope(
    'write.resolved',
    z
      .object({
        proposalId: z.string(),
        status: z.enum(['confirmed', 'cancelled']),
        docId: z.string().nullable().optional(),
      })
      .strict(),
  ),
  // 管理员确认/驳回配置提案：客户端据此收起审批卡
  envelope(
    'config.resolved',
    z
      .object({
        proposalId: z.string(),
        status: z.enum(['confirmed', 'cancelled', 'failed']),
        errorKey: z.string().optional(),
      })
      .strict(),
  ),
  envelope(
    'signal.updated',
    z
      .object({ personaId: z.string(), flowers: z.number().int(), tomatoes: z.number().int() })
      .strict(),
  ),
  // 单条消息花/茄变化：同时带回该分身跨房间累计，驱动气泡按钮与名片角标
  envelope(
    'reaction.updated',
    z
      .object({
        messageId: z.string(),
        personaId: z.string(),
        flower: z.number().int().nonnegative(),
        tomato: z.number().int().nonnegative(),
        totalFlowers: z.number().int().nonnegative(),
        totalTomatoes: z.number().int().nonnegative(),
      })
      .strict(),
  ),
  envelope(
    'budget',
    z
      .object({
        usedTokens: z.number().int(),
        limitTokens: z.number().int().nullable(),
        hit: z.boolean(),
        /** 触顶时的触发维度；未触顶广播可缺省 */
        reason: z.enum(['tokens', 'cost']).optional(),
        usedCost: z.number().nonnegative().optional(),
        limitCost: z.number().positive().nullable().optional(),
      })
      .strict(),
  ),
  envelope('error', z.object({ error: errorPayloadSchema }).strict()),
  // 模型生成了定时任务草案：前端弹确认框，确认前不落库
  envelope('task.proposed', z.object({ proposal: taskProposalDtoSchema }).strict()),
  // 任务提案被确认/取消/写库失败：客户端收起弹窗
  envelope(
    'task.resolved',
    z
      .object({
        proposalId: z.string(),
        status: z.enum(['confirmed', 'cancelled', 'failed']),
        errorKey: z.string().optional(),
      })
      .strict(),
  ),
  // 房间定时任务新增/变更（面板整体按 id 替换）
  envelope('task:changed', z.object({ task: taskDtoSchema }).strict()),
  // 任务运行记录状态推进（面板与任务卡据此刷新）
  envelope('task-run:changed', z.object({ run: taskRunDtoSchema }).strict()),
])
export type BroadcastEvent = z.infer<typeof broadcastEventSchema>

/** 增量补发：事件窗命中 lastEventId 时返回，载荷为历史可回放事件 */
const replayPayloadSchema = z
  .object({ events: z.array(broadcastEventSchema) })
  .strict()

export const serverEventSchema = z.discriminatedUnion('event', [
  envelope('snapshot', snapshotPayloadSchema),
  envelope('replay', replayPayloadSchema),
  ...broadcastEventSchema.options,
])
export type ServerEvent = z.infer<typeof serverEventSchema>

/** 事件名联合，供频道层按事件类型索引 */
export type ServerEventName = ServerEvent['event']
