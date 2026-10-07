import type { BroadcastEvent } from '@zebby/shared'
import type { Repositories } from '@zebby/db'
import { toRoomDto } from '../serializers.js'

/**
 * 会话向频道下发事件的端口：eventId 分配、增量窗持久化、WS 扇出
 * 全部由频道层（m4-4）负责，会话只管领域状态。
 */
export interface RoomEventSink {
  emit<E extends BroadcastEvent['event']>(
    event: E,
    payload: Extract<BroadcastEvent, { event: E }>['payload'],
  ): void
}

interface ActiveInvoke {
  invokeId: string
  personaId: string
  controller: AbortController
  messageIds: string[]
}

/**
 * 单个 open 房间的权威内存状态。
 * 持久真相在 SQLite；本对象只持有易失的进行中状态：
 * 活跃 invoke（真中止句柄）、typing 让路标记、发言/举手队列。
 */
export class RoomSession {
  private readonly active = new Map<string, ActiveInvoke>()
  private readonly typingMembers = new Set<string>()
  private speakQueue: string[] = []
  private handQueue: string[] = []
  private closedFlag: boolean

  private constructor(
    readonly roomId: string,
    private readonly sink: RoomEventSink,
    initialClosed: boolean,
  ) {
    this.closedFlag = initialClosed
  }

  /** 由管理器按房间当前持久状态创建 */
  static restore(roomId: string, sink: RoomEventSink, initialClosed: boolean): RoomSession {
    return new RoomSession(roomId, sink, initialClosed)
  }

  isOpen(): boolean {
    return !this.closedFlag
  }

  /**
   * 登记一次进行中的分身发言。
   * closed 房间拒收一切生成类指令（仅允许导出等只读操作）。
   */
  registerInvoke(input: {
    invokeId: string
    personaId: string
    controller: AbortController
    messageIds?: string[]
  }): boolean {
    if (this.closedFlag) return false
    this.active.set(input.invokeId, {
      invokeId: input.invokeId,
      personaId: input.personaId,
      controller: input.controller,
      messageIds: input.messageIds ?? [],
    })
    this.broadcastQueue()
    return true
  }

  getInvoke(invokeId: string): ActiveInvoke | undefined {
    return this.active.get(invokeId)
  }

  /** invoke 终了（done/failed/aborted 已处理后）摘除句柄 */
  unregisterInvoke(invokeId: string): void {
    if (this.active.delete(invokeId)) this.broadcastQueue()
  }

  /**
   * 真中止：透传到底层 fetch signal（R-03）。
   * 返回被命中的 invoke（含半截消息 id），未命中返回 null。
   */
  abortInvoke(invokeId: string): ActiveInvoke | null {
    const item = this.active.get(invokeId)
    if (!item) return null
    item.controller.abort()
    this.active.delete(invokeId)
    this.broadcastQueue()
    return item
  }

  /** 中止本房间全部进行中生成，返回被中止项（半截草稿由上层逐条置 aborted） */
  abortAll(): ActiveInvoke[] {
    const items = [...this.active.values()]
    for (const item of items) item.controller.abort()
    this.active.clear()
    if (items.length > 0) this.broadcastQueue()
    return items
  }

  hasActiveInvokes(): boolean {
    return this.active.size > 0
  }

  activeInvokeIds(): string[] {
    return [...this.active.keys()]
  }

  /* ------------------------------ typing 让路 ------------------------------ */

  /** 真人输入指示：返回状态是否发生变化（避免重复广播） */
  setTyping(memberId: string, typing: boolean): boolean {
    const was = this.typingMembers.has(memberId)
    if (typing === was) return false
    if (typing) this.typingMembers.add(memberId)
    else this.typingMembers.delete(memberId)
    this.sink.emit('presence', {
      memberId,
      status: typing ? 'typing' : 'online',
      memberKind: 'human',
    })
    return true
  }

  /** 任意真人正在输入 → 队列派发让路（正在流的不打断，R-02） */
  anyHumanTyping(): boolean {
    return this.typingMembers.size > 0
  }

  /* -------------------------------- 队列 -------------------------------- */

  setSpeakQueue(personaIds: string[]): void {
    this.speakQueue = [...personaIds]
    this.broadcastQueue()
  }

  raiseHand(memberId: string): void {
    if (!this.handQueue.includes(memberId)) {
      this.handQueue.push(memberId)
      this.broadcastQueue()
    }
  }

  lowerHand(memberId: string): void {
    const next = this.handQueue.filter((id) => id !== memberId)
    if (next.length !== this.handQueue.length) {
      this.handQueue = next
      this.broadcastQueue()
    }
  }

  private broadcastQueue(): void {
    this.sink.emit('queue', { speak: this.speakQueue, hands: this.handQueue })
  }

  /* ------------------------------- 状态流转 ------------------------------- */

  /** 房间关闭：拒收新 invoke 并真中止全部进行中生成 */
  close(): ActiveInvoke[] {
    this.closedFlag = true
    return this.abortAll()
  }
}

/**
 * 房间会话注册表：open 房间按需惰性创建并缓存；
 * 进程重启后 streaming 消息已在启动引导复位为 aborted，
 * 会话首次创建时以持久层的房间状态为初始态。
 */
export class RoomSessionManager {
  private readonly sessions = new Map<string, RoomSession>()

  constructor(
    private readonly repos: Repositories,
    private readonly sinkFactory: (roomId: string) => RoomEventSink,
  ) {}

  /** 取房间会话；房间不存在返回 null（WS 建连/REST 触发均据此 404） */
  getOrCreate(roomId: string): RoomSession | null {
    const cached = this.sessions.get(roomId)
    if (cached) return cached
    const room = this.repos.rooms.get(roomId)
    if (!room) return null
    const session = RoomSession.restore(roomId, this.sinkFactory(roomId), room.status !== 'open')
    this.sessions.set(roomId, session)
    return session
  }

  get(roomId: string): RoomSession | undefined {
    return this.sessions.get(roomId)
  }

  /** 取房间事件出口（REST 侧在没有缓存会话时也能向频道推消息） */
  sink(roomId: string): RoomEventSink {
    return this.sinkFactory(roomId)
  }

  /** 关闭房间：持久状态流转 + 会话内进行中 invoke 全部真中止 + 广播关闭 */
  closeRoom(roomId: string): RoomSession | null {
    const room = this.repos.rooms.get(roomId)
    if (!room || room.status !== 'open') return null
    this.repos.rooms.setStatus(roomId, 'closed')
    const session = this.sessions.get(roomId) ?? this.getOrCreate(roomId)
    session?.close()
    this.broadcastRoomUpdated(roomId)
    return session ?? null
  }

  /** 房间资料/设置变更后向在连客户端推送最新房间状态 */
  broadcastRoomUpdated(roomId: string): void {
    const room = this.repos.rooms.get(roomId)
    if (!room) return
    this.sinkFactory(roomId).emit('room.updated', { room: toRoomDto(room) })
  }
}
