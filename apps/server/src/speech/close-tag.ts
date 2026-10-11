import type { ModelConfigRow, PersonaRow, Repositories, RoomRow } from '@zebby/db'
import { createProvider, type FetchLike, type SecretCipher } from '@zebby/model-gateway'

/** 打标请求超时：收敛判定是旁路，不拖慢主链路 */
const TAG_TIMEOUT_MS = 60_000
/** 喂给打标器的此前讨论条数 */
const PRIOR_WINDOW = 20
/** 此前讨论的总字符上限（本地小模型友好） */
const PRIOR_MAX_CHARS = 12_000

interface TagItem {
  personaId: string
  hasNewArgument: boolean
}

/** 模型打标结果的手工形状校验（服务端不直接依赖 zod；形状非法即打标失败） */
function parseTagResult(raw: unknown): TagItem[] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const items = (raw as { items?: unknown }).items
  if (!Array.isArray(items) || items.length === 0) return null
  const out: TagItem[] = []
  for (const it of items) {
    if (typeof it !== 'object' || it === null) return null
    const personaId = (it as Record<string, unknown>).personaId
    const hasNew = (it as Record<string, unknown>).hasNewArgument
    if (typeof personaId !== 'string' || personaId.length === 0 || typeof hasNew !== 'boolean') {
      return null
    }
    out.push({ personaId, hasNewArgument: hasNew })
  }
  return out
}

const SYSTEM_PROMPT = [
  '你是会议收敛性判定器，只输出一个 JSON 对象，不要输出 Markdown、解释或代码块围栏。',
  '判定标准：本轮每位分身的发言相对于此前讨论，是否提出了新论点——新事实、新证据、新理由、新方案，或明确改变了立场。',
  '重复已有观点、附和、纯调侃、程序性发言（点名、维持秩序、催促）都不算新论点。',
  '输出形状：{"items":[{"personaId":"标识","hasNewArgument":true}]}',
  'personaId 必须原样使用输入中的标识，每位成员恰好一条，不得增减。',
].join('\n')

/** 从模型输出里截取最外层 JSON 对象，容忍围栏与前后废话 */
function extractJson(raw: string): unknown {
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fence ? fence[1]! : raw
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) throw new Error('tag_json_not_found')
  return JSON.parse(candidate.slice(start, end + 1))
}

function textOf(payloadJson: string): string {
  try {
    const p = JSON.parse(payloadJson) as { type?: string; text?: unknown }
    return p.type === 'text' || p.type === 'quote' ? (p.text as string) ?? '' : ''
  } catch {
    return ''
  }
}

/**
 * 一轮发言收口后的"无新论点"打标（便宜模型）。
 * 模型只给逐条布尔，是否算"无新论点"由代码计数裁决；
 * 任何失败（无可用模型/调用失败/输出非法/条目不齐）落 ok:false，绝不误触收尾。
 */
export class RoundCloseTagger {
  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly fetchImpl?: FetchLike,
  ) {}

  /** messageIds 为本轮受理的分身消息；只对 done 正文打标，全部失败则记 ok:false */
  async tagRound(room: RoomRow, round: number, messageIds: string[]): Promise<void> {
    try {
      const entries = messageIds
        .map((id) => this.repos.messages.get(id))
        .filter(
          (m): m is NonNullable<typeof m> =>
            Boolean(m) && m!.roomId === room.id && m!.status === 'done' && m!.personaId !== null,
        )
        .map((m) => ({ personaId: m.personaId!, text: textOf(m.payloadJson) }))
        .filter((e) => e.text.trim().length > 0)

      if (entries.length === 0) {
        this.record(room.id, round, { ok: false, reason: 'empty_round' })
        return
      }

      const target = this.pickFacilitator(room)
      if (!target) {
        this.record(room.id, round, { ok: false, reason: 'tagger_unavailable' })
        return
      }

      const roundMessageIds = new Set(
        messageIds
          .map((id) => this.repos.messages.get(id))
          .filter((m): m is NonNullable<typeof m> => Boolean(m))
          .map((m) => m!.id),
      )
      const parsed = await this.callModel(room, target, entries, roundMessageIds)
      if (!parsed) {
        this.record(room.id, round, { ok: false, reason: 'tag_invalid' })
        return
      }

      // 条目必须与本轮成员一一对应（多/少/重复/未知 id 均为打标失败）
      const byId = new Map(parsed.map((i) => [i.personaId, i.hasNewArgument]))
      const exact = entries.every((e) => byId.has(e.personaId)) && byId.size === entries.length
      if (!exact) {
        this.record(room.id, round, { ok: false, reason: 'tag_mismatch' })
        return
      }

      const newArgumentCount = entries.filter((e) => byId.get(e.personaId)).length
      this.record(room.id, round, {
        ok: true,
        evaluated: entries.length,
        newArgumentCount,
        // 代码计数双判：本轮所有成员均被打标且无一有新论点
        noNewArguments: newArgumentCount === 0,
      })
    } catch (err) {
      console.error('[zebby-server] round close tagging failed:', err)
      this.record(room.id, round, { ok: false, reason: 'tag_error' })
    }
  }

  private pickFacilitator(room: RoomRow): { persona: PersonaRow; config: ModelConfigRow } | null {
    const seat =
      this.repos.roomMembers
        .listByRoom(room.id)
        .find((m) => m.seatRole === 'facilitator' && m.personaId) ??
      (room.facilitatorPersonaId
        ? this.repos.roomMembers
            .listByRoom(room.id)
            .find((m) => m.personaId === room.facilitatorPersonaId)
        : null)
    if (!seat?.personaId) return null
    const persona = this.repos.personas.get(seat.personaId)
    if (!persona) return null
    const config = this.repos.modelConfigs.get(persona.modelConfigId)
    if (!config || !config.enabled) return null
    return { persona, config }
  }

  private async callModel(
    room: RoomRow,
    target: { persona: PersonaRow; config: ModelConfigRow },
    entries: Array<{ personaId: string; text: string }>,
    roundMessageIds: Set<string>,
  ): Promise<TagItem[] | null> {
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

    // 此前讨论：最近窗口内的真人/分身已完成发言，截到字符上限
    let budget = PRIOR_MAX_CHARS
    const prior: string[] = []
    for (const m of this.repos.messages.listLatest(room.id, 100)) {
      if (m.status !== 'done' || (m.senderKind !== 'human' && m.senderKind !== 'persona')) continue
      if (roundMessageIds.has(m.id)) continue
      const text = textOf(m.payloadJson).trim()
      if (!text) continue
      const name = m.personaId
        ? (this.repos.personas.get(m.personaId)?.name ?? '分身')
        : '用户'
      const line = `${name}：${text}`
      if (prior.length >= PRIOR_WINDOW) break
      if (budget - line.length < 0) continue
      budget -= line.length
      prior.unshift(line)
    }

    const currentBlock = entries
      .map((e) => {
        const name = this.repos.personas.get(e.personaId)?.name ?? e.personaId
        return `${name}（personaId=${e.personaId}）：${e.text}`
      })
      .join('\n')
    const userContent =
      (prior.length > 0 ? `【此前讨论】\n${prior.join('\n')}\n\n` : '') +
      `【本轮发言】\n${currentBlock}`

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TAG_TIMEOUT_MS)
    timer.unref?.()
    try {
      let raw = ''
      for await (const ev of provider.streamChat(
        {
          model: target.config.modelName,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userContent },
          ],
        },
        controller.signal,
      )) {
        if (ev.type === 'chunk') raw += ev.text
      }
      return parseTagResult(extractJson(raw))
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  private record(
    roomId: string,
    round: number,
    payload: {
      ok: boolean
      reason?: string
      evaluated?: number
      newArgumentCount?: number
      noNewArguments?: boolean
    },
  ): void {
    this.repos.eventLogs.append({
      roomId,
      kind: 'round_tagged',
      payload: { round, ...payload },
    })
  }
}
