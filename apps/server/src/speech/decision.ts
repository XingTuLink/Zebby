import { draftMetaSchema } from '@zebby/shared'
import type {
  DecisionRow,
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
import { extractTrailingFunctionBlocks } from './function-blocks.js'
import type { EmbeddingService } from '../domain/embedding.js'

/** 起草模型调用超时 */
const DRAFT_TIMEOUT_MS = 120_000
/** 异议窗口默认长度（单机版固定 24 小时；后续随房间设置下发） */
export const DEFAULT_OBJECTION_WINDOW_MS = 24 * 60 * 60 * 1000

const DRAFT_TASK_DIRECTIVE_AUTO = [
  '【当前任务】客观收尾条件已经成立（达到轮次/预算/超时上限，或连续两轮无新论点），主持人已提议收尾：现在请你按规定的决议草案格式，基于上面的全部会议记录产出本次决议草案。',
  '只输出草案 Markdown 和末尾的 zebby-draft 元数据块；记录不足的部分明确写缺什么，禁止补造。',
].join('\n')

/** 房主在收尾条件未全部满足时手动确认起草：不得以此为由拒答 */
const DRAFT_TASK_DIRECTIVE_MANUAL = [
  '【当前任务】主持人（房主）确认现在就基于已有会议记录提前产出决议草案，不要求等待轮次/预算/超时等收尾条件全部成立。',
  '请按规定的决议草案格式输出草案 Markdown 和末尾的 zebby-draft 元数据块。',
  '证据充分的条目写成结论；记录不足、仍有分歧的条目明确标注"信息不足，待补充"或保留为开放问题，禁止补造，也不得以"条件未成立/现在无法起草"为由拒绝产出。',
].join('\n')

/**
 * 拒答兜底：小模型可能输出 "I'm sorry, but I can't create the draft right now."
 * 这类文本非草案，落库会污染决议与导出。极短正文 + 拒答措辞即判定为失败。
 */
const REFUSAL_PATTERN =
  /(?:can['’]?t\s+(?:create|write|produce|draft|help)|cannot|can not|unable to|i['’]?m sorry|抱歉|无法(?:起草|创建|生成|完成)|不能(?:起草|创建|生成)|暂时(?:无法|不能))/i
function looksLikeRefusal(text: string): boolean {
  const t = text.trim()
  return t.length > 0 && t.length < 160 && REFUSAL_PATTERN.test(t)
}

/**
 * 决议起草服务：主持人只提议、房主确认后由代码调起草人模型产出。
 * 草案落 decisions 表（进入异议窗口），同时作为普通分身消息上墙（可引用/回复）。
 */
export class DraftService {
  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly hub: RoomHub,
    private readonly fetchImpl?: FetchLike,
    /** 向量检索：起草前预计算查询向量；未配置时为空，检索退回关键词 */
    private readonly embedding?: EmbeddingService,
    /** 房间文档落盘根目录：提供时起草上下文会物化技能包 */
    private readonly filesDir?: string,
  ) {}

  /**
   * 无起草人席位或其模型配置缺失返回 null；
   * @param trigger auto=客观收尾自动触发；manual=房主提前确认（指令不得谎称条件已成立）
   */
  async draft(room: RoomRow, trigger: 'auto' | 'manual' = 'auto'): Promise<DecisionRow | null> {
    const target = this.pickDraftsperson(room)
    if (!target) return null

    let apiKey: string | null = null
    if (target.config.apiKeyEncrypted) apiKey = this.cipher.decrypt(target.config.apiKeyEncrypted)
    const provider = createProvider(
      {
        protocol: target.config.protocol,
        baseUrl: target.config.baseUrl,
        modelName: target.config.modelName,
        numCtx: target.config.numCtx,
        ...(apiKey ? { apiKey } : {}),
      },
      this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    )

    const triggerTs = Date.now()
    const retrievalVector = (await this.embedding?.queryForRoom(room, triggerTs)) ?? null
    const messages = [
      ...buildPersonaContext(this.repos, room, target.persona, triggerTs, {
        retrievalVector,
        filesDir: this.filesDir,
      }),
      {
        role: 'system' as const,
        content: trigger === 'manual' ? DRAFT_TASK_DIRECTIVE_MANUAL : DRAFT_TASK_DIRECTIVE_AUTO,
      },
    ]

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DRAFT_TIMEOUT_MS)
    timer.unref?.()
    let raw = ''
    let usage: { tokensIn: number; tokensOut: number; cachedIn: number; estimated: boolean } | null =
      null
    let streamError: string | null = null
    try {
      for await (const ev of provider.streamChat(
        { model: target.config.modelName, messages },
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
    } finally {
      clearTimeout(timer)
    }

    // 元数据块仅校验留痕；损坏不影响草案正文（prompt 硬规则 7）
    const extracted = extractTrailingFunctionBlocks(raw.trim())
    const body = extracted.text.trim()
    const draftBlock = extracted.blocks.find((b) => b.tag === 'zebby-draft')
    if (draftBlock) {
      try {
        const meta = draftMetaSchema.parse(JSON.parse(draftBlock.body))
        this.repos.eventLogs.append({
          roomId: room.id,
          kind: 'draft_metadata',
          payload: { personaId: target.persona.id, meta },
        })
      } catch {
        // 元数据非法：忽略，草案照常
      }
    }
    if (!body || looksLikeRefusal(body) || streamError) {
      // 拒答/空草案/上游错误不落库：记事件留痕，交接口返回 503，由房主择时重试
      this.repos.eventLogs.append({
        roomId: room.id,
        kind: 'draft_refused',
        payload: {
          personaId: target.persona.id,
          trigger,
          streamError,
          raw: raw.slice(0, 500),
        },
      })
      return null
    }

    // 记账口径与分身发言一致：厂商 usage 缺失时粗估并标记 estimated；
    // 草案消息计入 sumDoneUsage，在线模型起草费用因此进预算/收尾统计
    const tokensIn = usage?.tokensIn ?? estimateInputTokens(messages)
    const tokensOut = usage?.tokensOut ?? estimateTokens(body)
    const costEstimated = usage?.estimated ?? true
    const cost =
      (tokensIn / 1_000_000) * target.config.priceInputPerMtok +
      (tokensOut / 1_000_000) * target.config.priceOutputPerMtok
    const billing: MessagePatch = {
      tokensIn,
      tokensOut,
      cachedInTokens: usage?.cachedIn ?? 0,
      cost,
      costEstimated,
    }

    const now = new Date()
    const decision = this.repos.decisions.create({
      roomId: room.id,
      draftspersonPersonaId: target.persona.id,
      body,
      status: 'draft',
      windowExpiresAt: new Date(now.getTime() + DEFAULT_OBJECTION_WINDOW_MS),
      createdAt: now,
    })
    this.postDraftMessage(room, target.persona.id, target.config.id, body, billing)
    this.hub.sinkFor(room.id).emit('decision.updated', {
      decisionId: decision.id,
      status: decision.status,
    })
    return decision
  }

  private pickDraftsperson(room: RoomRow): { persona: PersonaRow; config: ModelConfigRow } | null {
    const seat = this.repos.roomMembers
      .listByRoom(room.id)
      .find((m) => m.seatRole === 'draftsperson' && m.personaId)
    if (!seat?.personaId) return null
    const persona = this.repos.personas.get(seat.personaId)
    if (!persona) return null
    const config = this.repos.modelConfigs.get(persona.modelConfigId)
    if (!config) return null
    return { persona, config }
  }

  /** 草案即房间消息：走普通分身消息链路，默认可被引用与回复 */
  private postDraftMessage(
    room: RoomRow,
    personaId: string,
    configId: string,
    body: string,
    billing: MessagePatch,
  ) {
    const messageId = this.repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: personaId,
      personaId,
      modelConfigId: configId,
      type: 'text',
      status: 'streaming',
      payloadJson: JSON.stringify({ type: 'text', text: '' }),
    }).id
    this.repos.messages.persistContent(
      messageId,
      JSON.stringify({ type: 'text', text: body }),
      body,
    )
    this.repos.messages.finish(messageId, { status: 'done', ...billing })
    const row = this.repos.messages.get(messageId)
    if (row) this.hub.sinkFor(room.id).emit('message.created', { message: toMessageDto(row) })
  }
}
