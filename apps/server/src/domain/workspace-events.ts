import { mergeWorkspaceScope, type WorkspaceScope } from '@zebby/shared'

/** 同一房间连续变更合并到一次广播的时间窗 */
export const WORKSPACE_EVENT_DELAY_MS = 300

/**
 * 房间工作区变更通知器。
 * 模型连续写多个文件、或一个请求里既动文档又动文件时，只广播一次；
 * 窗口内 docs 与 files 同时到达则合并为 all。不同房间各自计时、互不影响。
 */
export class WorkspaceEvents {
  private readonly pending = new Map<
    string,
    { scope: WorkspaceScope; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(
    private readonly notify: (roomId: string, scope: WorkspaceScope) => void,
    private readonly delayMs: number = WORKSPACE_EVENT_DELAY_MS,
  ) {}

  /** 登记一次变更：窗口内同一房间的多次登记合并为一条广播 */
  push(roomId: string, scope: WorkspaceScope): void {
    const current = this.pending.get(roomId)
    if (current) {
      current.scope = mergeWorkspaceScope(current.scope, scope)
      return
    }
    const timer = setTimeout(() => this.emit(roomId), this.delayMs)
    timer.unref?.()
    this.pending.set(roomId, { scope, timer })
  }

  /** 立即广播待处理的房间；不传 roomId 时广播全部（测试与停机用） */
  flush(roomId?: string): void {
    if (roomId !== undefined) {
      this.emit(roomId)
      return
    }
    for (const id of [...this.pending.keys()]) this.emit(id)
  }

  /** 丢弃所有待广播的变更并清掉定时器 */
  close(): void {
    for (const entry of this.pending.values()) clearTimeout(entry.timer)
    this.pending.clear()
  }

  private emit(roomId: string): void {
    const entry = this.pending.get(roomId)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(roomId)
    this.notify(roomId, entry.scope)
  }
}
