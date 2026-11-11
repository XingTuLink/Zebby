import { randomUUID } from 'node:crypto'
import type { ToolCallSpec } from '@zebby/core'
import { CHAIN_SILENCE_VARIANTS } from '@zebby/prompts'
import type { PlanStatus, ToolCallRecord } from '@zebby/shared'
import {
  PLAN_MAX_DURATION_MINUTES_DEFAULT,
  PLAN_TOOL_ROUNDS_DEFAULT,
  supportsModality,
} from '@zebby/shared'
import type {
  Repositories,
  MessagePatch,
  MessageRow,
  ModelConfigRow,
  PersonaRow,
  PlanStepRow,
  RoomRow,
} from '@zebby/db'
import {
  createProvider,
  estimateInputTokens,
  estimateTokens,
  GatewayError,
  type FetchLike,
  type SecretCipher,
} from '@zebby/model-gateway'
import { parseInputModalities, parseRoomSettingsJson, toEvidenceDto, toMessageDto } from '../serializers.js'
import type { RoomHub } from '../ws/room-channel.js'
import {
  buildPersonaContext,
  payloadText,
  type NativeToolExchange,
  type PlanStepSummary,
  type TaskContextOptions,
  type TaskPlanOptions,
  type TaskPlanStepOptions,
} from './context.js'
import { PlanService, parseStepDependsOn, type PlanBundle } from '../domain/plan.js'
import { resolveContextWindowChars } from '../domain/doc-retrieval.js'
import {
  MeetingActionService,
  SEAT_ROLE_KEYWORDS,
  type AutoWriteWiring,
} from './meeting-actions.js'
import type { SummaryService } from './summarize.js'
import {
  MeetingStageService,
  evaluateStagePoint,
  STAGE_ROUND_TIMEOUT_MS,
} from './meeting-stage.js'
import { nextRoundNumber } from './close-criteria.js'
import {
  budgetAlreadyExceeded,
  projectedBudgetHit,
  readBudget,
  type BudgetLimitKind,
} from './budget-guard.js'
import type { EmbeddingService } from '../domain/embedding.js'
import { MAX_TOOL_ROUNDS, ROUND_INJECT_MAX, RESULT_INJECT_MAX, capResultTexts, failureText, type ToolExecutor } from '../mcp/tool-runner.js'
import {
  TOOL_REQUESTS_PER_ROUND,
  extractToolRequests,
  type ToolRequest,
} from '../mcp/tool-block.js'
import {
  NATIVE_UNKNOWN_SERVER,
  buildNativeTools,
  resolveNativeToolCalls,
} from '../mcp/native-tools.js'
import {
  cutControlMarkers,
  cutToolFence,
  describeUnexecutedToolBlocks,
  extractHumanQuestion,
  hasSpokenSubstance,
  isChainSilence,
  sanitizePersonaOutput,
  stripRepeatedSpeakerPrefix,
  trimPartialControlMarker,
} from './output.js'
import {
  buildPayloadJson,
  parseTrailingRefBlock,
  payloadExcerpt,
  payloadPlainText,
  toolPayloadJson,
  type PayloadTaskMeta,
} from './payload.js'
import { builtinError, type BuiltinToolResult } from '../tools/common.js'

/** 半截正文落盘节流间隔：断线重连最多看到 250ms 前的内容 */
const PERSIST_INTERVAL_MS = 250

/** 群聊计划：步骤产出注入后续步骤的上限 */
const CHAT_PLAN_STEP_OUTPUT_MAX = 2_400
/** 群聊计划：一次发言最多重规划次数，防止失败循环烧预算 */
const MAX_CHAT_PLAN_REPLANS = 1

/** 转派链上限：A 转 B、B 转 C 之后不再允许继续转，防止分身之间互相踢皮球 */
const MAX_DELEGATE_DEPTH = 2

/** 群聊请求里值得先规划的信号：明显的多步线索 */
const CHAT_PLAN_CLUES =
  /先.{0,30}再|第一步|第二步|步骤|依次|分别|然后|最后(?:汇总|整理|给出|输出)|梳理|调研|对比|汇总|整理|列出|输出一份|写一份/

/** 太短的寒暄或单句问答不规划：至少 40 字，或足够长 / 带多步线索 */
function shouldPlanChat(text: string): boolean {
  const normalized = text.trim()
  if (normalized.length < 40) return false
  if (normalized.length >= 120) return true
  return CHAT_PLAN_CLUES.test(normalized)
}

/** 汇总轮：单条原帖注入上限与整块总上限 */
const SUMMARY_POST_MAX = 4_000
const SUMMARY_BLOCK_MAX = 20_000

/** 步骤摘要：压成一行，够后续步骤定位产出即可 */
function compactForSummary(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 160)
}

/** 单轮工具结果注入预算：窗口的 25%，夹在单条上限与单轮总上限之间 */
function toolRoundInjectBudget(config: ModelConfigRow): number {
  const windowChars = resolveContextWindowChars(config)
  return Math.min(ROUND_INJECT_MAX, Math.max(RESULT_INJECT_MAX, Math.floor(windowChars * 0.25)))
}

/** AI 单条消息最多挂的引用条数 */
const MAX_AI_REFS = 30

/** 预算中止时补落的用量账（半截发言也已被计费） */
type AbortBilling = Pick<
  MessagePatch,
  'tokensIn' | 'tokensOut' | 'cachedInTokens' | 'cost' | 'costEstimated'
>

export interface InvokeTarget {
  persona: PersonaRow
  config: ModelConfigRow
  /**
   * 触发消息带了这个分身模型读不了的媒体（一对一接龙或被 @ 点名）。
   * 目标不会被静默跳过，而是收到「说明限制 + 主动补人」的硬指令。
   */
  mediaUnavailable?: 'image' | 'video'
}

/** 触发消息需要的媒体输入能力：群聊里读取不到的分身静默跳过 */
export interface MediaNeeds {
  image?: boolean
  video?: boolean
}

/** 会议讨论默认轮次上限：房间未配置时兜底，避免无终止的自主讨论 */
export const DISCUSSION_DEFAULT_ROUNDS = 8

/** 每场讨论最多向真人弹几次决策卡：超过后主持人默认按假设推进，避免退化成问答循环 */
export const MAX_ASK_USER_PER_MEETING = 2

/** 计划级共享预算：工具轮与总时长跨步骤共用一份，避免每步重新拿满额度 */
interface PlanBudgetState {
  /** 整个计划可用的工具轮总数 */
  maxToolRounds: number
  /** 已执行完的工具轮数（跨步骤累计） */
  usedToolRounds: number
  /** 软上限宽限轮是否已用掉：整个计划只给一次 */
  graceUsed: boolean
  /** 计划截止时间（epoch ms） */
  deadline: number
  /** 已耗尽的维度；置位后不再启动剩余步骤 */
  exhausted: 'rounds' | 'duration' | null
}

/** 一次受理在多轮工具调用间共享的状态 */
interface InvokeRunState {
  invokeId: string
  /** 同一 invoke 的全部轮次消息（首轮 + 续答轮） */
  messageIds: string[]
  /** 本次受理内消息片段序号分配器；前端按 invokeId 聚合并按 seq 排序 */
  nextSeq: number
  /** 消息 id → 片段序号：失败/中止补写载荷时保留任务锚点 */
  seqByMessageId: Map<string, number>
  /** 已执行的工具轮数 */
  toolRound: number
  /** 本次受理生效的工具轮数软上限（房间设置覆盖缺省值） */
  maxToolRounds: number
  /** 每轮最多调用数（房间设置覆盖缺省值） */
  maxToolCalls: number
  /**
   * 软上限的宽限轮是否已用掉。
   * 常规轮数用完后模型还有一次「继续/收口」判断；选择继续时只再放行 1 轮，
   * 用掉后此后一律收口，保证总轮数有界（上限 +1）。
   */
  graceUsed: boolean
  /** 主持人本轮点名的目标：由讨论循环编排，不在动作执行时直接发起；task 为分工说明 */
  pendingCallOns: Array<{ persona: PersonaRow; config: ModelConfigRow; task?: string }>
  /** 主持人本轮向真人提出的决策题：讨论循环据此暂停等真人选择 */
  pendingAskUser: { question: string; options: string[]; multi: boolean } | null
  /** 本场讨论主持人记录过的假设：阶段产物据此统一请真人确认 */
  assumptions: Array<{ text: string; basis?: string }>
  /** 主持人本轮是否建议收尾：只是状态机的一个输入，本字段不产生裁决 */
  proposedClose: boolean
  /** 未知原生工具是否已纠正过一次：同一受理只允许纠正一次 */
  unknownToolRetried: boolean
  /** 本次受理是否执行过至少一个合法职能动作：用于区分空转 */
  hadLegalAction: boolean
  /** 本次受理最终上墙的正文：讨论循环据此识别主持人写在正文里的决策问句 */
  finalText: string
  /** 本轮是否出现过 zebby-fac 动作块（任何动作都算，用于区分纯正文结束） */
  hadFacBlock: boolean
  /** 本次受理中最近一条真正上墙的消息；静默轮的工具记录挂到它上面，避免单独成泡 */
  lastVisibleMessageId: string | null
  /** 上一轮原生工具交换：下一轮按协议回填，消费一次即清空 */
  nativeExchange: NativeToolExchange | null
  /** 触发本次受理的真人消息 id：任务草案按轮去重 */
  turnId?: string
  /** 当前转派层数：由 room.delegate 带入，用于掐断互相转派的循环 */
  delegationDepth: number
  /** 群聊计划的共享预算；普通发言为 null */
  planBudget: PlanBudgetState | null
}

/** 触发来源：人工批次计轮；主持人点名产生的批次不计轮 */
export type InvokeSource = 'human' | 'facilitator_call_on'

/** 单轮发言的附加选项：静默/隐藏/任务上下文与群聊计划都从这里进 */
interface RunInvokeOptions {
  mentioned?: boolean
  toolResultsBlock?: string | null
  /** 原生回填被端点拒收时，改用这段资料块重试 */
  nativeResultsFallback?: string | null
  toolsExhausted?: boolean
  /** 常规工具轮数刚用完：本轮让模型明确判断继续还是收口 */
  toolBudgetDecision?: boolean
  /** 管理员发言触发：本轮可提议修改全局配置 */
  configAccess?: boolean
  /** 定时任务触发：注入任务上下文，替代闲聊历史 */
  taskContext?: TaskContextOptions
  /** 并行分工：本轮只做这一份子任务（会议批量点名） */
  callOnTask?: string | null
  /** 汇总轮：带作者标注的本批原帖全文 */
  summaryBlock?: string | null
  /** 自由模式并行批次：同批同时在答的分身数量（含自己） */
  parallelPeers?: number
  /** 汇总帖：指向被汇总的原帖 id，落库时写入载荷供前端折叠 */
  summaryOf?: string[]
  /** 静默调用（审阅）：不广播任何消息事件，也不执行职能动作 */
  silent?: boolean
  /** 计划中间步骤：不广播消息与动作，但保留工具能力 */
  quiet?: boolean
  /** 计划内剩余的工具轮总数：按跨步骤共享额度提示模型 */
  toolRoundsRemaining?: number
  /** 群聊复杂请求：允许在人工首轮先规划再分步执行 */
  plan?: boolean
  /** 规划调用：本轮只产出计划 JSON */
  chatPlan?: TaskPlanOptions | null
  /** 计划中的一步：只完成本步，最后一步直接给出答复 */
  chatPlanStep?: TaskPlanStepOptions | null
}

/** 单人生成收口结果（接龙链据此决定是否继续） */
type RunOutcome = 'spoken' | 'silenced' | 'aborted' | 'failed'

/** 定时任务单次触发的结果：在生成收口之外补上受理前的拒绝原因 */
export type TaskInvokeOutcome = RunOutcome | 'budget-exceeded' | 'room-closed'

/** 定时任务单次触发的产出：最终消息 id、正文与收口结果 */
export interface TaskInvokeResult {
  messageId: string | null
  outcome: TaskInvokeOutcome
  text: string
}

/** 定时任务调用的附加选项 */
export interface TaskInvokeOptions {
  /** 审阅等内部调用：不生成时间线消息、不执行职能动作与工具，只取文本 */
  silent?: boolean
  /**
   * 计划中的中间步骤：保留工具能力与真实产出，但不作为正文上墙。
   * 与 silent 的区别是工具仍然可用，只隐藏消息广播与职能动作。
   */
  quiet?: boolean
}

interface RunningUsage {
  tokensIn: number
  tokensOut: number
  /** 厂商回传的 prompt 缓存命中输入 token；未上报时为 0 */
  cachedIn: number
  estimated: boolean
}

/** 模型流内主动报错帧（HTTP 200 后错误帧） */
class StreamFrameError extends Error {
  constructor(readonly errorKey: string) {
    super(errorKey)
    this.name = 'StreamFrameError'
  }
}

/** 原生 tools 兼容性缓存的键：换地址或换模型名后重新尝试声明 */
function nativeToolsKey(config: ModelConfigRow): string {
  return `${config.id}|${config.baseUrl}|${config.modelName}`
}

/**
 * 端点是否在连接期直接拒绝了 tools 声明。
 * 只认 400/422 加上游片段里提到 tools/function/schema：
 * 404 多半是地址写错，去掉声明重发也只会再失败一次，不做降级。
 */
function isToolsUnsupportedError(err: unknown): boolean {
  if (!(err instanceof GatewayError)) return false
  if (err.status !== 400 && err.status !== 422) return false
  return /tools?|functions?|schema|工具/i.test(`${err.message} ${err.upstreamDetail ?? ''}`)
}

/**
 * 发言主链路：受理（同步建消息+登记中止句柄）与执行（后台流式）分离。
 * 一起回答时每个分身独立查询上下文、独立 provider 连接、独立记账，
 * 互不共享请求数组，保证上下文物理隔离。
 */
export class InvokeService {
  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly hub: RoomHub,
    /** 测试注入：替换模型端 fetch；生产环境留空走全局 fetch */
    private readonly fetchImpl?: FetchLike,
    /** 会议模式发言收口后的自动压缩器；自由模式/缺省不压缩 */
    private readonly summarizer?: SummaryService,
    /** 外部工具执行入口；未接入 MCP 时为空，工具块只剥离不执行 */
    toolExecutor?: ToolExecutor,
    /** 向量检索：为本次发言预计算查询向量；未配置时为空，检索退回关键词 */
    private readonly embedding?: EmbeddingService,
    /** 会议讨论模式下写作直接落盘（免房主确认）；未配置时退回提案 */
    autoWrite?: AutoWriteWiring,
  ) {
    this.toolRunner = toolExecutor ?? null
    // 技能包物化需要房间文档根目录；与自动落盘共用同一份配置
    this.filesDir = autoWrite?.filesDir
    // T-04：职能动作提议经白名单校验后才由代码执行；点名目标交回讨论循环串行编排
    this.meetingActions = new MeetingActionService(repos, hub, autoWrite)
    // 会议状态机：到达阶段点时由代码强制起草人产出结构化结果
    this.stageService = new MeetingStageService(
      repos,
      cipher,
      hub,
      fetchImpl,
      autoWrite?.filesDir,
      autoWrite?.onCommitted,
      embedding,
    )
    this.plans = new PlanService(repos)
  }

  private readonly meetingActions: MeetingActionService
  /** 会议阶段收口：状态机触发后强制产出结构化结果 */
  private readonly stageService: MeetingStageService
  /** 群聊计划层：复杂请求先拆步，再按步执行 */
  private readonly plans: PlanService
  /** 房间文档落盘根目录；未接入自动落盘时为空，技能包不做物化 */
  private readonly filesDir: string | undefined
  /** 工具执行器：只在 MCP 接入后存在 */
  private readonly toolRunner: ToolExecutor | null

  /** 进行中的自动接龙房间（每房至多一条链，AI 消息不再触发链，天然一轮即停） */
  private readonly activeChainRooms = new Set<string>()
  /** 真人插话打断讨论后待重开的房间：等上一轮循环退场再起新讨论，并沿用本次发言的配置权限 */
  private readonly discussionRestart = new Map<string, { configAccess?: boolean; turnId?: string }>()
  /** 正在生成并行批次总结帖的房间：同批只允许一个汇总在跑，失败不重试 */
  private readonly summaryRooms = new Set<string>()
  /** 不认原生 tools 的模型（配置+地址+模型名）：命中后只发正文，靠文本围栏协议兜底 */
  private readonly nativeToolsUnsupported = new Set<string>()
  /** 主持人 ask_user 后等待真人决策的 resolver：WS decision.submit 触发 resolve；null 表示被打断 */
  private readonly userDecisionResolvers = new Map<
    string,
    (selected: string[] | null) => void
  >()
  /** 房间在途发言计数：工具轮之间没有 streaming 消息，靠它让前端保持"中止"与"仍在处理" */
  private readonly busyCounts = new Map<string, number>()

  private enterBusy(roomId: string): void {
    const next = (this.busyCounts.get(roomId) ?? 0) + 1
    this.busyCounts.set(roomId, next)
    if (next === 1) this.hub.sinkFor(roomId).emit('invoke.busy', { active: true })
  }

  private leaveBusy(roomId: string): void {
    const next = Math.max(0, (this.busyCounts.get(roomId) ?? 0) - 1)
    if (next === 0) this.busyCounts.delete(roomId)
    else this.busyCounts.set(roomId, next)
    if (next === 0) this.hub.sinkFor(roomId).emit('invoke.busy', { active: false })
  }

  /**
   * 受理前预算预检（第一道闸）。返回触顶维度；触顶时广播 budget 事件并落审计，
   * REST 路由据此回 409，内部点名链路据此空跑。
   */
  precheck(room: RoomRow): BudgetLimitKind | null {
    const budget = readBudget(this.repos, room)
    const hit = budgetAlreadyExceeded(budget)
    if (hit) this.reportBudgetHit(room.id, budget, hit, 'pre_invoke')
    return hit
  }

  /**
   * 同步受理：为每个目标建 streaming 消息并登记 AbortController，
   * 随后后台执行；返回 202 受理列表。房间已关闭返回 null。
   */
  start(
    room: RoomRow,
    targets: InvokeTarget[],
    source: InvokeSource = 'human',
    options: {
      mentioned?: boolean
      configAccess?: boolean
      /** 触发本次受理的真人消息 id：任务草案按轮去重，避免多个分身重复弹窗 */
      turnId?: string
      /** 自由模式并行批次：注入分工提示，并在批次归集后收口 */
      parallel?: boolean
      /** 转派任务：把这份说明作为本轮的独立任务注入 */
      callOnTask?: string
      /** 转派层数：room.delegate 发起时递增，非转派场景为 0 */
      delegationDepth?: number
    } = {},
  ): Array<{ personaId: string; invokeId: string }> {
    const session = this.hub.manager.getOrCreate(room.id)
    if (!session || !session.isOpen()) return []

    // 预算硬顶：已触顶则整批拒绝（主持人会中点名同样适用）
    if (this.precheck(room) !== null) return []

    const triggerTs = Date.now()
    const accepted: Array<{ personaId: string; invokeId: string }> = []
    // 人工触发的会议批次计为一轮；主持人会中点名不额外计轮
    const round =
      source === 'human' && room.mode === 'meeting'
        ? this.beginRound(room, triggerTs, targets)
        : null
    const batchMessageIds: string[] = []
    const batchSettled: Array<Promise<unknown>> = []

    for (const target of targets) {
      const invokeId = randomUUID()
      const controller = new AbortController()
      const message = this.repos.messages.create({
        roomId: room.id,
        senderKind: 'persona',
        senderId: target.persona.id,
        personaId: target.persona.id,
        modelConfigId: target.config.id,
        type: 'text',
        status: 'streaming',
        payloadJson: JSON.stringify({ type: 'text', text: '', invokeId, seq: 0 }),
      })
      const messageIds = [message.id]
      const ok = session.registerInvoke({
        invokeId,
        personaId: target.persona.id,
        controller,
        messageIds,
      })
      if (!ok) {
        // 竞态：登记瞬间房间被关闭。消息按 aborted 收口，不启动生成。
        this.repos.messages.finish(message.id, { status: 'aborted' })
        continue
      }
      accepted.push({ personaId: target.persona.id, invokeId })
      batchMessageIds.push(message.id)
      this.enterBusy(room.id)
      const settled = this.runOne(
        room,
        target,
        message.id,
        controller,
        triggerTs,
        false,
        {
          mentioned: options.mentioned,
          configAccess: options.configAccess,
          parallelPeers: options.parallel ? targets.length : undefined,
          callOnTask: options.callOnTask ?? null,
          // 自由模式的单人人工提问才规划：并行批次各答各的，不再重复拆步
          plan: room.mode === 'free' && source === 'human' && !options.parallel,
        },
        this.newRunState(
          room,
          invokeId,
          messageIds,
          options.turnId,
          options.delegationDepth ?? 0,
        ),
      )
        .finally(() => {
          session.unregisterInvoke(invokeId)
          this.leaveBusy(room.id)
        })
        // 发言收口后按 token 阈值尝试自动压缩（内部判定模式/阈值/在途锁）
        .then(() => this.summarizer?.maybeAutoCompress(room))
        // 兜底：单轮意外拒绝也不许变成未处理拒绝，否则整个 sidecar 会被带走
        .catch((err) => console.error('[zebby-server] 单轮发言异常:', err))
      batchSettled.push(settled)
    }

    // 闲聊并行收口：全部原帖落库后由指定分身发一条总结帖；未配置即零增量
    if (options.parallel && room.mode === 'free' && batchMessageIds.length >= 2) {
      const summaryPersonaId = parseRoomSettingsJson(room.settingsJson).summaryPersonaId ?? null
      if (summaryPersonaId) {
        const ids = [...batchMessageIds]
        void Promise.all(batchSettled)
          .then(() => this.runParallelSummary(room, summaryPersonaId, ids))
          .catch((err) => console.error('[zebby-server] parallel summary failed:', err))
      }
    }
    return accepted
  }

  /**
   * 并行批次总结：只读已落库原帖，由指定分身在最后发一条结论/分歧帖。
   * 同房同批只跑一次；失败只留审计，不发失败消息，也不重试。
   */
  private async runParallelSummary(
    room: RoomRow,
    summaryPersonaId: string,
    sourceIds: string[],
  ): Promise<void> {
    if (this.summaryRooms.has(room.id)) return
    const target = this.eligibleTargets(room).find((t) => t.persona.id === summaryPersonaId)
    if (!target) return
    const fresh = this.repos.rooms.get(room.id)
    if (!fresh || fresh.status !== 'open') return
    if (this.precheck(fresh) !== null) return
    const session = this.hub.manager.get(fresh.id)
    if (!session || !session.isOpen()) return

    const posts = sourceIds
      .map((id) => this.repos.messages.get(id))
      .filter(
        (m): m is MessageRow =>
          m !== null && m.status === 'done' && m.senderKind === 'persona',
      )
    if (posts.length < 2) return
    // 只汇总实际取到的完成帖，避免引用不存在/未完成的 id
    const summaryIds = posts.map((m) => m.id)
    const summaryBlock = (() => {
      const parts: string[] = []
      let used = 0
      for (const m of posts) {
        const name = (m.personaId ? this.repos.personas.get(m.personaId)?.name : null) ?? '分身'
        const raw = payloadPlainText(m.payloadJson)
        const text =
          raw.length > SUMMARY_POST_MAX
            ? `${raw.slice(0, SUMMARY_POST_MAX)}……（原帖过长，已截断）`
            : raw
        const piece = `【${name}】${text}`
        if (used + piece.length > SUMMARY_BLOCK_MAX && parts.length > 0) {
          parts.push(`（另有 ${posts.length - parts.length} 条原帖未纳入汇总）`)
          break
        }
        parts.push(piece)
        used += piece.length
      }
      return parts.join('\n\n')
    })()

    this.summaryRooms.add(fresh.id)
    const invokeId = randomUUID()
    const controller = new AbortController()
    const message = this.repos.messages.create({
      roomId: fresh.id,
      senderKind: 'persona',
      senderId: target.persona.id,
      personaId: target.persona.id,
      modelConfigId: target.config.id,
      type: 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({
        type: 'text',
        text: '',
        summaryOf: summaryIds,
        invokeId,
        seq: 0,
      }),
    })
    const runState = this.newRunState(fresh, invokeId, [message.id])
    // 汇总轮只读：禁用工具轮，避免边汇总边跑命令或改文件
    runState.maxToolRounds = 0
    runState.maxToolCalls = 0
    this.enterBusy(fresh.id)
    try {
      const ok = session.registerInvoke({
        invokeId,
        personaId: target.persona.id,
        controller,
        messageIds: [message.id],
      })
      if (!ok) {
        this.repos.messages.finish(message.id, { status: 'aborted' })
        return
      }
      const outcome = await this.runOne(
        fresh,
        target,
        message.id,
        controller,
        Date.now(),
        false,
        { summaryBlock, parallelPeers: posts.length + 1, summaryOf: summaryIds },
        runState,
      )
      if (outcome === 'failed') {
        // 失败不留气泡：原帖保持，汇总帖转记账行并从前端摘掉
        this.repos.messages.finish(message.id, { type: 'status', status: 'done' })
        this.hub.sinkFor(fresh.id).emit('message.removed', { messageId: message.id })
        this.repos.eventLogs.append({
          roomId: fresh.id,
          kind: 'parallel_summary_failed',
          payload: { personaId: summaryPersonaId, sourceIds },
        })
      }
    } finally {
      session.unregisterInvoke(invokeId)
      this.leaveBusy(fresh.id)
      this.summaryRooms.delete(fresh.id)
    }
  }

  /**
   * 定时任务单次执行：受理、等待生成收口并返回最终消息与正文。
   * 不进入接龙、不计会议轮次；预算触顶或房间关闭时直接返回拒绝原因。
   */
  async runTask(
    room: RoomRow,
    target: InvokeTarget,
    taskContext: TaskContextOptions,
    options: TaskInvokeOptions = {},
  ): Promise<TaskInvokeResult> {
    const session = this.hub.manager.getOrCreate(room.id)
    if (!session || !session.isOpen()) {
      return { messageId: null, outcome: 'room-closed', text: '' }
    }
    if (this.precheck(room) !== null) {
      return { messageId: null, outcome: 'budget-exceeded', text: '' }
    }

    const silent = options.silent === true
    const quiet = silent || options.quiet === true
    const invokeId = randomUUID()
    const controller = new AbortController()
    // 静默调用落 status 记账行：即使进程重启也不会出现在时间线与模型上下文里
    const message = this.repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: target.persona.id,
      personaId: target.persona.id,
      modelConfigId: target.config.id,
      type: quiet ? 'status' : 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({ type: 'text', text: '', invokeId, seq: 0 }),
    })
    const runState = this.newRunState(room, invokeId, [message.id])
    if (silent) {
      // 审阅只产出意见文本：禁用工具轮，避免内部调用触发外部副作用
      runState.maxToolRounds = 0
      runState.maxToolCalls = 0
    }
    const ok = session.registerInvoke({
      invokeId,
      personaId: target.persona.id,
      controller,
      messageIds: [message.id],
    })
    if (!ok) {
      this.repos.messages.finish(message.id, { status: 'aborted' })
      return { messageId: null, outcome: 'room-closed', text: '' }
    }

    this.enterBusy(room.id)
    try {
      const outcome = await this.runOne(
        room,
        target,
        message.id,
        controller,
        Date.now(),
        false,
        { taskContext, silent, quiet: options.quiet === true },
        runState,
      )
      const finalId = runState.messageIds[runState.messageIds.length - 1] ?? message.id
      const row = this.repos.messages.get(finalId)
      return {
        messageId: finalId,
        outcome,
        text: row ? payloadText(row.payloadJson) : '',
      }
    } finally {
      session.unregisterInvoke(invokeId)
      this.leaveBusy(room.id)
    }
  }

  /**
   * 点名路径的能力补齐：被点名的分身读不了本条消息的媒体时，
   * 与自动接龙使用同一套模态判定，给目标补上 mediaUnavailable 提示。
   */
  markMediaUnavailable(targets: InvokeTarget[], needs: MediaNeeds): InvokeTarget[] {
    if (!needs.image && !needs.video) return targets
    return targets.map((target) => {
      const modalities = parseInputModalities(
        target.config.inputModalities,
        target.config.kind,
      )
      const config = { kind: target.config.kind, inputModalities: modalities }
      if (needs.image && !supportsModality(config, 'image')) {
        return { ...target, mediaUnavailable: 'image' as const }
      }
      if (needs.video && !supportsModality(config, 'video')) {
        return { ...target, mediaUnavailable: 'video' as const }
      }
      return target
    })
  }

  /**
   * 收集房间内可被自动接龙点名的目标：在席、未归档分身，绑定配置存在且启用。
   * 顺序取 roomMembers 座次（createdAt）；不可用席位静默跳过，不报错。
   * needs 给出触发消息的媒体类型时，读不了该模态的分身静默跳过；
   * 只有一位分身在场的会话不吞消息，改为让它明确说明限制并主动补人。
   */
  eligibleTargets(room: RoomRow, needs: MediaNeeds = {}): InvokeTarget[] {
    const targets: InvokeTarget[] = []
    for (const member of this.repos.roomMembers.listByRoom(room.id)) {
      if (member.memberKind !== 'persona' || !member.personaId) continue
      const persona = this.repos.personas.get(member.personaId)
      if (!persona || persona.archivedAt) continue
      const config = persona.modelConfigId
        ? this.repos.modelConfigs.get(persona.modelConfigId)
        : null
      if (!config || !config.enabled) continue
      targets.push({ persona, config })
    }
    if (!needs.image && !needs.video) return targets

    const able = targets.filter((target) => {
      const modalities = parseInputModalities(
        target.config.inputModalities,
        target.config.kind,
      )
      const config = { kind: target.config.kind, inputModalities: modalities }
      if (needs.image && !supportsModality(config, 'image')) return false
      if (needs.video && !supportsModality(config, 'video')) return false
      return true
    })
    if (able.length > 0) return able
    // 一对一：没有可读该媒体的分身时，唯一在场分身的沉默会被理解成"已读不回"
    if (targets.length === 1) {
      return [{ ...targets[0]!, mediaUnavailable: needs.video ? 'video' : 'image' }]
    }
    return []
  }

  /**
   * 分身转派（room.delegate）：把任务交给本房间的另一个分身。
   * 在席则立即以点名方式请对方接手一轮（不计会议轮次）；
   * 不在席则给出拉人指引——先走 room.addPersona 审批，拿到确认回执后再转派。
   */
  private delegateTask(
    room: RoomRow,
    fromPersonaId: string,
    targetName: string,
    task: string,
    depth: number,
  ): BuiltinToolResult {
    if (depth >= MAX_DELEGATE_DEPTH) {
      return builtinError(
        `转派链已达上限（${MAX_DELEGATE_DEPTH} 层）：请在发言里写清分工，让真人决定由谁继续`,
      )
    }
    const fresh = this.repos.rooms.get(room.id)
    if (!fresh || fresh.status !== 'open') return builtinError('房间已结束，无法转派')
    const raw = targetName.trim()
    const key = raw.toLowerCase()
    const personas = this.repos.personas.list(fresh.workspaceId)
    const persona =
      personas.find((item) => item.id === raw) ??
      personas.find((item) => item.name.trim().toLowerCase() === key) ??
      personas.find((item) => item.name.toLowerCase().includes(key))
    if (!persona) {
      const names = personas.map((item) => item.name)
      return builtinError(
        `没有找到名为「${raw}」的分身。现有分身：${names.slice(0, 30).join('、')}${
          names.length > 30 ? ' 等' : ''
        }（可先用 config.get 的 personas 区段核对）`,
      )
    }
    if (persona.id === fromPersonaId) return builtinError('不能把任务转派给自己')
    if (fresh.mode === 'meeting') {
      const facilitator = this.resolveSeatTarget(fresh, 'facilitator')
      if (facilitator && facilitator.persona.id !== fromPersonaId) {
        return builtinError(
          '会议模式下只有主持人可以点名/转派：请在发言里把需求说清楚，建议主持人安排',
        )
      }
    }

    const target = this.eligibleTargets(fresh).find((item) => item.persona.id === persona.id)
    if (!target) {
      const seated = this.repos.roomMembers.findActiveByPersona(fresh.id, persona.id)
      if (seated) {
        return builtinError(
          `「${persona.name}」在房间里，但模型配置不可用（已停用或缺失），无法接手`,
        )
      }
      return {
        text:
          `「${persona.name}」不在本房间。先调用 config.requestApproval（action=room.addPersona，` +
          `args={"personaId":"${persona.id}"}）请真人确认入席；` +
          '确认后你会收到回执并自动续说一轮，届时再用 room.delegate 把任务交给它。',
        isError: false,
      }
    }

    const accepted = this.start(fresh, [target], 'facilitator_call_on', {
      callOnTask: task,
      delegationDepth: depth + 1,
    })
    if (accepted.length === 0) {
      return builtinError('房间已关闭、正在处理或预算触顶，暂时无法请对方接手；请稍后再转派')
    }
    return {
      text:
        `已把任务转派给「${persona.name}」，对方会带着这份说明单独发言一轮。` +
        '不要替它作答，也不要重复它的工作；后续基于对方的发言继续即可。',
      isError: false,
    }
  }

  /**
   * 自由模式自动接龙：真人发言后在席分身按座次串行各接一次。
   * 每位分身在上一位消息 done 落库后才启动并重新取 triggerTs，保证能看到前话；
   * 分身判定静默时不发消息；预算触顶或房间中止则终止后续。
   * 返回入链人数；房间关闭/已有链在跑/预算触顶/无在席分身时返回 0。
   */
  startChain(
    room: RoomRow,
    targets: InvokeTarget[],
    options: { configAccess?: boolean; turnId?: string } = {},
  ): number {
    if (room.mode !== 'free') return 0
    const session = this.hub.manager.getOrCreate(room.id)
    if (!session || !session.isOpen()) return 0
    if (this.activeChainRooms.has(room.id)) return 0
    if (this.precheck(room) !== null) return 0
    if (targets.length === 0) return 0

    this.activeChainRooms.add(room.id)
    this.enterBusy(room.id)
    let stopped = false
    const unregisterChainAbort = session.registerChainAbort(() => {
      stopped = true
    })
    void this.runChain(room, targets, () => stopped, options)
      .catch((err) => console.error('[zebby-server] 接龙链异常退出:', err))
      .finally(() => {
        unregisterChainAbort()
        this.activeChainRooms.delete(room.id)
        this.leaveBusy(room.id)
        // 链收尾（含正常跑完/中止/预算截断）：撤掉"下一位正在输入"指示
        this.hub.sinkFor(room.id).emit('chain.typing', { personaId: null })
      })
    return targets.length
  }

  private async runChain(
    room: RoomRow,
    targets: InvokeTarget[],
    isStopped: () => boolean,
    options: { configAccess?: boolean; turnId?: string } = {},
  ): Promise<void> {
    for (const target of targets) {
      if (isStopped()) return
      const session = this.hub.manager.get(room.id)
      if (!session || !session.isOpen()) return
      // 每人开跑前再查硬顶：上一位落账后可能已冲顶，后续不再启动
      if (this.precheck(room) !== null) return

      const invokeId = randomUUID()
      const controller = new AbortController()
      const message = this.repos.messages.create({
        roomId: room.id,
        senderKind: 'persona',
        senderId: target.persona.id,
        personaId: target.persona.id,
        modelConfigId: target.config.id,
        type: 'text',
        status: 'streaming',
        payloadJson: JSON.stringify({ type: 'text', text: '', invokeId, seq: 0 }),
      })
      const messageIds = [message.id]
      const ok = session.registerInvoke({
        invokeId,
        personaId: target.persona.id,
        controller,
        messageIds,
      })
      if (!ok) return

      // 占位行先不上墙（静默分身不闪一下），但要让时间线显示"这位正在输入"
      this.hub.sinkFor(room.id).emit('chain.typing', { personaId: target.persona.id })

      // 必须在上一位落库之后取触发时间，后发言者的上下文窗口才能看到前面的接龙
      const triggerTs = Date.now()
      const outcome = await this.runOne(
        room,
        target,
        message.id,
        controller,
        triggerTs,
        true,
        { configAccess: options.configAccess },
        this.newRunState(room, invokeId, messageIds, options.turnId),
      ).finally(() => session.unregisterInvoke(invokeId))

      if (outcome === 'aborted' || isStopped()) return
      // 'failed' 不阻断后续分身；预算触顶由下一轮循环开头的 precheck 拦下
    }
  }

  /**
   * 会议模式（自由讨论）：主持人每回合先开口，再按点名串行请人发言；
   * 发言完回到主持人，循环到轮次上限、预算触顶、真人打断或主持人收尾。
   * 返回 'running' 已启动；'degraded' 无可用主持人，降级为轮流发言；'skipped' 未受理。
   */
  startDiscussion(
    room: RoomRow,
    options: { configAccess?: boolean; turnId?: string } = {},
  ): 'running' | 'degraded' | 'skipped' {
    const session = this.hub.manager.getOrCreate(room.id)
    if (!session || !session.isOpen()) return 'skipped'
    if (this.activeChainRooms.has(room.id)) {
      // 真人插话：立刻中止当前回合与循环，等它退场后再按最新发言重开
      session.abortAll()
      this.cancelUserDecision(room.id)
      this.discussionRestart.set(room.id, options)
      return 'skipped'
    }
    if (this.precheck(room) !== null) return 'skipped'

    const facilitator = this.resolveSeatTarget(room, 'facilitator')
    if (!facilitator) {
      // 主持人席位空缺/归档/模型停用：降级为按座次轮流各说一次，绝不 silence 掉真人发言
      const targets = this.eligibleTargets(room)
      if (targets.length === 0) return 'skipped'
      this.repos.eventLogs.append({
        roomId: room.id,
        kind: 'discussion_degraded',
        payload: {
          reason: 'facilitator_unavailable',
          personaIds: targets.map((t) => t.persona.id),
        },
      })
      this.activeChainRooms.add(room.id)
      this.enterBusy(room.id)
      let stopped = false
      const unregisterChainAbort = session.registerChainAbort(() => {
        stopped = true
      })
      void this.runDegradedRound(room, targets, () => stopped, options)
        .catch((err) => console.error('[zebby-server] 降级轮流发言异常:', err))
        .finally(() => {
          unregisterChainAbort()
          this.activeChainRooms.delete(room.id)
          this.leaveBusy(room.id)
          this.hub.sinkFor(room.id).emit('chain.typing', { personaId: null })
          this.resumeDiscussionIfNeeded(room)
        })
      return 'degraded'
    }

    this.activeChainRooms.add(room.id)
    this.enterBusy(room.id)
    let stopped = false
    const unregisterChainAbort = session.registerChainAbort(() => {
      stopped = true
    })
    void this.runDiscussion(room, () => stopped, options)
      .catch((err) => console.error('[zebby-server] discussion loop failed:', err))
      .finally(() => {
        unregisterChainAbort()
        this.activeChainRooms.delete(room.id)
        this.leaveBusy(room.id)
        this.hub.sinkFor(room.id).emit('chain.typing', { personaId: null })
        this.resumeDiscussionIfNeeded(room)
      })
    return 'running'
  }

  /** 被真人插话打断的讨论：上一轮退场后按最新房间状态重开，沿用打断那轮发言的配置权限 */
  private resumeDiscussionIfNeeded(room: RoomRow): void {
    const options = this.discussionRestart.get(room.id)
    if (!options) return
    this.discussionRestart.delete(room.id)
    const fresh = this.repos.rooms.get(room.id)
    if (!fresh || fresh.mode !== 'meeting') return
    this.startDiscussion(fresh, options)
  }

  /** 无主持人降级：在席分身按座次串行各说一次，行为与自由模式接龙一致 */
  private async runDegradedRound(
    room: RoomRow,
    targets: InvokeTarget[],
    isStopped: () => boolean,
    options: { configAccess?: boolean; turnId?: string } = {},
  ): Promise<void> {
    for (const target of targets) {
      if (isStopped()) return
      const session = this.hub.manager.get(room.id)
      if (!session || !session.isOpen()) return
      if (this.precheck(room) !== null) return
      const turn = await this.runTurn(room, target, {
        typing: true,
        configAccess: options.configAccess,
        turnId: options.turnId,
      })
      if (turn.outcome === 'aborted') return
    }
  }

  /** 主持人-发言-回主持人的讨论循环；轮次上限默认 8，可由房间 maxRounds 覆盖 */
  private async runDiscussion(
    room: RoomRow,
    isStopped: () => boolean,
    options: { configAccess?: boolean; turnId?: string } = {},
  ): Promise<void> {
    const maxRounds = room.maxRounds ?? DISCUSSION_DEFAULT_ROUNDS
    const round = this.beginRound(room, Date.now(), this.eligibleTargets(room))
    const discussionStartedAt = Date.now()
    const spoken = new Set<string>()
    let lastCallSig: string | null = null
    /** 本段讨论是否有过非主持人的有效发言：没有就没有可收口的内容 */
    let hadParticipantSpeech = false
    /** 本场已向真人弹过几次决策卡：超过上限后主持人按假设推进 */
    let askedUserCount = 0
    /** 本场主持人记录过的假设：阶段收口时统一请真人确认 */
    const stageAssumptions: Array<{ text: string; basis?: string }> = []
    /** 收场原因：落审计，用于排查“主持人点了名却没有后续”这类静默停摆 */
    let endReason = 'round_limit'
    let lastRoundNo = 1
    // 只有主持人一个人的房间不构成讨论：一轮即收，避免空转
    const others = this.eligibleTargets(room).filter(
      (t) => t.persona.id !== room.facilitatorPersonaId,
    )
    const effectiveMaxRounds = others.length === 0 ? 1 : maxRounds

    for (let i = 1; i <= effectiveMaxRounds; i += 1) {
      lastRoundNo = i
      if (isStopped()) {
        endReason = 'stopped'
        break
      }
      const session = this.hub.manager.get(room.id)
      if (!session || !session.isOpen()) {
        endReason = 'session_closed'
        break
      }
      if (this.precheck(room) !== null) {
        endReason = 'budget'
        break
      }
      // 阶段超时：不再多叫一次主持人，直接进入强制收口
      if (Date.now() - discussionStartedAt >= STAGE_ROUND_TIMEOUT_MS) {
        endReason = 'timeout'
        break
      }

      const facilitator = this.resolveSeatTarget(room, 'facilitator')
      if (!facilitator) {
        endReason = 'facilitator_unavailable'
        break
      }

      const facTurn = await this.runTurn(room, facilitator, {
        typing: true,
        configAccess: options.configAccess,
        turnId: options.turnId,
      })
      if (facTurn.outcome === 'aborted') {
        endReason = 'aborted'
        break
      }
      // 主持人记录的假设按场累积，阶段收口时统一请真人确认
      stageAssumptions.push(...facTurn.assumptions)
      // 主持人 ask_user：暂停讨论等真人决策，决策落库后下一轮主持人能看到。
      // 每场最多弹 MAX_ASK_USER_PER_MEETING 次；超出后不再打断讨论，按已有假设继续推进。
      if (facTurn.askUser) {
        if (askedUserCount >= MAX_ASK_USER_PER_MEETING) {
          this.repos.eventLogs.append({
            roomId: room.id,
            kind: 'ask_user_suppressed',
            payload: {
              question: facTurn.askUser.question,
              asked: askedUserCount,
              limit: MAX_ASK_USER_PER_MEETING,
            },
          })
        } else {
          askedUserCount += 1
          const sink = this.hub.sinkFor(room.id)
          // 先挂 resolver 再广播：真人可能看到弹窗立刻提交，晚挂会丢这次提交
          const decision = this.prepareUserDecision(room.id)
          sink.emit('discussion.paused', {
            question: facTurn.askUser.question,
            options: facTurn.askUser.options,
            multi: facTurn.askUser.multi,
            askedBy: facilitator.persona.name,
          })
          const selected = await decision
          sink.emit('discussion.resumed', {})
          if (selected === null) {
            endReason = 'ask_user_cancelled'
            break // 被真人插话打断
          }
          // 已作答：同一回合若还点了名，继续往下把这批人请出来，别把点名吞掉；
          // 没有点名才进入下一轮主持人回合
          if (facTurn.callOns.length === 0) continue
        }
      }
      // 静默/失败的回合直接收场；只输出职能块没有正文时仍按点名继续
      if (facTurn.outcome !== 'spoken' && facTurn.callOns.length === 0) {
        endReason = facTurn.proposedClose ? 'facilitator_suggested' : 'no_content'
        break
      }

      // 正文点名兜底：主持人把「由某某发言」写进正文却漏掉/写坏动作块，
      // 以前会静默停摆；这里认出正文里的在席成员或席位别名后照样请人
      const mentionTargets =
        facTurn.callOns.length === 0 && facTurn.text.trim().length > 0
          ? this.mentionedTargets(room, facTurn.text, facilitator.persona.id)
          : []

      // 同一份点名重复出现：只补请仍未发过言的人，全都说过才算讨论停滞
      let callOns = facTurn.callOns
      if (callOns.length > 0) {
        const sig = callOns.map((c) => c.persona.id).sort().join(',')
        if (sig === lastCallSig) {
          callOns = callOns.filter((c) => !spoken.has(c.persona.id))
          if (callOns.length === 0) {
            endReason = facTurn.proposedClose ? 'facilitator_suggested' : 'stalled_repeat'
            break
          }
        }
        lastCallSig = sig
      }

      const deduped = callOns.filter(
        (c, idx, arr) =>
          c.persona.id !== facilitator.persona.id &&
          arr.findIndex((x) => x.persona.id === c.persona.id) === idx,
      )
      // 主持人没点名：先按正文里提到的人兜底，再退到「本轮还没说过的人」
      const queue: Array<InvokeTarget & { task?: string }> =
        deduped.length > 0
          ? deduped
          : mentionTargets.length > 0
            ? mentionTargets
            : this.nextUnspoken(room, spoken, facilitator.persona.id)
      if (queue.length === 0) {
        // 兜底：主持人把决策题写成正文却漏掉 ask_user 块。只有队列确实为空
        //（没人可叫、本轮不会有新发言）且未超限时才补发决策卡，避免退化成问答循环。
        const ask =
          facTurn.outcome === 'spoken' &&
          !facTurn.hadFacBlock &&
          askedUserCount < MAX_ASK_USER_PER_MEETING
            ? extractHumanQuestion(facTurn.text)
            : null
        if (ask) {
          askedUserCount += 1
          const sink = this.hub.sinkFor(room.id)
          const decision = this.prepareUserDecision(room.id)
          sink.emit('discussion.paused', {
            question: ask.question,
            options: ask.options,
            multi: false,
            askedBy: facilitator.persona.name,
          })
          const selected = await decision
          sink.emit('discussion.resumed', {})
          if (selected === null) {
            endReason = 'ask_user_cancelled'
            break // 被真人插话打断
          }
          continue
        }
        endReason = facTurn.proposedClose ? 'facilitator_suggested' : 'no_queue'
        break
      }

      // 形态即策略：一次点名多人按并行分工执行；debate 强制逐个，
      // auto 由主持人实际形态决定，split 强制批量
      const settings = parseRoomSettingsJson(room.settingsJson)
      const strategy = settings.meetingStrategy ?? 'auto'
      const parallel = strategy === 'split' || (strategy === 'auto' && queue.length >= 2)
      /** 本轮的参与者有效发言数：全员静默即视为讨论停滞 */
      let roundSpoken = 0
      if (parallel) {
        const chunkSize = Math.max(1, settings.maxParallelCallOns ?? 3)
        for (let start = 0; start < queue.length; start += chunkSize) {
          if (isStopped()) {
            endReason = 'stopped'
            break
          }
          if (this.precheck(room) !== null) {
            endReason = 'budget'
            break
          }
          const chunk = queue.slice(start, start + chunkSize)
          // 同批固定同一触发时刻：worker 只看批次开始前的历史，互相不可见
          const batchTs = Date.now()
          const turns = await Promise.all(
            chunk.map(async (target) => ({
              target,
              turn: await this.runTurn(room, target, {
                typing: true,
                triggerTs: batchTs,
                callOnTask: target.task ?? null,
                configAccess: options.configAccess,
                turnId: options.turnId,
                parallelPeers: chunk.length,
              }),
            })),
          )
          for (const item of turns) {
            spoken.add(item.target.persona.id)
            if (item.turn.outcome === 'spoken') {
              roundSpoken += 1
              hadParticipantSpeech = true
            }
          }
          if (turns.some((item) => item.turn.outcome === 'aborted')) {
            endReason = 'aborted'
            break
          }
        }
      } else {
        for (const target of queue) {
          if (isStopped()) {
            endReason = 'stopped'
            break
          }
          if (this.precheck(room) !== null) {
            endReason = 'budget'
            break
          }
          const turn = await this.runTurn(room, target, {
            typing: true,
            callOnTask: target.task ?? null,
            configAccess: options.configAccess,
            turnId: options.turnId,
          })
          spoken.add(target.persona.id)
          if (turn.outcome === 'spoken') {
            roundSpoken += 1
            hadParticipantSpeech = true
          }
          if (turn.outcome === 'aborted') {
            endReason = 'aborted'
            break
          }
        }
      }
      if (endReason !== 'round_limit') break
      // 点了名但全员静默/失败：本轮没有新内容，按停滞收口
      if (roundSpoken === 0) {
        endReason = 'stalled'
        break
      }
      // 兜底点名已把最后一位请完：直接收场，不再多叫一次主持人
      if (
        deduped.length === 0 &&
        this.nextUnspoken(room, spoken, facilitator.persona.id).length === 0
      ) {
        endReason = facTurn.proposedClose ? 'facilitator_suggested' : 'no_queue'
        break
      }
    }

    // 代码侧状态机：是否到达阶段点由这里裁决，模型只提供建议信号
    const trigger = evaluateStagePoint({
      round: lastRoundNo,
      maxRounds: effectiveMaxRounds,
      elapsedMs: Date.now() - discussionStartedAt,
      stageTimeoutMs: STAGE_ROUND_TIMEOUT_MS,
      queueEmpty:
        endReason === 'no_queue' ||
        endReason === 'stalled_repeat' ||
        endReason === 'no_content' ||
        endReason === 'stalled',
      roundSpokenCount: endReason === 'stalled' ? 0 : 1,
      facilitatorSuggestedClose: endReason === 'facilitator_suggested',
    })

    this.repos.eventLogs.append({
      roomId: room.id,
      kind: 'discussion_ended',
      payload: {
        round,
        reason: endReason,
        spokenPersonaIds: [...spoken],
        maxRounds: effectiveMaxRounds,
        stageTrigger: trigger,
      },
    })

    if (!trigger) return
    if (!hadParticipantSpeech) {
      this.repos.eventLogs.append({
        roomId: room.id,
        kind: 'meeting_stage_skipped',
        payload: { reason: 'no_speech', trigger, round },
      })
      return
    }
    // 到达阶段点：不再等主持人提议，直接要求起草人产出结构化结果；
    // 主持人记录过的假设一并带过去，由阶段产物统一请真人确认
    await this.stageService.produce(room, trigger, { round, assumptions: stageAssumptions })
  }

  /** 兜底点名：优先选本轮未发过言的在席分身 */
  private nextUnspoken(
    room: RoomRow,
    spoken: Set<string>,
    facilitatorId: string,
  ): InvokeTarget[] {
    const next = this.eligibleTargets(room).find(
      (t) => t.persona.id !== facilitatorId && !spoken.has(t.persona.id),
    )
    return next ? [next] : []
  }

  /** 按席位职能取可用目标：席位空缺、分身归档、模型停用一律视为不可用 */
  private resolveSeatTarget(room: RoomRow, role: string): InvokeTarget | null {
    for (const member of this.repos.roomMembers.listByRoom(room.id)) {
      if (member.memberKind !== 'persona' || !member.personaId) continue
      if (member.seatRole !== role) continue
      return this.targetForPersona(member.personaId)
    }
    return null
  }

  /** 分身是否可被请出发言：归档或模型停用视为不可用 */
  private targetForPersona(personaId: string): InvokeTarget | null {
    const persona = this.repos.personas.get(personaId)
    if (!persona || persona.archivedAt) return null
    const config = persona.modelConfigId
      ? this.repos.modelConfigs.get(persona.modelConfigId)
      : null
    if (!config || !config.enabled) return null
    return { persona, config }
  }

  /**
   * 正文点名兜底：主持人把「请某某发言」写进正文却漏掉/写坏 zebby-fac 块时，
   * 从带邀请语气的分句里认出在席成员显示名或席位职能别名（秘书/起草人），
   * 补请对应的人，避免讨论无声收场。
   */
  private mentionedTargets(
    room: RoomRow,
    text: string,
    facilitatorId: string,
  ): InvokeTarget[] {
    const clauses = text
      .split(/[。！？\n；;]/)
      .filter((clause) => /请|麻烦|交给|让|由|轮到|接下来|下面|先/.test(clause))
    if (clauses.length === 0) return []
    const seated = this.repos.roomMembers
      .listByRoom(room.id)
      .filter((m) => m.memberKind === 'persona' && m.personaId !== null)
    const found: InvokeTarget[] = []
    const push = (target: InvokeTarget | null) => {
      if (!target || target.persona.id === facilitatorId) return
      if (found.some((t) => t.persona.id === target.persona.id)) return
      if (found.length < 3) found.push(target)
    }
    for (const clause of clauses) {
      if (found.length >= 3) break
      for (const member of seated) {
        if (member.displayName && clause.includes(member.displayName)) {
          push(this.targetForPersona(member.personaId!))
        }
      }
      for (const [alias, role] of Object.entries(SEAT_ROLE_KEYWORDS)) {
        if (role === 'facilitator' || alias === 'facilitator') continue
        if (clause.includes(alias)) push(this.resolveSeatTarget(room, role))
      }
    }
    return found
  }

  /**
   * 可等待的单人回合：建消息、登记中止句柄、等生成收口、收口后自动压缩上下文。
   * 讨论循环据返回值决定下一位发言人与是否继续。
   */
  private async runTurn(
    room: RoomRow,
    target: InvokeTarget,
    opts: {
      typing?: boolean
      /** 并行批次统一触发时刻：同批 worker 只看批次开始前的历史 */
      triggerTs?: number
      /** 本轮独立子任务（批量点名分工） */
      callOnTask?: string | null
      /** 同批并行人数：用于注入分工提示 */
      parallelPeers?: number
      /** 管理员发言触发：本轮注入并按授权执行全局配置工具 */
      configAccess?: boolean
      /** 触发本轮的真人消息 id：任务草案按轮去重，整场讨论共享同一轮 */
      turnId?: string
    } = {},
  ): Promise<{
    outcome: RunOutcome
    callOns: Array<{ persona: PersonaRow; config: ModelConfigRow; task?: string }>
    askUser: { question: string; options: string[]; multi: boolean } | null
    messageIds: string[]
    /** 本场讨论已记录的假设（跨轮累积，供阶段产物请真人确认） */
    assumptions: Array<{ text: string; basis?: string }>
    /** 主持人本轮是否建议收尾（状态机输入，不是决定） */
    proposedClose: boolean
    /** 本轮最终上墙正文（无正文时为空串） */
    text: string
    /** 本轮是否输出过 zebby-fac 动作块 */
    hadFacBlock: boolean
  }> {
    const session = this.hub.manager.get(room.id)
    if (!session || !session.isOpen()) {
      return {
        outcome: 'failed',
        callOns: [],
        askUser: null,
        messageIds: [],
        assumptions: [],
        proposedClose: false,
        text: '',
        hadFacBlock: false,
      }
    }
    if (this.precheck(room) !== null) {
      return {
        outcome: 'failed',
        callOns: [],
        askUser: null,
        messageIds: [],
        assumptions: [],
        proposedClose: false,
        text: '',
        hadFacBlock: false,
      }
    }
    const sink = this.hub.sinkFor(room.id)

    const invokeId = randomUUID()
    const controller = new AbortController()
    const message = this.repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: target.persona.id,
      personaId: target.persona.id,
      modelConfigId: target.config.id,
      type: 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({ type: 'text', text: '', invokeId, seq: 0 }),
    })
    const messageIds = [message.id]
    const ok = session.registerInvoke({
      invokeId,
      personaId: target.persona.id,
      controller,
      messageIds,
    })
    if (!ok) {
      this.repos.messages.finish(message.id, { status: 'aborted' })
      return {
        outcome: 'aborted',
        callOns: [],
        askUser: null,
        messageIds: [],
        assumptions: [],
        proposedClose: false,
        text: '',
        hadFacBlock: false,
      }
    }
    // 点名缓冲：先把空 streaming 消息上墙（头像+三点骨架），给真人 3 秒反应时间，
    // 再启动模型流式输出。真人插话的 abort 会提前结束等待。
    sink.emit('message.created', { message: toMessageDto(message) })
    if (opts.typing) {
      this.hub.sinkFor(room.id).emit('chain.typing', { personaId: target.persona.id })
    }
    await this.waitBeforeSpeak(controller.signal)
    // 缓冲期结束、真正请求模型前撤掉"正在输入"三点：三点只负责给真人留反应时间，
    // 一旦进入模型调用就该让位给占位气泡/正文，不能拖到第一个 token 才消失
    if (opts.typing) {
      this.hub.sinkFor(room.id).emit('chain.typing', { personaId: null })
    }

    const runState = this.newRunState(room, invokeId, messageIds, opts.turnId)
    const outcome = await this.runOne(
      room,
      target,
      message.id,
      controller,
      opts.triggerTs ?? Date.now(),
      false,
      { callOnTask: opts.callOnTask ?? null, parallelPeers: opts.parallelPeers, configAccess: opts.configAccess },
      runState,
      true,
    ).finally(() => session.unregisterInvoke(invokeId))

    // 每回合收口后按阈值尝试自动压缩，长讨论才不会撑爆上下文。
    // 主持人已提出决策题时不等待压缩：压缩可能要跑好几秒，会拖慢决策卡弹出；
    // 讨论已暂停，让压缩在后台跑即可，真人作答后自动进入下一轮。
    if (runState.pendingAskUser) {
      void this.summarizer?.maybeAutoCompress(room).catch((err) => {
        console.error('[zebby-server] auto compress failed:', err)
      })
    } else {
      await this.summarizer?.maybeAutoCompress(room)
    }

    return {
      outcome,
      callOns: runState.pendingCallOns,
      askUser: runState.pendingAskUser,
      messageIds: runState.messageIds,
      assumptions: runState.assumptions,
      proposedClose: runState.proposedClose,
      text: runState.finalText,
      hadFacBlock: runState.hadFacBlock,
    }
  }

  /** 点名后缓冲：头像上墙后等真人反应，abort 可提前打断。测试环境可设 ZEBBY_SPEAK_DELAY_MS=0 跳过 */
  private waitBeforeSpeak(signal: AbortSignal): Promise<void> {
    const delayMs = Number(process.env.ZEBBY_SPEAK_DELAY_MS ?? 3000)
    if (delayMs <= 0 || signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, delayMs)
      const onAbort = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      timer.unref?.()
    })
  }

  /**
   * 主持人 ask_user 后挂起讨论循环，直到真人提交决策或被插话打断。
   * 必须在广播 discussion.paused 之前调用：真人看到弹窗可能立刻提交，
   * 先挂 resolver 才接得住这次提交。
   */
  private prepareUserDecision(roomId: string): Promise<string[] | null> {
    return new Promise((resolve) => {
      this.userDecisionResolvers.set(roomId, resolve)
    })
  }

  /** 真人提交决策：WS decision.submit 调用，落库后唤醒讨论循环 */
  resolveUserDecision(roomId: string, selected: string[]): void {
    const resolve = this.userDecisionResolvers.get(roomId)
    if (resolve) {
      this.userDecisionResolvers.delete(roomId)
      resolve(selected)
    }
  }

  /** 真人插话打断：唤醒讨论循环并传 null 让其 break */
  private cancelUserDecision(roomId: string): void {
    const resolve = this.userDecisionResolvers.get(roomId)
    if (resolve) {
      this.userDecisionResolvers.delete(roomId)
      resolve(null)
    }
  }

  /** 一次受理的工具额度：房间设置优先，未配置时用缺省上限 */
  private newRunState(
    room: RoomRow,
    invokeId: string,
    messageIds: string[],
    turnId?: string,
    delegationDepth = 0,
  ): InvokeRunState {
    const settings = parseRoomSettingsJson(room.settingsJson)
    const seqByMessageId = new Map<string, number>()
    // 首条消息在进入 runOne 前就已创建，固定占 0；续答与工具轮依次向后取号
    if (messageIds[0]) seqByMessageId.set(messageIds[0], 0)
    return {
      invokeId,
      messageIds,
      nextSeq: messageIds.length > 0 ? 1 : 0,
      seqByMessageId,
      turnId,
      delegationDepth,
      toolRound: 0,
      maxToolRounds: settings.toolMaxRounds ?? MAX_TOOL_ROUNDS,
      maxToolCalls: settings.toolCallsPerRound ?? TOOL_REQUESTS_PER_ROUND,
      graceUsed: false,
      pendingCallOns: [],
      pendingAskUser: null,
      assumptions: [],
      proposedClose: false,
      unknownToolRetried: false,
      hadLegalAction: false,
      finalText: '',
      hadFacBlock: false,
      lastVisibleMessageId: null,
      nativeExchange: null,
      planBudget: null,
    }
  }

  /** 本次调用还剩多少工具轮：计划内按跨步骤总预算，普通发言按单次受理额度 */
  private toolRoundsLeft(runState: InvokeRunState): number {
    const budget = runState.planBudget
    return budget
      ? budget.maxToolRounds - budget.usedToolRounds
      : runState.maxToolRounds - runState.toolRound
  }

  /** 软上限的宽限轮是否已用掉：计划内全局只给一次 */
  private toolGraceUsed(runState: InvokeRunState): boolean {
    return runState.planBudget ? runState.planBudget.graceUsed : runState.graceUsed
  }

  /** 本次受理的下一个消息片段序号；用于前端任务聚合与排序 */
  private takeMessageSeq(runState: InvokeRunState): number {
    return runState.nextSeq++
  }

  /** 补写载荷时沿用的任务锚点；编号在消息创建时已登记 */
  private payloadMeta(runState: InvokeRunState, messageId: string): PayloadTaskMeta {
    return { invokeId: runState.invokeId, seq: runState.seqByMessageId.get(messageId) ?? 0 }
  }

  /**
   * 计划卡载荷：整份计划压成一条消息，执行中随步骤状态刷新。
   * 只带卡片需要的字段，完整指令留在 plan_steps 里供查询接口使用。
   */
  private planCardPayload(
    bundle: PlanBundle,
    invokeId: string,
    status: PlanStatus,
    steps: PlanStepRow[],
  ): string {
    return JSON.stringify({
      type: 'plan',
      planId: bundle.plan.id,
      invokeId,
      revision: bundle.plan.revision,
      status,
      goal: bundle.plan.goal,
      steps: steps.map((step) => ({
        ordinal: step.ordinal,
        title: step.title,
        status: step.status,
        ...(step.outputSummary ? { outputSummary: step.outputSummary } : {}),
        ...(step.error ? { error: step.error } : {}),
        ...(step.assigneeName ? { assignee: step.assigneeName } : {}),
        ...(step.assigneeFallback ? { assigneeFallback: true } : {}),
      })),
    })
  }

  /** 计划开始时落一张计划卡：先创建并广播，后续由步骤推进刷新 */
  private createPlanCard(roomId: string, bundle: PlanBundle, invokeId: string): string {
    const row = this.repos.messages.create({
      roomId,
      senderKind: 'system',
      senderId: null,
      personaId: null,
      modelConfigId: null,
      type: 'plan',
      status: 'streaming',
      payloadJson: this.planCardPayload(bundle, invokeId, 'running', bundle.steps),
    })
    this.hub.sinkFor(roomId).emit('message.created', { message: toMessageDto(row) })
    return row.id
  }

  /** 刷新计划卡：步骤状态与整份计划终态一起写回，结束后保留可回看 */
  private syncPlanCard(
    roomId: string,
    cardId: string,
    bundle: PlanBundle,
    invokeId: string,
    status: PlanStatus,
    messageStatus: 'streaming' | 'done' | 'aborted' | 'failed',
  ): void {
    const steps = this.repos.plans.listSteps(bundle.plan.id)
    const row = this.repos.messages.finish(cardId, {
      payloadJson: this.planCardPayload(bundle, invokeId, status, steps),
      status: messageStatus,
    })
    if (row) this.hub.sinkFor(roomId).emit('message.updated', { message: toMessageDto(row) })
  }

  /**
   * 群聊复杂请求：先规划再执行。
   * 中间步骤用 quiet 调用（保留工具、不上墙），最后一步写回原消息并正常对话；
   * 某步失败或没有产出时带证据重规划一次，仍不行就退回普通单次回答。
   */
  private async runChatPlan(
    room: RoomRow,
    target: InvokeTarget,
    messageId: string,
    controller: AbortController,
    triggerTs: number,
    autoChain: boolean,
    invokeOptions: RunInvokeOptions,
    runState: InvokeRunState,
    preCreated: boolean,
  ): Promise<RunOutcome> {
    const goal = this.latestDoneHumanText(room.id, triggerTs)
    const fallback = (): Promise<RunOutcome> =>
      this.runOne(
        room,
        target,
        messageId,
        controller,
        triggerTs,
        autoChain,
        { ...invokeOptions, plan: false, chatPlan: null },
        runState,
        preCreated,
      )
    if (!goal || !shouldPlanChat(goal) || controller.signal.aborted) return fallback()

    // 可分工名额：只给在席且模型可用的分身，规划按显示名匹配
    const roster = this.eligibleTargets(room).map((member) => ({
      personaId: member.persona.id,
      name: member.persona.name,
    }))
    const invokePlanner = (plan: TaskPlanOptions) =>
      this.invokePlanPhase(
        room,
        target,
        triggerTs,
        { ...plan, roster: roster.map((member) => member.name) },
        controller,
      )
    const started = await this.plans.start(
      { roomId: room.id, goal, roster },
      invokePlanner,
    )
    // 拆不出两步就按原样回答，不把规划失败变成发言失败
    if (!started) return fallback()
    let bundle: PlanBundle = started

    // 计划卡：整份计划挂一条消息，执行中持续刷新，结束后保留回看
    const planCardId = this.createPlanCard(room.id, bundle, runState.invokeId)

    // 任务级预算：工具轮与总时长跨步骤共享，替掉「每步各拿满一份额度」
    const settings = parseRoomSettingsJson(room.settingsJson)
    const planBudget: PlanBudgetState = {
      maxToolRounds: settings.planToolMaxRounds ?? PLAN_TOOL_ROUNDS_DEFAULT,
      usedToolRounds: 0,
      graceUsed: false,
      deadline:
        Date.now() + (settings.planMaxDurationMinutes ?? PLAN_MAX_DURATION_MINUTES_DEFAULT) * 60_000,
      exhausted: null,
    }
    runState.planBudget = planBudget
    /** 同批计划步骤并发上限：复用会议点名的并行人数上限（缺省 3） */
    const maxParallel = Math.min(5, Math.max(1, settings.maxParallelCallOns ?? 3))
    // 总时长到点：中止当前步骤；收口环节用独立控制器，保证还能给出一句结论
    const deadlineTimer = setTimeout(() => {
      if (planBudget.exhausted) return
      planBudget.exhausted = 'duration'
      controller.abort()
    }, Math.max(0, planBudget.deadline - Date.now()))

    let priorSteps: PlanStepSummary[] = []
    let replans = 0

    try {
      for (;;) {
        let failure: string | null = null
        let lastOutcome: RunOutcome = 'spoken'
        // 最后一步是否已经尝试过：尝试过就不再退回单次回答，避免同一气泡二次生成
        let finalAttempted = false
        /** 预算耗尽的维度：不再启动后续步骤，转去收口 */
        let budgetStop: 'rounds' | 'duration' | null = null

        // 依赖调度：按就绪批次执行，同批步骤共享批次开始前的快照、互不可见
        for (;;) {
          if (planBudget.exhausted) {
            budgetStop = planBudget.exhausted
            break
          }
          if (controller.signal.aborted) {
            this.plans.finish(bundle, 'abandoned', 'aborted')
            this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'abandoned', 'aborted')
            return 'aborted'
          }
          const rows = this.repos.plans.listSteps(bundle.plan.id)
          const pending = rows.filter((step) => step.status === 'pending')
          if (pending.length === 0) break
          const succeeded = new Set(
            rows.filter((step) => step.status === 'succeeded').map((step) => step.ordinal),
          )
          const ready = pending.filter((step) =>
            this.planStepDeps(step, bundle.steps.length).every((dep) => succeeded.has(dep)),
          )
          if (ready.length === 0) {
            // 依赖的步骤已被跳过或失败，这些步骤永远等不到：交给重规划补位
            failure = 'deps-unavailable'
            break
          }

          const targets = new Map(this.eligibleTargets(room).map((item) => [item.persona.id, item]))
          const executorOf = (step: PlanStepRow): string =>
            step.ordinal === bundle.steps.length
              ? target.persona.id
              : (step.assigneePersonaId && targets.get(step.assigneePersonaId)?.persona.id) ||
                target.persona.id
          // 同批最多 maxParallel 步，且同一个分身不在同批并发
          const batch: PlanStepRow[] = []
          const usedExecutors = new Set<string>()
          for (const step of ready) {
            if (batch.length >= maxParallel) break
            const executorId = executorOf(step)
            if (usedExecutors.has(executorId)) continue
            usedExecutors.add(executorId)
            batch.push(step)
          }
          const batchPrior = priorSteps.slice()

          const attempts = await Promise.all(
            batch.map((step) => {
              const isFinal = step.ordinal === bundle.steps.length
              // 汇总步固定由触发人执行，答复气泡归属于发起请求的人
              const stepTarget = isFinal ? target : (targets.get(executorOf(step)) ?? target)
              return this.runPlanStep(
                room,
                stepTarget,
                messageId,
                controller,
                triggerTs,
                autoChain,
                invokeOptions,
                runState,
                preCreated,
                step,
                bundle.steps.length,
                batchPrior,
                isFinal,
              )
            }),
          )

          const failedSteps: PlanStepRow[] = []
          for (let index = 0; index < batch.length; index += 1) {
            const step = batch[index]!
            const result = attempts[index]!
            lastOutcome = result.outcome
            if (step.ordinal === bundle.steps.length) finalAttempted = true
            const text = result.outcome === 'spoken' ? result.text.trim() : ''
            if (text.length === 0) {
              failedSteps.push(step)
              continue
            }
            const summary = compactForSummary(text)
            this.plans.markStep(step, 'succeeded', {
              outputSummary: summary,
              finishedAt: new Date(),
            })
            priorSteps.push({
              title: step.title,
              status: 'succeeded',
              outputSummary: summary,
              outputText: text.slice(0, CHAT_PLAN_STEP_OUTPUT_MAX),
            })
          }

          // 中止优先处理：整批结果可能都不完整，不把未完成算成失败
          if (controller.signal.aborted) {
            if (planBudget.exhausted === 'duration') {
              budgetStop = 'duration'
              break
            }
            this.plans.finish(bundle, 'abandoned', 'aborted')
            this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'abandoned', 'aborted')
            return 'aborted'
          }
          this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'running', 'streaming')

          // 只重试失败的步骤，同批成功结果保留；仍失败再走重规划
          for (const step of failedSteps) {
            const latest =
              this.repos.plans.listSteps(bundle.plan.id).find((row) => row.id === step.id) ?? step
            const isFinal = latest.ordinal === bundle.steps.length
            const retryTarget = isFinal
              ? target
              : (targets.get(executorOf(latest)) ?? target)
            const retry = await this.runPlanStep(
              room,
              retryTarget,
              messageId,
              controller,
              triggerTs,
              autoChain,
              invokeOptions,
              runState,
              preCreated,
              latest,
              bundle.steps.length,
              priorSteps,
              isFinal,
            )
            lastOutcome = retry.outcome
            if (controller.signal.aborted) {
              if (planBudget.exhausted === 'duration') {
                budgetStop = 'duration'
              } else {
                this.plans.finish(bundle, 'abandoned', 'aborted')
                this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'abandoned', 'aborted')
                return 'aborted'
              }
              break
            }
            const retryText = retry.outcome === 'spoken' ? retry.text.trim() : ''
            if (retryText.length === 0) {
              failure = `step-${latest.ordinal}-${retry.outcome}`
              this.plans.markStep(latest, 'failed', {
                error: failure,
                finishedAt: new Date(),
              })
              continue
            }
            const summary = compactForSummary(retryText)
            this.plans.markStep(latest, 'succeeded', {
              outputSummary: summary,
              finishedAt: new Date(),
            })
            priorSteps.push({
              title: latest.title,
              status: 'succeeded',
              outputSummary: summary,
              outputText: retryText.slice(0, CHAT_PLAN_STEP_OUTPUT_MAX),
            })
          }
          if (budgetStop || failure) break
          this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'running', 'streaming')
          // 工具轮额度用完：后续步骤不再执行，交给收口把已完成部分讲清楚
          if (planBudget.usedToolRounds >= planBudget.maxToolRounds) {
            planBudget.exhausted = 'rounds'
            budgetStop = 'rounds'
            break
          }
        }

        if (budgetStop) {
          return await this.closePlanForBudget(
            room,
            target,
            messageId,
            controller,
            triggerTs,
            autoChain,
            invokeOptions,
            runState,
            preCreated,
            bundle,
            planCardId,
            priorSteps,
            budgetStop,
            lastOutcome,
            finalAttempted,
          )
        }

        if (failure === null) {
          this.plans.finish(bundle, 'succeeded')
          this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'succeeded', 'done')
          return lastOutcome
        }

        // 重规划：把已完成步骤与失败证据交给规划人，只补剩余步骤
        if (replans < MAX_CHAT_PLAN_REPLANS) {
          const next = await this.plans.replan(
            { roomId: room.id, goal },
            bundle,
            priorSteps,
            failure,
            invokePlanner,
          )
          if (next) {
            bundle = next
            replans += 1
            this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'running', 'streaming')
            continue
          }
        }

        this.plans.finish(bundle, 'failed', failure)
        this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'failed', 'failed')
        // 最终答复还没开始生成：退回普通单次回答，至少让用户得到回应
        if (!finalAttempted) return fallback()
        return lastOutcome
      }
    } finally {
      clearTimeout(deadlineTimer)
    }
  }

  /**
   * 预算耗尽收口：未完成的步骤标为跳过，计划记为 exhausted（区别于失败），
   * 再跑一次禁用工具的收口调用，把已完成部分整理成可直接使用的结论。
   */
  private async closePlanForBudget(
    room: RoomRow,
    target: InvokeTarget,
    messageId: string,
    controller: AbortController,
    triggerTs: number,
    autoChain: boolean,
    invokeOptions: RunInvokeOptions,
    runState: InvokeRunState,
    preCreated: boolean,
    bundle: PlanBundle,
    planCardId: string,
    priorSteps: PlanStepSummary[],
    reason: 'rounds' | 'duration',
    lastOutcome: RunOutcome,
    finalAttempted: boolean,
  ): Promise<RunOutcome> {
    const key = reason === 'duration' ? 'budget-duration' : 'budget-rounds'
    // 已启动但被总时长打断的步骤不算失败，与未开始的步骤一起标为跳过
    for (const step of this.repos.plans.listSteps(bundle.plan.id)) {
      if (step.status === 'pending' || step.status === 'running') {
        this.plans.markStep(step, 'skipped', { error: key, finishedAt: new Date() })
      }
    }
    // 所有步骤都已完成：额度只是刚好用完，按成功收口
    if (
      this.repos.plans
        .listSteps(bundle.plan.id)
        .every((step) => step.status === 'succeeded')
    ) {
      this.plans.finish(bundle, 'succeeded')
      this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'succeeded', 'done')
      return lastOutcome
    }
    this.plans.finish(bundle, 'exhausted', key)
    this.syncPlanCard(room.id, planCardId, bundle, runState.invokeId, 'exhausted', 'done')
    // 最后一步已经尝试过：原消息里已有可见答复，不再二次生成
    if (finalAttempted) return lastOutcome

    // 收口调用：禁用工具，只整理已完成步骤的产出；总时长中止后换独立控制器
    const closureController = controller.signal.aborted ? new AbortController() : controller
    const closureState = this.newRunState(room, runState.invokeId, [messageId], runState.turnId)
    closureState.maxToolRounds = 0
    return this.runOne(
      room,
      target,
      messageId,
      closureController,
      triggerTs,
      autoChain,
      {
        ...invokeOptions,
        plan: false,
        chatPlan: null,
        chatPlanStep: {
          index: bundle.steps.length,
          total: bundle.steps.length,
          title: '预算收口',
          instruction:
            '工具预算已耗尽。基于前序步骤已经拿到的产出，直接给出一个可以使用的结论；' +
            '同时用一句话说明哪些步骤因预算没有执行。不要再调用工具。',
          priorSteps,
          isFinal: true,
        },
        quiet: false,
        silent: false,
        mentioned: invokeOptions.mentioned,
        parallelPeers: undefined,
        summaryBlock: null,
        summaryOf: undefined,
        callOnTask: null,
        toolRoundsRemaining: 0,
      },
      closureState,
      preCreated,
    )
  }

  /** 规划调用：静默发一次请求，只读回模型输出的计划 JSON */
  private async invokePlanPhase(
    room: RoomRow,
    target: InvokeTarget,
    triggerTs: number,
    plan: TaskPlanOptions,
    controller: AbortController,
  ): Promise<TaskInvokeResult | null> {
    const invokeId = randomUUID()
    const message = this.repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: target.persona.id,
      personaId: target.persona.id,
      modelConfigId: target.config.id,
      type: 'status',
      status: 'streaming',
      payloadJson: JSON.stringify({ type: 'status', text: '', invokeId, seq: 0 }),
    })
    const state = this.newRunState(room, invokeId, [message.id])
    state.maxToolRounds = 0
    state.maxToolCalls = 0
    const outcome = await this.runOne(
      room,
      target,
      message.id,
      controller,
      triggerTs,
      false,
      { silent: true, chatPlan: plan },
      state,
    )
    const row = this.repos.messages.get(message.id)
    return {
      messageId: message.id,
      outcome,
      text: row ? payloadText(row.payloadJson) : '',
    }
  }

  /**
   * 本步依赖：缺省沿用「依赖上一步」的串行默认，[] 表示无依赖可并行；
   * 汇总步强制依赖全部前序步骤，保证并行产出被合并进来。
   */
  private planStepDeps(step: PlanStepRow, total: number): number[] {
    const declared = parseStepDependsOn(step.dependsOn)?.filter((n) => n < step.ordinal) ?? null
    if (step.ordinal === total) {
      const all = Array.from({ length: Math.max(0, total - 1) }, (_, index) => index + 1)
      return [...new Set([...(declared ?? []), ...all])]
    }
    return declared ?? (step.ordinal > 1 ? [step.ordinal - 1] : [])
  }

  /** 执行计划中的一个步骤：标记运行、刷新计划卡，再走静默/最终答复链路 */
  private async runPlanStep(
    room: RoomRow,
    stepTarget: InvokeTarget,
    messageId: string,
    controller: AbortController,
    triggerTs: number,
    autoChain: boolean,
    invokeOptions: RunInvokeOptions,
    runState: InvokeRunState,
    preCreated: boolean,
    step: PlanStepRow,
    total: number,
    priorSteps: PlanStepSummary[],
    isFinal: boolean,
  ): Promise<{ outcome: RunOutcome; text: string }> {
    this.plans.markStep(step, 'running', { startedAt: new Date() })
    return this.runChatStep(
      room,
      stepTarget,
      messageId,
      controller,
      triggerTs,
      autoChain,
      invokeOptions,
      runState,
      preCreated,
      {
        index: step.ordinal,
        total,
        title: step.title,
        instruction: step.instruction,
        priorSteps,
        isFinal,
      },
    )
  }

  /**
   * 执行计划中的一步：最后一步写进原消息并正常上墙，
   * 其余步骤各用一条隐藏消息，工具照常可用但不打断聊天。
   */
  private async runChatStep(
    room: RoomRow,
    target: InvokeTarget,
    messageId: string,
    controller: AbortController,
    triggerTs: number,
    autoChain: boolean,
    invokeOptions: RunInvokeOptions,
    runState: InvokeRunState,
    preCreated: boolean,
    step: TaskPlanStepOptions,
  ): Promise<{ outcome: RunOutcome; text: string }> {
    let stepMessageId = messageId
    let stepState = runState
    if (!step.isFinal) {
      const seq = this.takeMessageSeq(runState)
      const row = this.repos.messages.create({
        roomId: room.id,
        senderKind: 'persona',
        senderId: target.persona.id,
        personaId: target.persona.id,
        modelConfigId: target.config.id,
        type: 'status',
        status: 'streaming',
        payloadJson: JSON.stringify({ type: 'status', text: '', invokeId: runState.invokeId, seq }),
      })
      stepMessageId = row.id
      stepState = this.newRunState(room, runState.invokeId, [row.id], runState.turnId)
      // 工具轮额度跨步骤共享：每一步都从同一份计划预算里扣
      stepState.planBudget = runState.planBudget
    }

    const outcome = await this.runOne(
      room,
      target,
      stepMessageId,
      controller,
      triggerTs,
      autoChain,
      {
        ...invokeOptions,
        plan: false,
        chatPlan: null,
        chatPlanStep: step,
        silent: false,
        quiet: !step.isFinal,
        // 中间步骤不再带 @、并行与汇总语义，避免重复分工或提前收口
        mentioned: step.isFinal ? invokeOptions.mentioned : false,
        parallelPeers: undefined,
        summaryBlock: null,
        summaryOf: undefined,
        callOnTask: null,
        toolRoundsRemaining: runState.planBudget
          ? Math.max(0, runState.planBudget.maxToolRounds - runState.planBudget.usedToolRounds)
          : undefined,
      },
      stepState,
      step.isFinal ? preCreated : false,
    )
    return { outcome, text: stepState.finalText }
  }

  /** 人工批次开启新一轮，落 round_started 审计事件 */
  private beginRound(room: RoomRow, triggerTs: number, targets: InvokeTarget[]): number {
    const round = nextRoundNumber(this.repos, room.id)
    this.repos.eventLogs.append({
      roomId: room.id,
      kind: 'round_started',
      at: new Date(triggerTs),
      payload: { round, source: 'human', personaIds: targets.map((t) => t.persona.id) },
    })
    return round
  }

  private async runOne(
    room: RoomRow,
    target: InvokeTarget,
    messageId: string,
    controller: AbortController,
    triggerTs: number,
    /** 自动接龙链内为 true：仅决定是否注入轮流发言规则；收口策略按房间模式走 */
    autoChain = false,
    invokeOptions: RunInvokeOptions = {},
    runState: InvokeRunState,
    /** runTurn 已提前 emit 过 message.created（点名缓冲），跳过首次 created 广播 */
    preCreated = false,
  ): Promise<RunOutcome> {
    const sink = this.hub.sinkFor(room.id)
    const freeMode = room.mode === 'free'
    const silent = invokeOptions.silent === true
    // 计划中间步骤：隐藏所有对前端可见的广播与职能动作，但工具轮照常执行
    const hidden = silent || invokeOptions.quiet === true

    // 群聊复杂请求：人工首轮先规划，再按步执行，只有最后一步上墙。
    // 步骤内部的递归调用带 chatPlanStep，不会再触发规划。
    if (
      invokeOptions.plan === true &&
      freeMode &&
      !hidden &&
      !invokeOptions.taskContext &&
      !invokeOptions.toolResultsBlock &&
      runState.toolRound === 0
    ) {
      return this.runChatPlan(
        room,
        target,
        messageId,
        controller,
        triggerTs,
        autoChain,
        invokeOptions,
        runState,
        preCreated,
      )
    }
    // 占位消息落库但不立即上墙：只有"能活过终审清洗"的正文到达才广播 created，
    // 避免两种闪烁：①整段静默/脏输出上墙后又被 removed；②流了一大段脚本
    // 残料，终审截断成半句导致气泡突然缩水。自由轨因此采用"边流边清洗、
    // 只推送清洗后的稳定前缀"；会议轨仍按原始流推送。
    let createdEmitted = preCreated
    let displayedText = ''
    const ensureCreated = (): void => {
      if (createdEmitted) return
      createdEmitted = true
      if (hidden) return
      const row = this.repos.messages.get(messageId)
      if (row) sink.emit('message.created', { message: toMessageDto(row) })
    }

    const speakerNameList = freeMode
      ? [
          target.persona.name,
          ...this.collectSpeakerNames(room.id).filter((n) => n !== target.persona.name),
        ]
      : []
    const sanitizeStream = freeMode
      ? (raw: string) =>
          sanitizePersonaOutput(raw, {
            personaName: target.persona.name,
            speakerNames: speakerNameList,
          })
      : null
    const latestHumanAtTrigger = freeMode
      ? this.latestDoneHumanText(room.id, triggerTs)
      : null
    const silencePrefixes = CHAIN_SILENCE_VARIANTS.map((v) => v.toLowerCase())

    /**
     * 自由轨流式闸门：把当前累积原文按终审同一套规则清洗，返回"此时上墙
     * 最终也不会被撤回/截断"的稳定文本；不稳妥返回 null（继续等后续 chunk）。
     * 额外防一手：末尾若正在逐字拼某个在席成员名字（如"…… 正方"），先摘掉
     * 末词再判实质内容，否则下一个 chunk 补成"辩手：…"会被脚本标签截断。
     */
    const freeRobustText = (raw: string): string | null => {
      const s = sanitizeStream!(raw)
      let candidate = trimPartialControlMarker(cutToolFence(s.text)).trimEnd()
      const tailMatch = /\s+(\S*)$/u.exec(candidate)
      const tail = tailMatch?.[1] ?? ''
      if (tail.length > 0 && speakerNameList.some((n) => n.startsWith(tail))) {
        candidate = candidate.slice(0, tailMatch!.index)
      }
      // 整段候选还只是一个在席成员名的前缀（"点"之于"点点"、"反方辩"之于"反方辩手"）：
      // 模型正在逐字写自己的名字标签，等下一帧定夺，先挂起不上墙。
      const whole = candidate.trim()
      if (whole.length > 0 && speakerNameList.some((n) => n.startsWith(whole))) return null
      if (!hasSpokenSubstance(candidate)) return null
      if (isChainSilence(candidate)) return null
      const head = candidate.trim().toLowerCase()
      if (head.length > 0 && silencePrefixes.some((v) => v.startsWith(head))) return null
      if (s.tainted && latestHumanAtTrigger !== null && s.text === latestHumanAtTrigger) {
        return null
      }
      // 推送摘掉悬停末词后的候选：末词下帧要么长成脚本标签被截（文本不变），
      // 要么变成正常词句（再随增长补上），保证已推送前缀只增不减
      return candidate
    }

    /**
     * 会议轨流式闸门：与自由轨一样只推清洗后的稳定前缀。
     * 会议轨不做自由轨的脚本续写剥离，只拦控制标记、工具围栏残片和自身说话人前缀。
     */
    const meetingRobustText = (raw: string): string | null => {
      const candidate = trimPartialControlMarker(
        stripRepeatedSpeakerPrefix(
          cutToolFence(cutControlMarkers(raw)),
          target.persona.name,
        ),
      ).trimEnd()
      if (!hasSpokenSubstance(candidate)) return null
      if (isChainSilence(candidate)) return null
      return candidate
    }

    /**
     * 首次放行前先把"已放行的正文"写进载荷，让 created 广播出去的
     * 就是这段干净文本；created 之后只推送新增后缀（前缀单调）。
     * 若照搬库里的行，载荷会带出 persistPartial 存下的未清洗原稿，前端先显示
     * 脏原稿、终审再用干净短句覆盖，表现为"输出一堆后闪一下缩水"。
     */
    const pushStableDelta = (robust: string, reasoningSoFar: string): void => {
      if (!createdEmitted) {
        this.repos.messages.persistContent(
          messageId,
          buildPayloadJson(robust, reasoningSoFar, this.payloadMeta(runState, messageId)),
          robust,
        )
        ensureCreated()
        displayedText = robust
        return
      }
      if (!hidden && robust.length > displayedText.length && robust.startsWith(displayedText)) {
        sink.emit('message.delta', {
          messageId,
          textDelta: robust.slice(displayedText.length),
        })
        displayedText = robust
      }
    }

    // 连接信息：密钥在受理后才解密，只存在于本次调用栈
    let apiKey: string | null = null
    if (target.config.apiKeyEncrypted) {
      try {
        apiKey = this.cipher.decrypt(target.config.apiKeyEncrypted)
      } catch {
        this.markFailed(room.id, messageId, 'model.config_invalid')
        return 'failed'
      }
    }
    /**
     * 绑错类型的配置（例如分身绑了 custom_http）会让 createProvider 直接抛，
     * 以前没人接住：整轮发言的 Promise 拒绝 → Bun 退出 → 桌面端「聊着聊着全站加载不出来」。
     * 这属于用户配置问题，只让本轮失败即可，绝不拖垮进程。
     */
    let provider: ReturnType<typeof createProvider>
    try {
      provider = createProvider(
        {
          protocol: target.config.protocol,
          baseUrl: target.config.baseUrl,
          modelName: target.config.modelName,
          numCtx: target.config.numCtx,
          ...(apiKey ? { apiKey } : {}),
        },
        this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
      )
    } catch (err) {
      const key = err instanceof GatewayError ? err.errorKey : 'model.config_invalid'
      console.error(
        `[zebby-server] 分身「${target.persona.name}」的模型配置不可用（${target.config.protocol}）：${key}`,
      )
      this.markFailed(room.id, messageId, key)
      return 'failed'
    }

    // 原生工具声明：汇总轮/审阅轮不提供工具；额度用尽后也不再发，避免模型继续请求
    const nativeTools =
      !silent && !invokeOptions.summaryBlock
        ? buildNativeTools(this.repos, room, target.persona, {
            configAccess: invokeOptions.configAccess === true,
            // 定时任务无人值守：不发配置工具，避免堆积无人确认的审批卡
            allowConfig: invokeOptions.taskContext === undefined,
          })
        : null
    const nativeToolsActive = nativeTools !== null && invokeOptions.toolsExhausted !== true
    // 上一轮的原生交换只服务于紧接着的续答轮，读完即清空
    const nativeExchange = runState.nativeExchange
    runState.nativeExchange = null
    const nativeResultsFallback = invokeOptions.nativeResultsFallback ?? null

    // 每个分身独立构建上下文数组（物理隔离）；会议模式附带当前发言顺序
    const currentSpeakOrder = this.hub.manager.get(room.id)?.currentSpeakOrder() ?? []
    const retrievalVector = (await this.embedding?.queryForRoom(room, triggerTs)) ?? null
    const chatMessages = buildPersonaContext(this.repos, room, target.persona, triggerTs, {
      currentSpeakOrder,
      autoChain,
      mentioned: invokeOptions.mentioned,
      mediaUnavailable: target.mediaUnavailable ?? null,
      toolResultsBlock: invokeOptions.toolResultsBlock ?? null,
      toolsExhausted: invokeOptions.toolsExhausted ?? false,
      toolBudgetDecision: invokeOptions.toolBudgetDecision ?? false,
      toolRoundsRemaining: invokeOptions.toolRoundsRemaining,
      configAccess: invokeOptions.configAccess === true,
      retrievalVector,
      filesDir: this.filesDir,
      taskContext: invokeOptions.taskContext,
      callOnTask: invokeOptions.callOnTask ?? null,
      summaryBlock: invokeOptions.summaryBlock ?? null,
      parallelPeers: invokeOptions.parallelPeers,
      chatPlan: invokeOptions.chatPlan ?? null,
      chatPlanStep: invokeOptions.chatPlanStep ?? null,
      nativeToolExchange: nativeExchange,
      onEvidence: (row) => sink.emit('evidence.created', { evidence: toEvidenceDto(row) }),
    })

    // 第二道闸：以受理时的已落账用量为基线，流式粗估投影
    const budgetBaseline = readBudget(this.repos, room)
    let budgetHitReason: BudgetLimitKind | null = null
    const checkStreamBudget = (produced: string): void => {
      if (budgetHitReason) return
      const hit = projectedBudgetHit({
        budget: budgetBaseline,
        messages: chatMessages,
        producedText: produced,
        priceInputPerMtok: target.config.priceInputPerMtok,
        priceOutputPerMtok: target.config.priceOutputPerMtok,
      })
      if (hit) {
        budgetHitReason = hit
        controller.abort()
      }
    }

    let text = ''
    let reasoning = ''
    let lastPersist = 0
    let usage: RunningUsage | null = null
    /** 实际发给端点的上下文；原生回填重试时会退化成不含 tool 消息的版本 */
    let requestMessages = chatMessages
    /** 本轮原生工具调用：整轮结束后统一映射成宿主请求 */
    const nativeCalls: ToolCallSpec[] = []

    /**
     * 预算中止时的补账：半截发言已被上游计费，必须落进房间已用量，
     * 否则硬顶会在每次 invoke 后"重置"（已计 done 为 0，新 invoke 又能刷一段）。
     * 厂商 usage 事件未到达时按同一套粗估口径补账并标记 estimated。
     */
    const budgetAbortBilling = (): AbortBilling | undefined => {
      if (!budgetHitReason) return undefined
      const tokensIn = usage?.tokensIn ?? estimateInputTokens(chatMessages)
      const tokensOut = usage?.tokensOut ?? estimateTokens(`${reasoning}\n${text}`)
      const cost =
        (tokensIn / 1_000_000) * target.config.priceInputPerMtok +
        (tokensOut / 1_000_000) * target.config.priceOutputPerMtok
      return {
        tokensIn,
        tokensOut,
        cachedInTokens: usage?.cachedIn ?? 0,
        cost,
        costEstimated: usage?.estimated ?? true,
      }
    }

    // 端点不认原生 tools 的模型按「配置+地址+模型名」记住：降级成功后不再反复试错
    const toolsKey = nativeToolsKey(target.config)
    let withNativeTools = nativeToolsActive && !this.nativeToolsUnsupported.has(toolsKey)
    /** 已因「端点拒绝 tools 声明」降级重发过一次：跑通后才给该配置打标记 */
    let toolsDegraded = false
    /** 原生回填续答失败后，已改用不带 tool 消息的上下文重发过一次 */
    let nativeContextDropped = false

    for (let attempt = 0; ; attempt += 1) {
      // 按当前开关决定是否声明 tools；降级或去回填重发时开关各自变化
      const sendingTools = withNativeTools ? nativeTools : null
      try {
        for await (const ev of provider.streamChat(
          {
            model: target.config.modelName,
            messages: requestMessages,
            ...(sendingTools ? { tools: sendingTools.definitions } : {}),
          },
          controller.signal,
        )) {
          if (ev.type === 'chunk') {
            text += ev.text
            const robust = freeMode ? freeRobustText(text) : meetingRobustText(text)
            if (robust !== null) pushStableDelta(robust, reasoning)
            const now = Date.now()
            if (now - lastPersist >= PERSIST_INTERVAL_MS) {
              this.persistPartial(
                messageId,
                displayedText,
                reasoning,
                this.payloadMeta(runState, messageId),
              )
              lastPersist = now
              checkStreamBudget(text)
            }
          } else if (ev.type === 'reasoning') {
            reasoning += ev.text
            if (!hidden) sink.emit('message.reasoning', { messageId, textDelta: ev.text })
            const now = Date.now()
            if (now - lastPersist >= PERSIST_INTERVAL_MS) {
              this.persistPartial(
                messageId,
                displayedText,
                reasoning,
                this.payloadMeta(runState, messageId),
              )
              lastPersist = now
            }
          } else if (ev.type === 'usage') {
            usage = {
              tokensIn: ev.tokensIn,
              tokensOut: ev.tokensOut,
              cachedIn: ev.cachedIn ?? 0,
              estimated: ev.estimated,
            }
          } else if (ev.type === 'tool-call') {
            nativeCalls.push(ev.call)
          } else if (ev.type === 'error') {
            throw new StreamFrameError(ev.errorKey)
          }
        }
        // 降级重试的请求跑完了，说明该模型确实不认 tools，后续不再声明
        if (toolsDegraded) this.nativeToolsUnsupported.add(toolsKey)
        break
      } catch (err) {
        if (controller.signal.aborted) {
          if (text.trim().length > 0 || reasoning.trim().length > 0) ensureCreated()
          this.markAborted(
            room.id,
            messageId,
            text,
            reasoning,
            budgetAbortBilling(),
            this.payloadMeta(runState, messageId),
          )
          if (budgetHitReason) {
            this.reportBudgetHit(room.id, readBudget(this.repos, room), budgetHitReason, 'stream')
          }
          return 'aborted'
        }
        // 端点直接拒绝 tools、且本轮还没有任何产出：去掉声明原地重发一次，
        // 由文本围栏协议兜底，不让"不支持 tool_calls"直接毁掉整轮发言
        if (
          attempt === 0 &&
          sendingTools !== null &&
          text.length === 0 &&
          reasoning.length === 0 &&
          nativeCalls.length === 0 &&
          isToolsUnsupportedError(err)
        ) {
          withNativeTools = false
          toolsDegraded = true
          continue
        }
        // 原生工具回填的续答轮对端点形态很敏感：assistant(tool_calls)+tool 消息
        // 有的端点会整轮拒收（表现为正文一个字没出就失败，前端像"说完工具就停了"）。
        // 去掉 tool 消息重发时，把同一批结果补回 system 资料块，避免模型失去依据。
        if (
          !nativeContextDropped &&
          nativeExchange !== null &&
          text.length === 0 &&
          reasoning.length === 0 &&
          nativeCalls.length === 0
        ) {
          nativeContextDropped = true
          const dropped = chatMessages.filter(
            (m) => m.role !== 'tool' && !(m.role === 'assistant' && m.toolCalls?.length),
          )
          const systemIndex = dropped.findIndex((m) => m.role === 'system')
          requestMessages = nativeResultsFallback
            ? dropped.map((m, index) =>
                index === systemIndex
                  ? {
                      ...m,
                      content:
                        typeof m.content === 'string'
                          ? `${m.content}\n\n${nativeResultsFallback}`
                          : [
                              ...m.content,
                              { type: 'text' as const, text: nativeResultsFallback },
                            ],
                    }
                  : m,
              )
            : dropped
          if (nativeResultsFallback && systemIndex < 0) {
            requestMessages = [
              { role: 'system', content: nativeResultsFallback },
              ...requestMessages,
            ]
          }
          console.warn(
            `[zebby-server] 分身「${target.persona.name}」的续答轮被端点拒绝（${
              err instanceof StreamFrameError || err instanceof GatewayError
                ? err.errorKey
                : String(err)
            }），改用不含工具回填的上下文重试（${target.config.modelName}）`,
          )
          continue
        }
        const key =
          err instanceof StreamFrameError
            ? err.errorKey
            : err instanceof GatewayError
              ? err.errorKey
              : 'model.upstream_error'
        // 以前失败只落一条空消息、原因不上日志，前端看起来就是「莫名停下」，据此补一条可回溯记录。
        // 上游响应体片段（GatewayError.upstreamDetail）是定位 400/422 的唯一线索，一并打出来。
        const upstream = err instanceof GatewayError ? err.upstreamDetail : undefined
        console.error(
          `[zebby-server] 分身「${target.persona.name}」发言失败（${target.config.modelName}，第 ${
            attempt + 1
          } 次请求）：${key}${
            err instanceof GatewayError && err.status ? ` (HTTP ${err.status})` : ''
          }${upstream ? `｜上游明细：${upstream}` : ''}`,
        )
        if (text.trim().length > 0 || reasoning.trim().length > 0) ensureCreated()
        this.markFailed(
          room.id,
          messageId,
          key,
          text,
          reasoning,
          this.payloadMeta(runState, messageId),
        )
        return 'failed'
      }
    }

    // 部分适配器在中止时静默结束生成器，这里统一按中止收口
    if (controller.signal.aborted) {
      if (text.trim().length > 0 || reasoning.trim().length > 0) ensureCreated()
      this.markAborted(
        room.id,
        messageId,
        text,
        reasoning,
        budgetAbortBilling(),
        this.payloadMeta(runState, messageId),
      )
      if (budgetHitReason) {
        this.reportBudgetHit(room.id, readBudget(this.repos, room), budgetHitReason, 'stream')
      }
      return 'aborted'
    }

    // 终态：先从正文末尾剥离工具请求，再处理会议职能动作块与引用块，顺序互不影响
    const toolExtraction = extractToolRequests(text, runState.maxToolCalls)
    let finalizedText = toolExtraction.text
    // 双路互斥：本轮拿到原生调用就以原生为准，围栏块只剥正文、不再执行；
    // 端点或模型不支持原生 FC 时，围栏路径保持原样兜底
    const nativeResolution =
      nativeTools && nativeCalls.length > 0
        ? resolveNativeToolCalls(nativeTools, nativeCalls, runState.maxToolCalls)
        : null
    const requests =
      nativeResolution && nativeResolution.requests.length > 0
        ? nativeResolution.requests
        : toolExtraction.requests
    // 工具块没有执行时必须给出可见说明：被输出上限截断、写在正文中间、
    // JSON 不合规、超过单轮上限都会让请求静默失效。以前只剥块不留话，
    // 界面表现为"它说了要做，然后没有然后"
    // 汇总轮与审阅轮本来就不受理工具，这里不再补说明，避免把记录混进汇总正文
    if (!hidden && !invokeOptions.summaryBlock) {
      const notes: string[] = []
      if (nativeResolution) {
        // 原生路径超限调用以前直接丢弃：模型会以为全部执行了，下一轮基于错误前提继续
        if (nativeResolution.dropped > 0) {
          notes.push(
            `（本轮有 ${nativeResolution.dropped} 个工具调用超过每轮上限 ${runState.maxToolCalls}，未执行；请拆成更少的调用或放到下一轮。）`,
          )
        }
      } else if (requests.length === 0) {
        const note = describeUnexecutedToolBlocks(toolExtraction)
        if (note) notes.push(note)
      }
      if (notes.length > 0) {
        const note = notes.join('\n\n')
        finalizedText =
          finalizedText.trim().length > 0 ? `${finalizedText}\n\n${note}` : note
      }
    }
    // 会议房间按席位执行职能动作；自由房间只受理写作提案，其他职能块仍只剥离不执行。
    // 静默调用（审阅）不执行任何职能动作，只保留清洗后的文本。
    if (!hidden) {
      // 动作块是否出现要在剥离前判定：兜底决策卡只针对"只写了正文"的回合
      runState.hadFacBlock = /```\s*zebby[-\u2010-\u2015\u2212\uFF0D]?fac/i.test(finalizedText)
      const seat = this.repos.roomMembers
        .listByRoom(room.id)
        .find((m) => m.personaId === target.persona.id)
      finalizedText = await this.meetingActions.apply(
        room,
        messageId,
        { personaId: target.persona.id, seatRole: seat?.seatRole ?? null },
        finalizedText,
        {
          // 点名只收集，由讨论循环在下一位开跑前串行消费
          onCallOn: (persona, config, task) =>
            runState.pendingCallOns.push({ persona, config, task }),
          // 主持人 ask_user：把决策题存进 runState，讨论循环据此暂停
          onAskUser: (q) => {
            runState.pendingAskUser = q
          },
          // 主持人建议收尾：只改状态机输入，不在这里裁决
          onProposeClose: () => {
            runState.proposedClose = true
          },
          // 主持人记录假设：按场累积，阶段收口时一并请真人确认
          onAssumption: (assumption) => {
            runState.assumptions.push(assumption)
          },
          // 至少一个职能动作被执行：本轮不算空转
          onApplied: () => {
            runState.hadLegalAction = true
          },
        },
      )
    }
    // 厂商控制标记族（<|channel|>、<|DSML|...、<function_call>、[TOOL_CALL] 等）
    // 两轨都兜底截断，防止工具调用标记或思考频道原文被当正文整条上墙
    finalizedText = cutControlMarkers(finalizedText)

    if (room.mode === 'free') {
      // 静默判定必须在任何前缀剥离之前：标记本身就是方括号形态。
      // 自由模式下手动点名与自动接龙一视同仁：整段静默、清洗后无有效内容、
      // 或只剩从"对话脚本"残料里剥出的真人原话，都按静默收口不上墙。
      // 但已上墙的气泡不撤回：既然前端已经渲染过，就保留已展示的正文，
      // 否则会在 created 之后再收到 removed，表现为"闪一下没了"。
      const keepDisplayed = (): string | null =>
        createdEmitted && displayedText.length > 0 ? displayedText : null
      if (isChainSilence(finalizedText)) {
        const keep = keepDisplayed()
        if (keep === null) {
          // 正文全被工具块占满：隐藏本条但工具照常执行，由结果驱动续答
          if (requests.length > 0) {
            return this.continueToolsWithoutProse(
              room,
              target,
              messageId,
              controller,
              autoChain,
              invokeOptions,
              runState,
              usage,
              requests,
              text,
              reasoning,
            )
          }
          return this.settleSilence(room, messageId, target, usage)
        }
        finalizedText = keep
      } else {
        const sanitized = sanitizePersonaOutput(finalizedText, {
          personaName: target.persona.name,
          speakerNames: speakerNameList,
        })
        const latestHuman = this.latestDoneHumanText(room.id, triggerTs)
        const onlyEchoedHuman =
          sanitized.tainted &&
          sanitized.text.length > 0 &&
          latestHuman !== null &&
          sanitized.text === latestHuman
        if (!hasSpokenSubstance(sanitized.text) || onlyEchoedHuman) {
          const keep = keepDisplayed()
          if (keep === null) {
            // 正文全被工具块占满：隐藏本条但工具照常执行，由结果驱动续答
            if (requests.length > 0) {
              return this.continueToolsWithoutProse(
                room,
                target,
                messageId,
                controller,
                autoChain,
                invokeOptions,
                runState,
                usage,
                requests,
                text,
                reasoning,
              )
            }
            return this.settleSilence(room, messageId, target, usage)
          }
          finalizedText = keep
        } else {
          finalizedText = sanitized.text
        }
      }
    } else {
      // 会议轨历史以「[id] 名字：正文」书写，弱模型可能把自己的前缀抄进输出，落库前剥除
      finalizedText = stripRepeatedSpeakerPrefix(finalizedText, target.persona.name)
    }
    // 流式期已展示的内容里可能含动作块原文（fac 围栏不在 cutToolFence 内），
    // 比较与兜底一律以围栏之前的正文为准，避免把动作块写回历史。
    const facAt = displayedText.search(/```\s*zebby[-\u2010-\u2015\u2212\uFF0D]?fac/i)
    const displayedProse = facAt >= 0 ? displayedText.slice(0, facAt).trimEnd() : displayedText
    // 已上墙的正文只增不减（两轨一致）：终审若把截断点回退到已展示内容之前，
    // 以前端已显示的文本为准，否则 message.done 会用更短的正文覆盖气泡，
    // 表现为"闪一下缩水"；会议轨还会因此被判成空响应而整条撤回。
    if (
      createdEmitted &&
      displayedProse.length > 0 &&
      !finalizedText.startsWith(displayedProse)
    ) {
      finalizedText = displayedProse
    }
    // 流式期可能已露出围栏开头（裸 ``` 或 ```z…）：本轮有工具请求时终审去掉残片
    if (requests.length > 0) {
      finalizedText = cutToolFence(finalizedText).trimEnd()
    }
    const { text: canonicalText, refs, refsOmitted } = this.resolveRefs(room.id, finalizedText)
    runState.finalText = canonicalText
    // 纯调度回合：主持人只发动作块、没有正文时不留空白气泡，
    // 载荷标记 facilitation，前端渲染为单行动作条
    const facilitation =
      !freeMode &&
      canonicalText.trim().length === 0 &&
      runState.pendingCallOns.length > 0
    // 会议轨空响应且没有可执行动作：直接静默收口，不创建空气泡。
    // 重试空响应只会再烧一次输入，因此一次即止（比"连续两次"更严格）。
    const unknownOnly =
      requests.length > 0 && requests.every((r) => r.server === NATIVE_UNKNOWN_SERVER)
    // 已上墙的正文不能因为终审判空就被撤回：会议轨把它保留成半截正文（照常记账）
    const preservedProse =
      createdEmitted && displayedProse.length > 0
        ? { text: displayedProse, reasoning, meta: this.payloadMeta(runState, messageId) }
        : null
    const emptyMeetingTurn =
      !freeMode &&
      canonicalText.trim().length === 0 &&
      !facilitation &&
      runState.pendingAskUser === null &&
      (requests.length === 0 || unknownOnly)
    if (emptyMeetingTurn) {
      // 原生工具名不存在且没有正文：先收掉空气泡，再交给续跑流程纠正或中止，
      // 保证界面上不会出现一条空白发言
      if (unknownOnly) {
        this.settleSilence(room, messageId, target, usage, preservedProse)
        return this.continueWithTools(
          room,
          target,
          messageId,
          controller,
          autoChain,
          invokeOptions,
          runState,
          requests,
          finalizedText,
          messageId,
          reasoning,
        )
      }
      this.repos.eventLogs.append({
        roomId: room.id,
        kind: 'meeting_empty_turn',
        payload: {
          personaId: target.persona.id,
          messageId,
          unknownToolRetried: runState.unknownToolRetried,
        },
      })
      return this.settleSilence(room, messageId, target, usage, preservedProse)
    }
    // 会议轨走到这里通常流式期已 created；自由轨若 created 过则无需补，
    // 未 created 的"迟到正文"在落库后再广播，保证 created 载荷就是最终文本
    if (!freeMode && !facilitation) ensureCreated()

    const tokensIn = usage?.tokensIn ?? 0
    const tokensOut = usage?.tokensOut ?? 0
    const cachedInTokens = usage?.cachedIn ?? 0
    const costEstimated = usage?.estimated ?? true
    const cost =
      (tokensIn / 1_000_000) * target.config.priceInputPerMtok +
      (tokensOut / 1_000_000) * target.config.priceOutputPerMtok

    // 缓存命中埋点：厂商已解析但此前未落库的数据，先量后改
    if (cachedInTokens > 0) {
      const rate = tokensIn > 0 ? (cachedInTokens / tokensIn) * 100 : 0
      console.info(
        `[zebby-server] prompt 缓存命中：${cachedInTokens}/${tokensIn} (${rate.toFixed(1)}%) model=${target.config.modelName} message=${messageId}`,
      )
    }

    // 调度条的展示文案：点名本身没有正文，把本轮点到的分身列出来供人回看
    const facilitationText = facilitation
      ? runState.pendingCallOns.map((c) => c.persona.name).join('、')
      : ''

    let finalPayloadJson =
      refs.length > 0
        ? JSON.stringify({
            type: 'quote',
            text: canonicalText,
            refs,
            ...(refsOmitted > 0 ? { refsOmitted } : {}),
            ...(reasoning.length > 0 ? { reasoning } : {}),
            invokeId: runState.invokeId,
            seq: this.payloadMeta(runState, messageId).seq,
          })
        : facilitation
          ? JSON.stringify({
              type: 'text',
              text: facilitationText,
              kind: 'facilitation',
              invokeId: runState.invokeId,
              seq: this.payloadMeta(runState, messageId).seq,
            })
          : buildPayloadJson(canonicalText, reasoning, this.payloadMeta(runState, messageId))
    // 汇总帖的原帖索引必须在落库终稿里保留，否则用时更新会把它覆盖掉
    if (invokeOptions.summaryOf?.length && !facilitation) {
      try {
        const payload = JSON.parse(finalPayloadJson) as Record<string, unknown>
        if (payload.type === 'text') {
          payload.summaryOf = invokeOptions.summaryOf
          finalPayloadJson = JSON.stringify(payload)
        }
      } catch {
        // 载荷异常时保持原样，不影响正文上墙
      }
    }

    if (refs.length > 0) {
      this.repos.messages.setPayloadWithRefs(
        messageId,
        finalPayloadJson,
        canonicalText,
        refs.map((r) => ({ refMessageId: r.messageId, excerpt: r.excerpt })),
      )
    } else {
      this.repos.messages.persistContent(
        messageId,
        finalPayloadJson,
        facilitation ? facilitationText : canonicalText,
      )
    }
    // 记下本次受理最近一条真正上墙的消息：静默轮的工具记录挂到它上面
    runState.lastVisibleMessageId = messageId
    // 自由轨"迟到正文"：流式期闸门一直没放行（如末词悬在名字形态），
    // 终审确定要上墙，落库后再广播 created，载荷已是最终文本，无空泡闪烁
    if (!createdEmitted && !facilitation) ensureCreated()
    this.repos.messages.finish(messageId, {
      status: 'done',
      tokensIn,
      tokensOut,
      cachedInTokens,
      cost,
      costEstimated,
    })
    // 调度条需要载荷里的 kind，done 事件只改文本，先补一条完整消息快照
    if (!hidden && facilitation) {
      const row = this.repos.messages.get(messageId)
      if (row) sink.emit('message.updated', { message: toMessageDto(row) })
    }
    if (!hidden) {
      sink.emit('message.done', {
        messageId,
        tokensIn,
        tokensOut,
        cost,
        costEstimated,
        text: facilitation ? facilitationText : canonicalText,
        ...(refs.length > 0 ? { refs } : {}),
        ...(refsOmitted > 0 ? { refsOmitted } : {}),
      })
    }

    // 厂商 usage 落账后的最终裁定（T-05）：粗估没拦住但实际冲顶，同样广播+审计
    const settled = readBudget(this.repos, room)
    const settledHit = budgetAlreadyExceeded(settled)
    if (settledHit) {
      this.reportBudgetHit(room.id, settled, settledHit, 'final_settle')
      // 预算已触顶：工具不执行，只落一条 skipped 记录供追溯
      if (requests.length > 0) {
        this.recordSkippedTools(
          room,
          target,
          runState.lastVisibleMessageId ?? messageId,
          runState,
          requests,
          hidden,
        )
      }
      return 'spoken'
    }
    // 第一轮正文已上墙后再执行工具，结果作为不可信资料驱动续答
    return this.continueWithTools(
      room,
      target,
      messageId,
      controller,
      autoChain,
      invokeOptions,
      runState,
      requests,
      finalizedText,
      messageId,
      reasoning,
    )
  }

  /**
   * 执行本轮工具请求并驱动续答：
   * 第一轮正文已 done → 工具记录消息上墙（running→终态）→ 结果注入 → 第二轮新消息。
   * 中止、超过轮数上限、没有任何结果时不续跑。
   */
  private async continueWithTools(
    room: RoomRow,
    target: InvokeTarget,
    parentMessageId: string,
    controller: AbortController,
    autoChain: boolean,
    invokeOptions: RunInvokeOptions,
    runState: InvokeRunState,
    requests: ToolRequest[],
    /** 发起调用的那一轮正文：原生回填时作为 assistant 消息内容 */
    assistantText: string,
    /** 发起调用的那一轮消息 id：回填时替代历史窗口里的同一条消息 */
    assistantMessageId: string,
    /** 发起调用的那一轮思考内容：思考模式端点要求回填，否则续答轮会被 400 拒收 */
    assistantReasoning: string,
  ): Promise<RunOutcome> {
    if (invokeOptions.silent) return 'spoken'
    if (!this.toolRunner || requests.length === 0) return 'spoken'
    // 房间总开关关闭：即便模型回显了动作块也不触达外部工具
    if (parseRoomSettingsJson(room.settingsJson).toolsEnabled === false) return 'spoken'
    if (controller.signal.aborted) return 'spoken'
    // 计划级预算已耗尽：工具一律不再执行
    if (runState.planBudget?.exhausted) return 'spoken'
    // 0 表示本次受理禁用工具（汇总/审阅/规划），不存在软上限宽限
    if (runState.maxToolRounds <= 0) return 'spoken'
    // 原生工具名不存在（如把 zebby-fac 当函数名传）：首次回填明确纠正，
    // 只给一次纠正机会；再次出现直接结束本轮，避免连续空转烧 token。
    const unknownTools = requests.filter((r) => r.server === NATIVE_UNKNOWN_SERVER)
    if (unknownTools.length > 0) {
      if (runState.unknownToolRetried) {
        this.repos.eventLogs.append({
          roomId: room.id,
          kind: 'tool_unknown_aborted',
          payload: {
            personaId: target.persona.id,
            messageId: parentMessageId,
            tools: unknownTools.map((r) => r.tool),
          },
        })
        return 'silenced'
      }
      runState.unknownToolRetried = true
      const names = [...new Set(unknownTools.map((r) => r.tool))].join('、')
      this.repos.eventLogs.append({
        roomId: room.id,
        kind: 'tool_unknown_corrected',
        payload: { personaId: target.persona.id, messageId: parentMessageId, tools: names },
      })
      if (controller.signal.aborted) return 'spoken'
      // 不把不存在的工具交给执行器：直接回填明确纠正，再给模型一次改用文本块的机会
      const nextSeq = this.takeMessageSeq(runState)
      const next = this.repos.messages.create({
        roomId: room.id,
        senderKind: 'persona',
        senderId: target.persona.id,
        personaId: target.persona.id,
        modelConfigId: target.config.id,
        type: invokeOptions.quiet === true ? 'status' : 'text',
        status: 'streaming',
        payloadJson: JSON.stringify({
          type: 'text',
          text: '',
          invokeId: runState.invokeId,
          seq: nextSeq,
        }),
      })
      runState.messageIds.push(next.id)
      runState.seqByMessageId.set(next.id, nextSeq)
      return this.runOne(
        room,
        target,
        next.id,
        controller,
        Date.now(),
        autoChain,
        {
          ...invokeOptions,
          toolResultsBlock: `【工具调用不存在】工具 ${names} 不是可用的原生函数。要执行会议动作，请在正文末尾输出 \`\`\`zebby-fac 文本块，不要把它们当作原生函数调用。`,
          nativeResultsFallback: null,
          toolsExhausted: false,
        },
        runState,
      )
    }
    if (this.toolRoundsLeft(runState) <= 0) {
      // 软上限：常规轮数刚用完时，模型已经过一轮明确的「继续/收口」判断，
      // 这里的请求就是它选择继续的结果；只放行一次宽限轮，之后彻底收口。
      if (this.toolGraceUsed(runState)) return 'spoken'
      if (runState.planBudget) runState.planBudget.graceUsed = true
      else runState.graceUsed = true
    }

    const sink = this.hub.sinkFor(room.id)
    const hidden = invokeOptions.quiet === true
    const round = runState.toolRound + 1
    const seq = this.takeMessageSeq(runState)
    const roundInjectBudget = toolRoundInjectBudget(target.config)
    const toolContext = {
      room,
      personaId: target.persona.id,
      messageId: parentMessageId,
      turnId: runState.turnId,
      configAccess: invokeOptions.configAccess,
      roundInjectBudget,
      delegate: (name: string, task: string) =>
        this.delegateTask(room, target.persona.id, name, task, runState.delegationDepth),
    }
    const prepared = this.toolRunner.prepare(target.persona, requests, 'running', toolContext)
    const message = this.createToolMessage(
      room,
      target,
      parentMessageId,
      runState.invokeId,
      round,
      prepared.map((item) => item.record),
      'streaming',
      seq,
      hidden,
    )
    if (!hidden) sink.emit('message.created', { message: toMessageDto(message) })

    const result = await this.toolRunner.execute(
      prepared,
      controller.signal,
      (calls) => {
        const updated = this.repos.messages.finish(message.id, {
          status: 'streaming',
          payloadJson: toolPayloadJson(round, runState.invokeId, parentMessageId, calls, undefined, seq, hidden),
        })
        if (updated && !hidden) sink.emit('message.updated', { message: toMessageDto(updated) })
      },
      toolContext,
    )

    // 成功、失败、中止都在这里收口；进程重启由启动复位兜底
    const finished = this.repos.messages.finish(message.id, {
      status: 'done',
      payloadJson: toolPayloadJson(
        round,
        runState.invokeId,
        parentMessageId,
        result.records,
        result.artifacts,
        seq,
        hidden,
      ),
    })
    if (finished && !hidden) sink.emit('message.updated', { message: toMessageDto(finished) })

    runState.toolRound = round
    // 计划内跨步骤累计：每一步都从同一份总预算里扣
    if (runState.planBudget) runState.planBudget.usedToolRounds += 1
    // 原生路径：把这一轮交换存给续答轮，按协议回填 assistant(tool_calls) + tool 结果。
    // 文本围栏路径的请求没有 id，不走原生回填，继续用 system 资料块注入。
    const nativeExchangeReady = requests.every(
      (request, index) => request.id && result.records[index],
    )
    if (nativeExchangeReady) {
      // 原生回填与文本围栏注入共用同一套截断口径，避免绕过注入上限
      const nativeTexts = capResultTexts(
        requests.map((_request, index) => {
          const record = result.records[index]!
          return record.status === 'ok' ? (record.resultText ?? '') : failureText(record)
        }),
        roundInjectBudget,
      )
      runState.nativeExchange = {
        assistantMessageId,
        assistantText,
        assistantReasoning: assistantReasoning.trim().length > 0 ? assistantReasoning : undefined,
        calls: requests.map((request) => ({
          id: request.id!,
          // 回填必须用模型当初调用的函数名，不能用还原后的宿主工具名
          name: request.nativeName ?? request.tool,
          arguments: JSON.stringify(request.arguments),
        })),
        results: requests.map((request, index) => ({
          callId: request.id!,
          name: request.nativeName ?? request.tool,
          text: nativeTexts[index]!,
        })),
      }
    }
    if (controller.signal.aborted) return 'spoken'
    if (!result.injection) return 'spoken'

    // 续答：新一轮独立消息；工具结果只作为本轮不可信资料，不写入历史
    // 同一 invoke 的续答沿用任务锚点与递增序号，前端据此与工具轮聚合成一张卡
    const nextSeq = this.takeMessageSeq(runState)
    const next = this.repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: target.persona.id,
      personaId: target.persona.id,
      modelConfigId: target.config.id,
      type: invokeOptions.quiet === true ? 'status' : 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({
        type: 'text',
        text: '',
        invokeId: runState.invokeId,
        seq: nextSeq,
      }),
    })
    runState.messageIds.push(next.id)
    runState.seqByMessageId.set(next.id, nextSeq)
    return this.runOne(
      room,
      target,
      next.id,
      controller,
      Date.now(),
      autoChain,
      {
        mentioned: invokeOptions.mentioned,
        // 原生回填已经按协议带上了结果，不再重复拼进 system 资料块
        toolResultsBlock: nativeExchangeReady ? null : result.injection,
        nativeResultsFallback: nativeExchangeReady ? result.injection : undefined,
        // 宽限轮已用掉：强制收口，禁止再调工具
        toolsExhausted: this.toolGraceUsed(runState),
        // 常规轮数刚用完：先给模型一次「继续/收口」判断，工具暂不撤
        toolBudgetDecision: !this.toolGraceUsed(runState) && this.toolRoundsLeft(runState) <= 0,
        configAccess: invokeOptions.configAccess,
        taskContext: invokeOptions.taskContext,
        quiet: invokeOptions.quiet,
        toolRoundsRemaining: runState.planBudget
          ? Math.max(0, runState.planBudget.maxToolRounds - runState.planBudget.usedToolRounds)
          : undefined,
        // 计划步骤的约束要贯穿工具续答，否则续答会当成独立一轮重新铺开
        chatPlanStep: invokeOptions.chatPlanStep,
      },
      runState,
    )
  }

  /**
   * 本轮正文没有可上墙内容、只剩工具请求时：
   * 先按静默记账隐藏本条，再继续执行工具，避免"调了工具却没有下文"。
   */
  private async continueToolsWithoutProse(
    room: RoomRow,
    target: InvokeTarget,
    messageId: string,
    controller: AbortController,
    autoChain: boolean,
    invokeOptions: RunInvokeOptions,
    runState: InvokeRunState,
    usage: RunningUsage | null,
    requests: ToolRequest[],
    /** 本轮原始输出：原生回填时作为 assistant 消息内容（可能为空） */
    assistantText: string,
    /** 本轮思考内容：思考模式端点要求随工具调用一起回填 */
    assistantReasoning: string,
  ): Promise<RunOutcome> {
    this.settleSilence(room, messageId, target, usage)
    const settled = readBudget(this.repos, room)
    const settledHit = budgetAlreadyExceeded(settled)
    if (settledHit) {
      this.recordSkippedTools(
        room,
        target,
        runState.lastVisibleMessageId ?? messageId,
        runState,
        requests,
        invokeOptions.silent === true || invokeOptions.quiet === true,
      )
      return 'silenced'
    }
    // 工具记录挂到本轮上一条真正上墙的消息，保持整条调用链在同一个气泡里；
    // 连续多轮静默时 messageIds 末尾都是被隐藏的消息，不能按位置取
    const parentId = runState.lastVisibleMessageId ?? messageId
    return this.continueWithTools(
      room,
      target,
      parentId,
      controller,
      autoChain,
      invokeOptions,
      runState,
      requests,
      assistantText,
      messageId,
      assistantReasoning,
    )
  }

  /** 预算已触顶：工具不执行，只落一条跳过记录供追溯 */
  private recordSkippedTools(
    room: RoomRow,
    target: InvokeTarget,
    parentMessageId: string,
    runState: InvokeRunState,
    requests: ToolRequest[],
    /** 计划中间步骤与静默调用：记录照落，但不推给前端 */
    hidden = false,
  ): void {
    if (!this.toolRunner || requests.length === 0) return
    if (this.toolRoundsLeft(runState) <= 0) return
    const round = runState.toolRound + 1
    const prepared = this.toolRunner.prepare(target.persona, requests, 'skipped', {
      room,
      personaId: target.persona.id,
    })
    const seq = this.takeMessageSeq(runState)
    const message = this.createToolMessage(
      room,
      target,
      parentMessageId,
      runState.invokeId,
      round,
      prepared.map((item) => item.record),
      'done',
      seq,
      hidden,
    )
    if (!hidden) {
      this.hub.sinkFor(room.id).emit('message.created', { message: toMessageDto(message) })
    }
  }

  /** 工具记录消息：挂在发起它的分身名下，但不计入后续对话历史 */
  private createToolMessage(
    room: RoomRow,
    target: InvokeTarget,
    parentMessageId: string,
    invokeId: string,
    round: number,
    calls: ToolCallRecord[],
    status: 'streaming' | 'done',
    seq: number,
    hidden: boolean,
  ): MessageRow {
    return this.repos.messages.create({
      roomId: room.id,
      senderKind: 'system',
      senderId: null,
      personaId: target.persona.id,
      modelConfigId: null,
      type: 'tool',
      status,
      payloadJson: toolPayloadJson(round, invokeId, parentMessageId, calls, undefined, seq, hidden),
      searchText: null,
    })
  }

  /**
   * 静默收口：消息转 status 记账行（token 照常计费，但不进时间线与
   * 后续上下文），并广播 removed 让前端摘掉气泡。
   *
   * 例外：preserved 非空表示这一条已经上墙过正文。此时保留半截正文落成
   * 正常消息（照常记账），只收口不摘泡，避免"回复到一半突然消失"。
   */
  private settleSilence(
    room: RoomRow,
    messageId: string,
    target: InvokeTarget,
    usage: RunningUsage | null,
    preserved: { text: string; reasoning: string; meta: PayloadTaskMeta } | null = null,
  ): RunOutcome {
    const tokensIn = usage?.tokensIn ?? 0
    const tokensOut = usage?.tokensOut ?? 0
    const cachedInTokens = usage?.cachedIn ?? 0
    const costEstimated = usage?.estimated ?? true
    const cost =
      (tokensIn / 1_000_000) * target.config.priceInputPerMtok +
      (tokensOut / 1_000_000) * target.config.priceOutputPerMtok
    const keptText = preserved && preserved.text.trim().length > 0 ? preserved.text : null
    if (keptText !== null) {
      this.repos.messages.persistContent(
        messageId,
        buildPayloadJson(keptText, preserved!.reasoning, preserved!.meta),
        keptText,
      )
      this.repos.messages.finish(messageId, {
        status: 'done',
        tokensIn,
        tokensOut,
        cachedInTokens,
        cost,
        costEstimated,
      })
      this.hub.sinkFor(room.id).emit('message.done', {
        messageId,
        tokensIn,
        tokensOut,
        cost,
        costEstimated,
        text: keptText,
      })
      const kept = readBudget(this.repos, room)
      const keptHit = budgetAlreadyExceeded(kept)
      if (keptHit) this.reportBudgetHit(room.id, kept, keptHit, 'final_settle')
      return 'silenced'
    }
    this.repos.messages.finish(messageId, {
      type: 'status',
      status: 'done',
      tokensIn,
      tokensOut,
      cachedInTokens,
      cost,
      costEstimated,
    })
    this.hub.sinkFor(room.id).emit('message.removed', { messageId })
    const settled = readBudget(this.repos, room)
    const settledHit = budgetAlreadyExceeded(settled)
    if (settledHit) this.reportBudgetHit(room.id, settled, settledHit, 'final_settle')
    return 'silenced'
  }

  /** 房间内全部可能出现在历史行里的说话人名字：真人席位展示名 + 在席分身名 */
  private collectSpeakerNames(roomId: string): string[] {
    const names: string[] = []
    for (const member of this.repos.roomMembers.listByRoom(roomId)) {
      names.push(member.displayName)
      if (member.personaId) {
        const persona = this.repos.personas.get(member.personaId)
        if (persona) names.push(persona.name)
      }
    }
    return names
  }

  /** triggerTs 之前最近一条真人已完成发言的正文（用于复读残料判定）；无则 null */
  private latestDoneHumanText(roomId: string, triggerTs: number): string | null {
    const found = this.repos.messages
      .listLatest(roomId, 20)
      .find(
        (m) =>
          m.status === 'done' &&
          m.senderKind === 'human' &&
          m.createdAt.getTime() <= triggerTs,
      )
    if (!found) return null
    const text = payloadPlainText(found.payloadJson).trim()
    return text.length > 0 ? text : null
  }

  /** 预算触顶统一出口：WS 广播 budget 事件 + budget_hit 审计落账 */
  private reportBudgetHit(
    roomId: string,
    budget: ReturnType<typeof readBudget>,
    reason: BudgetLimitKind,
    stage: 'pre_invoke' | 'stream' | 'final_settle',
  ): void {
    this.hub.sinkFor(roomId).emit('budget', {
      usedTokens: budget.usedTokens,
      limitTokens: budget.limitTokens,
      usedCost: budget.usedCost,
      limitCost: budget.limitCost,
      hit: true,
      reason,
    })
    this.repos.eventLogs.append({
      roomId,
      kind: 'budget_hit',
      at: new Date(),
      payload: { reason, stage, ...budget },
    })
  }

  /**
   * 解析正文末尾的结构化引用块并逐条验真：
   * 消息必须存在、属同房间、已 done 且为人/分身发言；摘录由服务端从原文重取。
   * 任何一条不合法都整条丢弃（不回显模型给的摘录），全部非法则降级为纯文本。
   */
  private resolveRefs(
    roomId: string,
    rawText: string,
  ): {
    text: string
    refs: Array<{ kind: 'human'; messageId: string; excerpt: string }>
    refsOmitted: number
  } {
    const parsed = parseTrailingRefBlock(rawText)
    if (!parsed) return { text: rawText, refs: [], refsOmitted: 0 }

    const seen = new Set<string>()
    const refs: Array<{ kind: 'human'; messageId: string; excerpt: string }> = []
    let refsOmitted = 0
    for (const item of parsed.items) {
      if (seen.has(item.messageId)) continue
      seen.add(item.messageId)
      const source = this.repos.messages.get(item.messageId)
      if (
        !source ||
        source.roomId !== roomId ||
        source.status !== 'done' ||
        (source.senderKind !== 'human' && source.senderKind !== 'persona')
      ) {
        continue
      }
      if (refs.length >= MAX_AI_REFS) {
        refsOmitted += 1
        continue
      }
      refs.push({
        kind: 'human',
        messageId: source.id,
        excerpt: payloadExcerpt(source.payloadJson),
      })
    }
    return { text: parsed.text.trim(), refs, refsOmitted }
  }

  /**
   * 半截正文落盘：无论成功、失败还是中止，控制标记都不进入载荷。
   * 否则断线重连或失败留档会把模型原始调用标记当成正文展示。
   */
  private persistPartial(
    messageId: string,
    text: string,
    reasoning: string,
    meta: PayloadTaskMeta,
  ): void {
    const safeText = cutControlMarkers(text)
    this.repos.messages.persistContent(
      messageId,
      buildPayloadJson(safeText, reasoning, meta),
      safeText,
    )
  }

  /**
   * 真中止收口：保留半截（Q-04），aborted 不进入后续 AI 上下文。
   * 预算触顶中止时附带已实际产生的用量，一并落账供硬顶累计。
   */
  private markAborted(
    roomId: string,
    messageId: string,
    partial: string,
    reasoning: string,
    billing?: AbortBilling,
    meta: PayloadTaskMeta = {},
  ): void {
    if (partial.length > 0 || reasoning.length > 0) {
      this.persistPartial(messageId, partial, reasoning, meta)
    }
    this.repos.messages.finish(messageId, { status: 'aborted', ...billing })
    this.hub.sinkFor(roomId).emit('message.aborted', {
      messageId,
      partialKept: partial.length > 0,
    })
  }

  /** 失败收口：已流出的半截（含思考）同样留档，状态 failed */
  private markFailed(
    roomId: string,
    messageId: string,
    errorKey: string,
    partial = '',
    reasoning = '',
    meta: PayloadTaskMeta = {},
  ): void {
    if (partial.length > 0 || reasoning.length > 0) {
      this.persistPartial(messageId, partial, reasoning, meta)
    }
    this.repos.messages.finish(messageId, { status: 'failed' })
    this.hub.sinkFor(roomId).emit('message.failed', { messageId, errorKey })
  }
}
