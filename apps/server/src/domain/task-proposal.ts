import { randomUUID } from 'node:crypto'
import type { TaskDraft, TaskProposalDto } from '@zebby/shared'

/**
 * 待确认任务草案：只驻留内存，确认前不写任务表；
 * 取消或确认后立即移除，避免残留弹窗。
 */
export class TaskProposalStore {
  private readonly proposals = new Map<string, TaskProposalDto>()
  /** 消息 → 提案 id：同一轮多次调用只保留一条草案，避免重复弹窗 */
  private readonly byMessage = new Map<string, string>()

  /** 登记一条草案；同一消息再次登记时直接复用已有提案 */
  add(draft: TaskDraft, messageId?: string): TaskProposalDto {
    if (messageId) {
      const existingId = this.byMessage.get(messageId)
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
    if (messageId) this.byMessage.set(messageId, proposal.id)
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
    for (const [messageId, proposalId] of this.byMessage) {
      if (proposalId === id) this.byMessage.delete(messageId)
    }
    return proposal
  }
}
