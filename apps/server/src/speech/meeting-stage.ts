import {
  DEFAULT_OBJECTION_WINDOW_MS,
} from './decision.js'
import {
  meetingStageSchema,
  type MeetingStageResult,
} from '@zebby/shared'
import type {
  MessagePatch,
  ModelConfigRow,
  PersonaRow,
  Repositories,
  RoomRow,
} from '@zebby/db'
import {
  createProvider,
  estimateInputTokens,
  estimateTokens,
  type FetchLike,
  type SecretCipher,
} from '@zebby/model-gateway'
import { toMessageDto } from '../serializers.js'
import type { RoomHub } from '../ws/room-channel.js'
import { buildPersonaContext } from './context.js'
import { persistAiDocument } from '../domain/ai-write.js'
import type { EmbeddingService } from '../domain/embedding.js'

/** 阶段产物生成超时：收口是主链路的一步，但不能无限挂着 */
const STAGE_TIMEOUT_MS = 120_000
/** 单段讨论的阶段时长上限（从本次讨论开始计时）；到点由状态机强制收口 */
export const STAGE_ROUND_TIMEOUT_MS = 10 * 60_000
/** 阶段产物落盘目录 */
const STAGE_DIR = '会议纪要'

/** 代码侧状态机的阶段触发原因 */
export type MeetingStageTrigger =
  | 'round_limit'
  | 'timeout'
  | 'stalled'
  | 'facilitator_suggested'

export interface StagePointInput {
  /** 当前讨论轮次（从 1 起） */
  round: number
  maxRounds: number
  /** 本段讨论已进行的毫秒数 */
  elapsedMs: number
  /** 本段的阶段时长上限 */
  stageTimeoutMs: number
  /** 主持人没有点名、也没有可兜底的未发言成员 */
  queueEmpty: boolean
  /** 刚结束的这一轮实际产出的有效发言数 */
  roundSpokenCount: number
  /** 主持人本轮是否提议收尾（只是信号，不是决定） */
  facilitatorSuggestedClose: boolean
}

/**
 * 会议阶段状态机：模型只提供"建议收尾"信号，是否到达阶段点由这里裁决。
 * 优先级：轮次上限 > 超时 > 停滞 > 主持人建议且队列为空。
 */
export function evaluateStagePoint(input: StagePointInput): MeetingStageTrigger | null {
  if (input.round >= input.maxRounds) return 'round_limit'
  if (input.elapsedMs >= input.stageTimeoutMs) return 'timeout'
  if (input.queueEmpty || input.roundSpokenCount === 0) return 'stalled'
  if (input.facilitatorSuggestedClose) return 'facilitator_suggested'
  return null
}

const TRIGGER_LABEL: Record<MeetingStageTrigger, string> = {
  round_limit: '轮次已到上限',
  timeout: '本阶段讨论已超时',
  stalled: '讨论已停滞（没有新的发言人或没有新内容）',
  facilitator_suggested: '主持人建议收尾，且队列已空',
}

const STAGE_TASK_DIRECTIVE = [
  '【当前任务】本段讨论已到达阶段收口点，系统要求你现在基于上面的全部会议记录，产出本阶段的结构化结果。',
  '只输出一个 JSON 对象，不要 Markdown 围栏、不要解释、不要输出任何其他文字。JSON 形状严格如下：',
  '{"decisions":[{"title":"决议标题","detail":"一句话说明"}],"todos":[{"title":"待办标题","detail":"可执行描述","owner":"负责人"}],"openItems":[{"title":"未决项","detail":"卡在哪里"}],"assumptions":[{"text":"被当作前提的假设","basis":"依据"}],"emptyReasons":{"decisions":"为什么没有","todos":"为什么没有","openItems":"为什么没有","assumptions":"为什么没有"}}',
  '规则：',
  '1. 四个数组必须全部出现；没有内容就给空数组，并在 emptyReasons 对应键写明原因。',
  '2. 只能使用记录里出现过的事实；禁止补造，也不得把猜测写成决议。',
  '3. decisions 是已经达成的结论；todos 是需要后续执行的事项；openItems 是仍未解决、需要继续讨论的问题；assumptions 是未获确认但被当作前提的假设。',
  '4. 每条标题控制在 50 字以内；detail 只补充必要信息。',
].join('\n')

interface PickedSeat {
  persona: PersonaRow
  config: ModelConfigRow
  seatRole: string
}

/** 阶段产物：选席、生成、校验、落库、留痕 */
export class MeetingStageService {
  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly hub: RoomHub,
    private readonly fetchImpl?: FetchLike,
    /** 房间文档落盘根目录；为空时跳过文档落盘，只保留消息与看板 */
    private readonly filesDir?: string,
    /** 自动落盘后的工作区刷新回调；与会议写作共用 */
    private readonly onCommitted?: (room: RoomRow) => void,
    /** 向量检索：未配置时为空，检索退回关键词 */
    private readonly embedding?: EmbeddingService,
  ) {}

  /**
   * 在阶段点产出结构化结果。
   * 失败不抛出：记事件并投一条可见提示，避免把讨论循环带崩。
   */
  async produce(
    room: RoomRow,
    trigger: MeetingStageTrigger,
    opts: { round: number; assumptions?: Array<{ text: string; basis?: string }> } = { round: 0 },
  ): Promise<void> {
    const seat = this.pickSeat(room)
    if (!seat) {
      this.record(room.id, { ok: false, reason: 'no_seat', trigger })
      return
    }

    const triggerTs = Date.now()
    const retrievalVector = (await this.embedding?.queryForRoom(room, triggerTs)) ?? null
    const messages = [
      ...buildPersonaContext(this.repos, room, seat.persona, triggerTs, {
        retrievalVector,
        filesDir: this.filesDir,
      }),
      {
        role: 'system' as const,
        content: [
          STAGE_TASK_DIRECTIVE,
          `【触发原因】${TRIGGER_LABEL[trigger]}`,
          opts.assumptions && opts.assumptions.length > 0
            ? `【主持人已记录的假设】\n${opts.assumptions.map((a) => `- ${a.text}${a.basis ? `（依据：${a.basis}）` : ''}`).join('\n')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ]

    let apiKey: string | null = null
    if (seat.config.apiKeyEncrypted) apiKey = this.cipher.decrypt(seat.config.apiKeyEncrypted)
    const provider = createProvider(
      {
        protocol: seat.config.protocol,
        baseUrl: seat.config.baseUrl,
        modelName: seat.config.modelName,
        numCtx: seat.config.numCtx,
        ...(apiKey ? { apiKey } : {}),
      },
      this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    )

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), STAGE_TIMEOUT_MS)
    timer.unref?.()
    let raw = ''
    let usage: { tokensIn: number; tokensOut: number; cachedIn: number; estimated: boolean } | null =
      null
    let streamError: string | null = null
    try {
      for await (const ev of provider.streamChat(
        { model: seat.config.modelName, messages },
        controller.signal,
      )) {
        if (ev.type === 'chunk') {
          raw += ev.text
        } else if (ev.type === 'usage') {
          usage = {
            tokensIn: ev.tokensIn,
            tokensOut: ev.tokensOut,
            cachedIn: ev.cachedIn ?? 0,
            estimated: ev.estimated,
          }
        } else if (ev.type === 'error') {
          streamError = ev.errorKey
        }
      }
    } catch (err) {
      streamError = err instanceof Error ? err.message : String(err)
    } finally {
      clearTimeout(timer)
    }

    const parsed = streamError ? null : this.parseResult(raw)
    if (!parsed) {
      const reason = streamError ?? 'invalid_json'
      this.record(room.id, { ok: false, reason, trigger })
      this.postNotice(room, seat, reason, this.billing(seat.config, messages, raw, usage))
      return
    }

    this.persist(
      room,
      seat,
      trigger,
      opts.round,
      parsed,
      this.billing(seat.config, messages, raw, usage),
      opts.assumptions ?? [],
    )
  }

  private pickSeat(room: RoomRow): PickedSeat | null {
    const seats = this.repos.roomMembers
      .listByRoom(room.id)
      .filter((m) => m.memberKind === 'persona' && m.personaId !== null)
    for (const role of ['draftsperson', 'clerk', 'facilitator']) {
      const seat = seats.find((m) => m.seatRole === role)
      if (!seat?.personaId) continue
      const persona = this.repos.personas.get(seat.personaId)
      if (!persona) continue
      const config = this.repos.modelConfigs.get(persona.modelConfigId)
      if (!config || !config.enabled) continue
      return { persona, config, seatRole: role }
    }
    return null
  }

  /** 从模型输出里截取最外层 JSON 对象，容忍围栏与前后废话 */
  private parseResult(raw: string): MeetingStageResult | null {
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
    const candidate = fence ? fence[1]! : raw
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start === -1 || end <= start) return null
    try {
      const parsed = meetingStageSchema.safeParse(JSON.parse(candidate.slice(start, end + 1)))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  private billing(
    config: ModelConfigRow,
    messages: Parameters<typeof estimateInputTokens>[0],
    raw: string,
    usage: { tokensIn: number; tokensOut: number; cachedIn: number; estimated: boolean } | null,
  ): MessagePatch {
    const tokensIn = usage?.tokensIn ?? estimateInputTokens(messages)
    const tokensOut = usage?.tokensOut ?? estimateTokens(raw)
    const cost =
      (tokensIn / 1_000_000) * config.priceInputPerMtok +
      (tokensOut / 1_000_000) * config.priceOutputPerMtok
    return {
      tokensIn,
      tokensOut,
      cachedInTokens: usage?.cachedIn ?? 0,
      cost,
      costEstimated: usage?.estimated ?? true,
    }
  }

  /** 成功路径：消息先行，随后决议、看板、文档各自落到现有实体 */
  private persist(
    room: RoomRow,
    seat: PickedSeat,
    trigger: MeetingStageTrigger,
    round: number,
    result: MeetingStageResult,
    billing: MessagePatch,
    recordedAssumptions: Array<{ text: string; basis?: string }>,
  ): void {
    const { text, decisionsBody, assumptions } = this.render(
      result,
      trigger,
      round,
      recordedAssumptions,
    )
    const message = this.postMessage(room, seat, text, billing)

    let decisionId: string | null = null
    if (decisionsBody) {
      const decision = this.repos.decisions.create({
        roomId: room.id,
        draftspersonPersonaId: seat.persona.id,
        body: decisionsBody,
        status: 'draft',
        windowExpiresAt: new Date(Date.now() + DEFAULT_OBJECTION_WINDOW_MS),
        createdAt: new Date(),
      })
      decisionId = decision.id
      this.hub.sinkFor(room.id).emit('decision.drafted', { decisionId: decision.id })
    }

    const boardItemIds: string[] = []
    for (const todo of result.todos) {
      const content = todo.owner
        ? `${todo.title}（负责人：${todo.owner}）${todo.detail ? `：${todo.detail}` : ''}`
        : `${todo.title}${todo.detail ? `：${todo.detail}` : ''}`
      const item = this.repos.boardItems.create({
        roomId: room.id,
        content,
        sourceMessageId: message.id,
        raisedBy: seat.persona.id,
      })
      boardItemIds.push(item.id)
    }
    if (boardItemIds.length > 0) this.hub.manager.get(room.id)?.emitBoard()

    let docId: string | null = null
    if (this.filesDir) {
      const written = persistAiDocument(this.repos, this.filesDir, room, {
        dir: STAGE_DIR,
        file: `会议阶段结果-${Math.max(1, round)}.md`,
        title: `会议阶段结果（第 ${Math.max(1, round)} 轮）`,
        content: text,
        uploaderId: seat.persona.id,
      })
      if (written.ok) {
        docId = written.doc.id
        this.onCommitted?.(room)
      }
    }

    this.record(room.id, {
      ok: true,
      trigger,
      round,
      counts: {
        decisions: result.decisions.length,
        todos: result.todos.length,
        openItems: result.openItems.length,
        assumptions: assumptions.length,
      },
      decisionId,
      boardItemIds,
      docId,
      messageId: message.id,
    })
  }

  /** 失败路径：不静默，投一条短提示，让房间知道这一阶段没有产出 */
  private postNotice(
    room: RoomRow,
    seat: PickedSeat,
    reason: string,
    billing: MessagePatch,
  ): void {
    const text = `本阶段未能整理出结构化结果（${reason}）。讨论记录已保留，可继续讨论或稍后重试。`
    this.postMessage(room, seat, text, billing)
  }

  private postMessage(
    room: RoomRow,
    seat: PickedSeat,
    text: string,
    billing: MessagePatch,
  ) {
    const messageId = this.repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: seat.persona.id,
      personaId: seat.persona.id,
      modelConfigId: seat.config.id,
      type: 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({ type: 'text', text: '' }),
    }).id
    this.repos.messages.persistContent(messageId, JSON.stringify({ type: 'text', text }), text)
    this.repos.messages.finish(messageId, { status: 'done', ...billing })
    const row = this.repos.messages.get(messageId)
    if (row) this.hub.sinkFor(room.id).emit('message.created', { message: toMessageDto(row) })
    return { id: messageId }
  }

  /** 渲染四段 Markdown；空段必须写"无"并带原因 */
  private render(
    result: MeetingStageResult,
    trigger: MeetingStageTrigger,
    round: number,
    recordedAssumptions: Array<{ text: string; basis?: string }>,
  ): {
    text: string
    decisionsBody: string | null
    assumptions: Array<{ text: string; basis?: string }>
  } {
    const reasons = result.emptyReasons ?? {}
    const empty = (key: keyof NonNullable<MeetingStageResult['emptyReasons']>): string =>
      reasons[key] ? `无（${reasons[key]}）` : '无（本阶段没有形成该类内容）'
    const items = (list: Array<{ title: string; detail?: string; owner?: string }>): string =>
      list
        .map((item) => `- ${item.title}${item.detail ? `：${item.detail}` : ''}${item.owner ? `（${item.owner}）` : ''}`)
        .join('\n')

    // 主持人讨论中记下的假设一并纳入，即使起草人漏写也要请真人确认
    const mergedAssumptions = [...result.assumptions]
    for (const recorded of recordedAssumptions) {
      if (!mergedAssumptions.some((item) => item.text === recorded.text)) {
        mergedAssumptions.push(recorded)
      }
    }

    const decisions = result.decisions.length > 0 ? items(result.decisions) : empty('decisions')
    const todos = result.todos.length > 0 ? items(result.todos) : empty('todos')
    const openItems = result.openItems.length > 0 ? items(result.openItems) : empty('openItems')
    const assumptions =
      mergedAssumptions.length > 0
        ? mergedAssumptions
            .map((a) => `- ${a.text}${a.basis ? `（依据：${a.basis}）` : ''}`)
            .join('\n')
        : empty('assumptions')
    const confirm =
      mergedAssumptions.length > 0
        ? `\n\n> 我假设了什么，请确认：${mergedAssumptions.map((a) => a.text).join('；')}。如不成立请直接指出。`
        : ''

    const header = `## 第 ${Math.max(1, round)} 阶段结果\n\n> 触发原因：${TRIGGER_LABEL[trigger]}\n`
    const text = [
      header,
      `### 决议\n${decisions}`,
      `### 待办\n${todos}`,
      `### 未决项\n${openItems}`,
      `### 假设\n${assumptions}${confirm}`,
    ].join('\n\n')

    const decisionsBody =
      result.decisions.length > 0 ? `## 本阶段决议\n\n${items(result.decisions)}` : null
    return { text, decisionsBody, assumptions: mergedAssumptions }
  }

  private record(roomId: string, payload: Record<string, unknown>): void {
    this.repos.eventLogs.append({ roomId, kind: 'meeting_stage_result', payload })
  }
}
