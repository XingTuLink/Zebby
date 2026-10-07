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

/** 半截正文落盘节流间隔：断线重连最多看到 250ms 前的内容 */
const PERSIST_INTERVAL_MS = 250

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
  ) {}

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
      void this.runOne(room, target, message.id, controller, triggerTs).finally(() =>
        session.unregisterInvoke(invokeId),
      )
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

    // 每个分身独立构建上下文数组（物理隔离）
    const chatMessages = buildPersonaContext(this.repos, room, target.persona, triggerTs)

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

    const tokensIn = usage?.tokensIn ?? 0
    const tokensOut = usage?.tokensOut ?? 0
    const costEstimated = usage?.estimated ?? true
    const cost =
      (tokensIn / 1_000_000) * target.config.priceInputPerMtok +
      (tokensOut / 1_000_000) * target.config.priceOutputPerMtok

    // 终态落账：完整正文（含思考过程）+ 用量费用（价格取调用时配置快照）
    this.repos.messages.persistContent(messageId, buildPayloadJson(text, reasoning), text)
    this.repos.messages.finish(messageId, {
      status: 'done',
      tokensIn,
      tokensOut,
      cost,
      costEstimated,
    })
    sink.emit('message.done', { messageId, tokensIn, tokensOut, cost, costEstimated })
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
