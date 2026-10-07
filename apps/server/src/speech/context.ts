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

/**
 * 为单个分身独立构建本次请求上下文。
 * 物理隔离要点：
 * - 每次调用重新查询、独立数组，并行 invoke 之间不共享任何对象；
 * - 只取 triggerTs 之前已 done 的真人/分身消息，
 *   同一批并行作答的其他分身（streaming 或稍后才 done）天然不可见。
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
      content: payloadText(m.payloadJson),
    }))
    .filter((m) => m.content.trim().length > 0)

  return [{ role: 'system', content: systemParts.join('\n') }, ...history]
}
