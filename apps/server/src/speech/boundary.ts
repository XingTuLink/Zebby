import type { LifecycleMember } from '@zebby/shared'
import type { ModelConfigRow, PersonaRow, Repositories, RoomRow } from '@zebby/db'
import { createProvider, type FetchLike, type SecretCipher } from '@zebby/model-gateway'
import { CLERK_PROMPT } from '@zebby/prompts'
import { toMessageDto } from '../serializers.js'
import type { RoomHub } from '../ws/room-channel.js'

/** 边界播报请求超时（模板化短输出，给短预算） */
const ANNOUNCE_TIMEOUT_MS = 30_000

interface ClerkTarget {
  persona: PersonaRow
  config: ModelConfigRow
}

const SYSTEM_PROMPT = [
  CLERK_PROMPT,
  '',
  '# 本次任务',
  '你在一次发言边界收到合并后的进出会场数据（JSON）。只输出要上墙的播报正文：',
  '- 严格按模板逐行输出，同类合并成一行；不要输出 JSON、解释、寒暄或动作围栏块；',
  '- 入会者名下有待办时追加一句事实提醒；退会者有挂起事项时点名事项；',
  '- 如果没有任何值得播报的内容，输出空字符串。',
].join('\n')

/**
 * 发言边界秘书（F7）：眼睛是代码、嘴巴是秘书。
 * RoomSession 只负责检测与合并；本服务在边界把「合并事件 + 看板结论」喂给秘书模型，
 * 产出一条普通分身消息上墙。无秘书席位 / 自由模式 / 空输出一律不调或不发消息。
 */
export class BoundaryAnnouncer {
  private readonly busy = new Set<string>()

  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly hub: RoomHub,
    private readonly fetchImpl?: FetchLike,
  ) {}

  async announce(roomId: string, batch: { joins: LifecycleMember[]; leaves: LifecycleMember[] }): Promise<void> {
    const room = this.repos.rooms.get(roomId)
    if (!room || room.status !== 'open' || room.mode !== 'meeting') return
    if (this.busy.has(roomId)) return
    const target = this.pickClerk(room)
    if (!target) return
    this.busy.add(roomId)
    try {
      const data = this.buildData(room, batch)
      const text = await this.callModel(target.config, data)
      const body = text.trim()
      if (!body) return
      this.postMessage(room, target.persona.id, target.config.id, body)
    } catch (err) {
      // 播报失败不阻塞会议，系统贴条已经在 RoomSession 发出
      console.error('[zebby-server] boundary announce failed:', err)
    } finally {
      this.busy.delete(roomId)
    }
  }

  private pickClerk(room: RoomRow): ClerkTarget | null {
    const clerkSeat = this.repos.roomMembers
      .listByRoom(room.id)
      .find((m) => m.seatRole === 'clerk' && m.personaId)
    if (!clerkSeat?.personaId) return null
    const persona = this.repos.personas.get(clerkSeat.personaId)
    if (!persona) return null
    const config = this.repos.modelConfigs.get(persona.modelConfigId)
    if (!config) return null
    return { persona, config }
  }

  /** 组包：合并事件 + 每人名下看板结论（纯状态查询，不靠模型回忆） */
  private buildData(room: RoomRow, batch: { joins: LifecycleMember[]; leaves: LifecycleMember[] }) {
    const ownedOf = (memberId: string) =>
      this.repos.boardItems
        .listByRoom(room.id)
        .filter((i) => i.assigneeKind === 'account' && i.assigneeRef === memberId)
        .map((i) => ({ content: i.content, status: i.status }))
    return {
      joins: batch.joins.map((m) => ({ name: m.displayName, ownedItems: ownedOf(m.memberId) })),
      leaves: batch.leaves.map((m) => ({ name: m.displayName, ownedItems: ownedOf(m.memberId) })),
    }
  }

  private async callModel(config: ModelConfigRow, data: unknown): Promise<string> {
    let apiKey: string | null = null
    if (config.apiKeyEncrypted) apiKey = this.cipher.decrypt(config.apiKeyEncrypted)
    const provider = createProvider(
      {
        protocol: config.protocol,
        baseUrl: config.baseUrl,
        modelName: config.modelName,
        numCtx: config.numCtx,
        ...(apiKey ? { apiKey } : {}),
      },
      this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    )
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), ANNOUNCE_TIMEOUT_MS)
    timer.unref?.()
    try {
      let raw = ''
      for await (const ev of provider.streamChat(
        {
          model: config.modelName,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(data, null, 2) },
          ],
        },
        controller.signal,
      )) {
        if (ev.type === 'chunk') raw += ev.text
      }
      return raw
    } finally {
      clearTimeout(timer)
    }
  }

  /** 边界播报是一条终态分身消息：先建后收口，再一次性广播（不闪 streaming） */
  private postMessage(room: RoomRow, personaId: string, configId: string, text: string) {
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
      JSON.stringify({ type: 'text', text }),
      text,
    )
    this.repos.messages.finish(messageId, { status: 'done' })
    const row = this.repos.messages.get(messageId)
    if (row) this.hub.sinkFor(room.id).emit('message.created', { message: toMessageDto(row) })
  }
}
