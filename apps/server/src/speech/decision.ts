import { draftMetaSchema } from '@zebby/shared'
import type { DecisionRow, ModelConfigRow, PersonaRow, Repositories, RoomRow } from '@zebby/db'
import { createProvider, type FetchLike, type SecretCipher } from '@zebby/model-gateway'
import { toMessageDto } from '../serializers.js'
import type { RoomHub } from '../ws/room-channel.js'
import { buildPersonaContext } from './context.js'
import { extractTrailingFunctionBlocks } from './function-blocks.js'

/** 起草模型调用超时 */
const DRAFT_TIMEOUT_MS = 120_000
/** 异议窗口默认长度（单机版固定 24 小时；后续随房间设置下发） */
export const DEFAULT_OBJECTION_WINDOW_MS = 24 * 60 * 60 * 1000

const DRAFT_TASK_DIRECTIVE = [
  '【当前任务】客观收尾条件已经成立（达到轮次/预算/超时上限，或连续两轮无新论点），主持人已提议收尾：现在请你按规定的决议草案格式，基于上面的全部会议记录产出本次决议草案。',
  '只输出草案 Markdown 和末尾的 zebby-draft 元数据块；记录不足的部分明确写缺什么，禁止补造。',
].join('\n')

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
  ) {}

  /** 无起草人席位或其模型配置缺失返回 null */
  async draft(room: RoomRow): Promise<DecisionRow | null> {
    const target = this.pickDraftsperson(room)
    if (!target) return null

    let apiKey: string | null = null
    if (target.config.apiKeyEncrypted) apiKey = this.cipher.decrypt(target.config.apiKeyEncrypted)
    const provider = createProvider(
      {
        protocol: target.config.protocol,
        baseUrl: target.config.baseUrl,
        modelName: target.config.modelName,
        ...(apiKey ? { apiKey } : {}),
      },
      this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    )

    const messages = [
      ...buildPersonaContext(this.repos, room, target.persona, Date.now()),
      { role: 'system' as const, content: DRAFT_TASK_DIRECTIVE },
    ]

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DRAFT_TIMEOUT_MS)
    timer.unref?.()
    let raw = ''
    try {
      for await (const ev of provider.streamChat(
        { model: target.config.modelName, messages },
        controller.signal,
      )) {
        if (ev.type === 'chunk') raw += ev.text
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
    if (!body) return null

    const now = new Date()
    const decision = this.repos.decisions.create({
      roomId: room.id,
      draftspersonPersonaId: target.persona.id,
      body,
      status: 'draft',
      windowExpiresAt: new Date(now.getTime() + DEFAULT_OBJECTION_WINDOW_MS),
      createdAt: now,
    })
    this.postDraftMessage(room, target.persona.id, target.config.id, body)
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
  private postDraftMessage(room: RoomRow, personaId: string, configId: string, body: string) {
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
    this.repos.messages.finish(messageId, { status: 'done' })
    const row = this.repos.messages.get(messageId)
    if (row) this.hub.sinkFor(room.id).emit('message.created', { message: toMessageDto(row) })
  }
}
