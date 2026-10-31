import { randomUUID } from 'node:crypto'
import type { TaskDraft, TaskProposalDto } from '@zebby/shared'

/**
 * 待确认任务草案：只驻留内存，确认前不写任务表；
 * 取消或确认后立即移除，避免残留弹窗。
 */
export class TaskProposalStore {
  private readonly proposals = new Map<string, TaskProposalDto>()
  /**
   * 去重键 → 提案 id：同一轮人工发言（turnId）或同一条消息只保留一条草案。
   * 闲聊接龙里多个分身都调 task.create 时，只弹一次确认框，避免建出重复任务。
   */
  private readonly byKey = new Map<string, string>()
  /** 已处理（确认/取消）过的键：同轮后续分身再提议不再打扰真人 */
  private readonly handled = new Set<string>()
  /** 提案 → 它占用的去重键，移除时把键标记为已处理 */
  private readonly keysById = new Map<string, string[]>()

  /** 登记一条草案；同轮或同消息再次登记时复用已有提案，已处理则返回 null */
  add(draft: TaskDraft, messageId?: string, turnId?: string): TaskProposalDto | null {
    const key = turnId ? `turn:${turnId}` : messageId ? `msg:${messageId}` : null
    if (key) {
      if (this.handled.has(key)) return null
      const existingId = this.byKey.get(key)
      const existing = existingId ? this.proposals.get(existingId) : undefined
      if (existing) return existing
    }
    const proposal: TaskProposalDto = {
      id: randomUUID(),
      roomId: draft.roomId,
      createdAt: Date.now(),
      draft,
    }
    this.proposals.set(proposal.id, proposal)
    if (key) {
      this.byKey.set(key, proposal.id)
      this.keysById.set(proposal.id, [key])
    }
    return proposal
  }

  get(id: string): TaskProposalDto | null {
    return this.proposals.get(id) ?? null
  }

  list(roomId: string): TaskProposalDto[] {
    return [...this.proposals.values()].filter((proposal) => proposal.roomId === roomId)
  }

  remove(id: string): TaskProposalDto | null {
    const proposal = this.proposals.get(id) ?? null
    if (!proposal) return null
    this.proposals.delete(id)
    for (const key of this.keysById.get(id) ?? []) {
      this.byKey.delete(key)
      this.handled.add(key)
    }
    this.keysById.delete(id)
    return proposal
  }
}
