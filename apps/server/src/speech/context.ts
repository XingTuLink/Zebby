import type { ChatMessage } from '@zebby/core'
import type { PersonaRow, Repositories, RoomRow } from '@zebby/db'

/** 喂给模型的历史窗口条数（简版：固定窗口，不做摘要压缩） */
const HISTORY_WINDOW = 30

function payloadText(payloadJson: string): string {
  try {
    const p = JSON.parse(payloadJson) as { type?: string; text?: unknown }
    if ((p.type === 'text' || p.type === 'quote') && typeof p.text === 'string') return p.text
    return ''
  } catch {
    return ''
  }
}

/** 发言者展示名：真人取席位名，分身取分身名，取不到给兜底 */
function speakerName(
  repos: Repositories,
  roomId: string,
  m: { senderKind: string; senderId: string | null; personaId: string | null },
): string {
  if (m.senderKind === 'human' && m.senderId) {
    const seat = repos.roomMembers
      .listByRoom(roomId)
      .find((x) => x.userId === m.senderId)
    return seat?.displayName ?? '用户'
  }
  const id = m.personaId ?? m.senderId
  if (id) return repos.personas.get(id)?.name ?? '分身'
  return '分身'
}

const CITATION_RULES = [
  '引用规则（必须严格遵守）：',
  '- 每条历史消息以 [消息ID] 开头；只有这些 ID 允许被引用，禁止编造。',
  '- 引用时把引用块放在正文最后：一个语言标记为 zebby-refs 的代码块，内容是 JSON 数组，元素形如 {"messageId":"消息ID","excerpt":"被引用原文的逐字片段"}。',
  '- 正文里不要出现消息 ID，引用块之外不要出现任何标记；没有引用就不要输出引用块。',
].join('\n')

/**
 * 为单个分身独立构建本次请求上下文。
 * 物理隔离要点：
 * - 每次调用重新查询、独立数组，并行 invoke 之间不共享任何对象；
 * - 只取 triggerTs 之前已 done 的真人/分身消息，
 *   同一批并行作答的其他分身（streaming 或稍后才 done）天然不可见。
 * - 历史条目带 [消息ID] 前缀，供模型按引用协议输出结构化引用。
 */
export function buildPersonaContext(
  repos: Repositories,
  room: RoomRow,
  persona: PersonaRow,
  triggerTs: number,
): ChatMessage[] {
  const systemParts = [
    `你叫${persona.name}，正在参与一场多人技术方案评审讨论。`,
    persona.personality ? `你的性格与表达风格：${persona.personality}` : '',
    '只依据你能看到的讨论内容发言，不要替别人编造观点，回答简洁自然。',
    CITATION_RULES,
  ].filter(Boolean)

  const history: ChatMessage[] = repos.messages
    .listLatest(room.id, HISTORY_WINDOW)
    .filter(
      (m) =>
        m.status === 'done' &&
        m.createdAt.getTime() <= triggerTs &&
        (m.senderKind === 'human' || m.senderKind === 'persona'),
    )
    .map((m) => ({
      role: (m.senderKind === 'human' ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `[${m.id}] ${speakerName(repos, room.id, m)}：${payloadText(m.payloadJson)}`,
    }))
    .filter((m) => m.content.replace(/^\[[^\]]+\][^：]*：/, '').trim().length > 0)

  return [{ role: 'system', content: systemParts.join('\n') }, ...history]
}
