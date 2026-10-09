import { randomUUID } from 'node:crypto'
import type { Repositories, ModelConfigRow, PersonaRow, RoomRow } from '@zebby/db'
import {
  createProvider,
  GatewayError,
  type FetchLike,
  type SecretCipher,
} from '@zebby/model-gateway'
import { toMessageDto } from '../serializers.js'
import type { RoomHub } from '../ws/room-channel.js'
import { buildPersonaContext } from './context.js'
import { MeetingActionService } from './meeting-actions.js'
import type { SummaryService } from './summarize.js'

/** 半截正文落盘节流间隔：断线重连最多看到 250ms 前的内容 */
const PERSIST_INTERVAL_MS = 250

/** AI 单条消息最多挂的引用条数 */
const MAX_AI_REFS = 20

/** 引用摘录最大长度（与协议一致） */
const EXCERPT_MAX = 500

export interface InvokeTarget {
  persona: PersonaRow
  config: ModelConfigRow
}

interface RunningUsage {
  tokensIn: number
  tokensOut: number
  estimated: boolean
}

/** 模型流内主动报错帧（HTTP 200 后错误帧） */
class StreamFrameError extends Error {
  constructor(readonly errorKey: string) {
    super(errorKey)
    this.name = 'StreamFrameError'
  }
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
  ) {
    // T-04：职能动作提议经白名单校验后才由代码执行；点名动作回到本受理链路
    this.meetingActions = new MeetingActionService(repos, hub, (room, persona, config) =>
      this.start(room, [{ persona, config }]),
    )
  }

  private readonly meetingActions: MeetingActionService

  /**
   * 同步受理：为每个目标建 streaming 消息并登记 AbortController，
   * 随后后台执行；返回 202 受理列表。房间已关闭返回 null。
   */
  start(room: RoomRow, targets: InvokeTarget[]): Array<{ personaId: string; invokeId: string }> {
    const session = this.hub.manager.getOrCreate(room.id)
    if (!session || !session.isOpen()) return []

    const triggerTs = Date.now()
    const accepted: Array<{ personaId: string; invokeId: string }> = []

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
        payloadJson: JSON.stringify({ type: 'text', text: '' }),
      })
      const ok = session.registerInvoke({
        invokeId,
        personaId: target.persona.id,
        controller,
        messageIds: [message.id],
      })
      if (!ok) {
        // 竞态：登记瞬间房间被关闭。消息按 aborted 收口，不启动生成。
        this.repos.messages.finish(message.id, { status: 'aborted' })
        continue
      }
      accepted.push({ personaId: target.persona.id, invokeId })
      void this.runOne(room, target, message.id, controller, triggerTs)
        .finally(() => session.unregisterInvoke(invokeId))
        // 发言收口后按 token 阈值尝试自动压缩（内部判定模式/阈值/在途锁）
        .then(() => this.summarizer?.maybeAutoCompress(room))
    }
    return accepted
  }

  private async runOne(
    room: RoomRow,
    target: InvokeTarget,
    messageId: string,
    controller: AbortController,
    triggerTs: number,
  ): Promise<void> {
    const sink = this.hub.sinkFor(room.id)
    const created = this.repos.messages.get(messageId)
    if (created) sink.emit('message.created', { message: toMessageDto(created) })

    // 连接信息：密钥在受理后才解密，只存在于本次调用栈
    let apiKey: string | null = null
    if (target.config.apiKeyEncrypted) {
      try {
        apiKey = this.cipher.decrypt(target.config.apiKeyEncrypted)
      } catch {
        this.markFailed(room.id, messageId, 'model.config_invalid')
        return
      }
    }
    const provider = createProvider(
      {
        protocol: target.config.protocol,
        baseUrl: target.config.baseUrl,
        modelName: target.config.modelName,
        ...(apiKey ? { apiKey } : {}),
      },
      this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    )

    // 每个分身独立构建上下文数组（物理隔离）；会议模式附带当前发言顺序
    const currentSpeakOrder = this.hub.manager.get(room.id)?.currentSpeakOrder() ?? []
    const chatMessages = buildPersonaContext(this.repos, room, target.persona, triggerTs, {
      currentSpeakOrder,
    })

    let text = ''
    let reasoning = ''
    let lastPersist = 0
    let usage: RunningUsage | null = null

    try {
      for await (const ev of provider.streamChat(
        { model: target.config.modelName, messages: chatMessages },
        controller.signal,
      )) {
        if (ev.type === 'chunk') {
          text += ev.text
          sink.emit('message.delta', { messageId, textDelta: ev.text })
          const now = Date.now()
          if (now - lastPersist >= PERSIST_INTERVAL_MS) {
            this.persistPartial(messageId, text, reasoning)
            lastPersist = now
          }
        } else if (ev.type === 'reasoning') {
          reasoning += ev.text
          sink.emit('message.reasoning', { messageId, textDelta: ev.text })
          const now = Date.now()
          if (now - lastPersist >= PERSIST_INTERVAL_MS) {
            this.persistPartial(messageId, text, reasoning)
            lastPersist = now
          }
        } else if (ev.type === 'usage') {
          usage = { tokensIn: ev.tokensIn, tokensOut: ev.tokensOut, estimated: ev.estimated }
        } else if (ev.type === 'error') {
          throw new StreamFrameError(ev.errorKey)
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        this.markAborted(room.id, messageId, text, reasoning)
        return
      }
      const key =
        err instanceof StreamFrameError
          ? err.errorKey
          : err instanceof GatewayError
            ? err.errorKey
            : 'model.upstream_error'
      this.markFailed(room.id, messageId, key, text, reasoning)
      return
    }

    // 部分适配器在中止时静默结束生成器，这里统一按中止收口
    if (controller.signal.aborted) {
      this.markAborted(room.id, messageId, text, reasoning)
      return
    }

    // 终态：会议模式先剥离/执行职能动作块（T-04 白名单），再解析引用块，顺序互不影响
    let finalizedText = text
    if (room.mode === 'meeting') {
      const seat = this.repos.roomMembers
        .listByRoom(room.id)
        .find((m) => m.personaId === target.persona.id)
      finalizedText = this.meetingActions.apply(
        room,
        messageId,
        { personaId: target.persona.id, seatRole: seat?.seatRole ?? null },
        finalizedText,
      )
    }
    const { text: canonicalText, refs } = this.resolveRefs(room.id, finalizedText)

    const tokensIn = usage?.tokensIn ?? 0
    const tokensOut = usage?.tokensOut ?? 0
    const costEstimated = usage?.estimated ?? true
    const cost =
      (tokensIn / 1_000_000) * target.config.priceInputPerMtok +
      (tokensOut / 1_000_000) * target.config.priceOutputPerMtok

    const finalPayloadJson =
      refs.length > 0
        ? JSON.stringify({
            type: 'quote',
            text: canonicalText,
            refs,
            ...(reasoning.length > 0 ? { reasoning } : {}),
          })
        : buildPayloadJson(canonicalText, reasoning)

    if (refs.length > 0) {
      this.repos.messages.setPayloadWithRefs(
        messageId,
        finalPayloadJson,
        canonicalText,
        refs.map((r) => ({ refMessageId: r.messageId, excerpt: r.excerpt })),
      )
    } else {
      this.repos.messages.persistContent(messageId, finalPayloadJson, canonicalText)
    }
    this.repos.messages.finish(messageId, {
      status: 'done',
      tokensIn,
      tokensOut,
      cost,
      costEstimated,
    })
    sink.emit('message.done', {
      messageId,
      tokensIn,
      tokensOut,
      cost,
      costEstimated,
      text: canonicalText,
      ...(refs.length > 0 ? { refs } : {}),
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
  ): { text: string; refs: Array<{ kind: 'human'; messageId: string; excerpt: string }> } {
    const parsed = parseTrailingRefBlock(rawText)
    if (!parsed) return { text: rawText, refs: [] }

    const seen = new Set<string>()
    const refs: Array<{ kind: 'human'; messageId: string; excerpt: string }> = []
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
      refs.push({
        kind: 'human',
        messageId: source.id,
        excerpt: payloadExcerpt(source.payloadJson),
      })
      if (refs.length >= MAX_AI_REFS) break
    }
    return { text: parsed.text.trim(), refs }
  }

  private persistPartial(messageId: string, text: string, reasoning: string): void {
    this.repos.messages.persistContent(messageId, buildPayloadJson(text, reasoning), text)
  }

  /** 真中止收口：保留半截（Q-04），aborted 不进入后续 AI 上下文 */
  private markAborted(
    roomId: string,
    messageId: string,
    partial: string,
    reasoning: string,
  ): void {
    if (partial.length > 0 || reasoning.length > 0) this.persistPartial(messageId, partial, reasoning)
    this.repos.messages.finish(messageId, { status: 'aborted' })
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
  ): void {
    if (partial.length > 0 || reasoning.length > 0) {
      this.persistPartial(messageId, partial, reasoning)
    }
    this.repos.messages.finish(messageId, { status: 'failed' })
    this.hub.sinkFor(roomId).emit('message.failed', { messageId, errorKey })
  }
}

/** 思考过程为空时不写 reasoning 字段，保持载荷简洁 */
function buildPayloadJson(text: string, reasoning: string): string {
  return JSON.stringify({
    type: 'text',
    text,
    ...(reasoning.length > 0 ? { reasoning } : {}),
  })
}

/**
 * 提取消息载荷正文用于引用摘录（仅 text/quote 有正文）。
 * 摘录一律由服务端重取，模型给的 excerpt 只当占位，不回显。
 */
function payloadExcerpt(payloadJson: string): string {
  try {
    const payload: unknown = JSON.parse(payloadJson)
    if (payload && typeof payload === 'object' && 'text' in payload) {
      return String((payload as { text: unknown }).text ?? '').slice(0, EXCERPT_MAX)
    }
  } catch {
    // 落库载荷始终合法，坏数据按空摘录
  }
  return ''
}

/**
 * 解析正文【末尾】唯一一个引用代码块（语言标签 zebby-refs）。
 * 模型常见偏差（连字符替换为 en/em dash 等 Unicode 短横）予以容忍。
 * - 无引用块：返回 null，正文原样保留；
 * - 有引用块但内容损坏（JSON 非法/无有效条目）：仍剥离围栏，避免裸 JSON 泄到终态消息；
 * - 正常：返回剥离后的正文与候选引用。
 */
function parseTrailingRefBlock(
  raw: string,
): { text: string; items: Array<{ messageId: string }> } | null {
  const trimmed = raw.trimEnd()
  const match =
    /```zebby[-\u2010-\u2015\u2212\uFF0D]?refs[ \t]*\r?\n([\s\S]*?)```[ \t]*$/.exec(trimmed)
  if (!match) return null
  const text = trimmed.slice(0, match.index)
  let data: unknown
  try {
    data = JSON.parse(match[1]!)
  } catch {
    return { text, items: [] }
  }
  if (!Array.isArray(data)) return { text, items: [] }
  const items: Array<{ messageId: string }> = []
  for (const entry of data) {
    if (
      entry &&
      typeof entry === 'object' &&
      'messageId' in entry &&
      typeof (entry as { messageId: unknown }).messageId === 'string' &&
      (entry as { messageId: string }).messageId.length > 0
    ) {
      items.push({ messageId: (entry as { messageId: string }).messageId })
    }
  }
  return { text, items }
}
