import type { Repositories } from '@zebby/db'
import type { TaskProposalRow } from '@zebby/db'
import type { TaskDraft, TaskProposalDto } from '@zebby/shared'

/**
 * 待确认任务草案：确认前不写任务表，但提案本身落库，
 * 进程重启后弹窗仍在；确认/取消后只改状态，避免残留弹窗。
 */
export class TaskProposalStore {
  constructor(private readonly repos: Repositories) {}

  /**
   * 登记一条草案；同一轮人工发言（turnId）或同一条消息只保留一条。
   * 闲聊接龙里多个分身都调 task.create 时只弹一次确认框；
   * 该轮已确认/取消过则返回 null，后续分身不再打扰真人。
   */
  add(draft: TaskDraft, messageId?: string, turnId?: string): TaskProposalDto | null {
    const dedupeKey = turnId ? `turn:${turnId}` : messageId ? `msg:${messageId}` : null
    if (dedupeKey) {
      const latest = this.repos.taskProposals.findLatestByKey(draft.roomId, dedupeKey)
      if (latest) {
        return latest.status === 'pending' ? this.toDto(latest) : null
      }
    }
    return this.toDto(
      this.repos.taskProposals.create({
        roomId: draft.roomId,
        messageId: messageId ?? null,
        dedupeKey,
        draftJson: JSON.stringify(draft),
      }),
    )
  }

  /** 只返回待确认提案：已确认/取消的提案视为不存在，重复操作自然 404 */
  get(id: string): TaskProposalDto | null {
    const row = this.repos.taskProposals.get(id)
    return row && row.status === 'pending' ? this.toDto(row) : null
  }

  list(roomId: string): TaskProposalDto[] {
    return this.repos.taskProposals
      .listPendingByRoom(roomId)
      .map((row) => this.toDto(row))
      .filter((dto): dto is TaskProposalDto => dto !== null)
  }

  /** 确认/取消提案；返回已决提案，已处理过或被删除时返回 null */
  resolve(
    id: string,
    status: 'confirmed' | 'cancelled',
    resolvedBy?: string,
  ): TaskProposalDto | null {
    const row = this.repos.taskProposals.resolve(id, { status, resolvedBy })
    return row ? this.toDto(row) : null
  }

  private toDto(row: TaskProposalRow): TaskProposalDto | null {
    try {
      return {
        id: row.id,
        roomId: row.roomId,
        createdAt: row.createdAt.getTime(),
        draft: JSON.parse(row.draftJson) as TaskDraft,
      }
    } catch {
      return null
    }
  }
}
