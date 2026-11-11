import type { BroadcastEvent, LifecycleMember, RoomEventKind } from '@zebby/shared'
import type { Repositories } from '@zebby/db'
import { decorateMembersWithAvatars, toBoardItemDto, toRoomDto, toRoomMemberDto } from '../serializers.js'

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

/** 等待边界合并的席位生命周期事件 */
interface PendingLifecycle extends LifecycleMember {
  kind: RoomEventKind
}

/** 异常断线后的重连宽限：超时未归才判退会 */
const DEFAULT_RECONNECT_GRACE_MS = 45_000

interface SessionDeps {
  repos?: Repositories
  graceMs?: number
  /** 生命周期批贴条后的钩子（会议模式由边界秘书接管播报）；异常不得影响实时链路 */
  onLifecycleBoundary?: (
    roomId: string,
    batch: { joins: LifecycleMember[]; leaves: LifecycleMember[] },
  ) => void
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
  /** 席位 -> 其名下全部在连连接（同一真人可有多标签页，引用计数） */
  private readonly connections = new Map<string, Set<string>>()
  /** 异常断线宽限中的席位 */
  private readonly reconnecting = new Set<string>()
  private readonly graceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 已向房间贴条宣布在场的席位（批处理抵消判定基准） */
  private readonly announcedPresent = new Set<string>()
  /** 最近一次席位描述，退会贴条需要名字 */
  private readonly memberInfo = new Map<string, LifecycleMember>()
  private readonly pendingLifecycle: PendingLifecycle[] = []
  /** 自动接龙链中止回调（关房/全部中止时触发，阻止后续分身启动） */
  private readonly chainAborts = new Set<() => void>()
  private closing = false

  private constructor(
    readonly roomId: string,
    private readonly sink: RoomEventSink,
    initialClosed: boolean,
    private readonly deps: SessionDeps = {},
  ) {
    this.closedFlag = initialClosed
  }

  /** 由管理器按房间当前持久状态创建 */
  static restore(
    roomId: string,
    sink: RoomEventSink,
    initialClosed: boolean,
    deps: SessionDeps = {},
  ): RoomSession {
    return new RoomSession(roomId, sink, initialClosed, deps)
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

  /**
   * 同一 invoke 的后续轮次消息登记到同一句柄：
   * 中止时上层据此把未收口的多轮消息一并置为 aborted。
   */
  appendInvokeMessage(invokeId: string, messageId: string): void {
    const item = this.active.get(invokeId)
    if (item && !item.messageIds.includes(messageId)) item.messageIds.push(messageId)
  }

  /** invoke 终了（done/failed/aborted 已处理后）摘除句柄 */
  unregisterInvoke(invokeId: string): void {
    if (this.active.delete(invokeId)) this.onInvokeSettled()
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
    this.onInvokeSettled()
    return item
  }

  /** 中止本房间全部进行中生成，返回被中止项（半截草稿由上层逐条置 aborted） */
  abortAll(): ActiveInvoke[] {
    this.abortChains()
    const items = [...this.active.values()]
    for (const item of items) item.controller.abort()
    this.active.clear()
    if (items.length > 0) this.onInvokeSettled()
    return items
  }

  /**
   * 中止指定分身进行中的全部生成。
   * 用于真人插话打断主持人：已流出的半截由发言链路自行收口。
   */
  abortPersona(personaId: string): ActiveInvoke[] {
    const items = [...this.active.values()].filter((i) => i.personaId === personaId)
    for (const item of items) {
      item.controller.abort()
      this.active.delete(item.invokeId)
    }
    if (items.length > 0) this.onInvokeSettled()
    return items
  }

  /**
   * 登记自动接龙链的中止回调：abortAll/关房时除中止当前生成外，
   * 还要阻止队列里尚未开始的分身继续启动。返回注销函数。
   */
  registerChainAbort(onAbort: () => void): () => void {
    this.chainAborts.add(onAbort)
    return () => {
      this.chainAborts.delete(onAbort)
    }
  }

  private abortChains(): void {
    for (const cb of this.chainAborts) cb()
    this.chainAborts.clear()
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

  /**
   * 主持人提议的待场顺序（分身 id）。当前版本仅用于广播可见性，
   * 实际发言由 invoke 链路登记；后续主持人动作白名单接入后可写入此队列。
   */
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

  /** 真人发言后自动放下举手 */
  clearHand(memberId: string): void {
    this.lowerHand(memberId)
  }

  handRaised(memberId: string): boolean {
    return this.handQueue.includes(memberId)
  }

  /** 发言顺序：正在生成的分身按登记序在前，主持人待场队列补后 */
  currentSpeakOrder(): string[] {
    const speaking = [...this.active.values()].map((i) => i.personaId)
    const seen = new Set(speaking)
    for (const id of this.speakQueue) {
      if (!seen.has(id)) {
        speaking.push(id)
        seen.add(id)
      }
    }
    return speaking
  }

  private broadcastQueue(): void {
    this.sink.emit('queue', { speak: this.currentSpeakOrder(), hands: [...this.handQueue] })
  }

  /* --------------------------- 席位进出与重连 --------------------------- */

  /**
   * 一个连接建立握手并归属到席位。
   * 同一席位多连接引用计数：首个连接才触发上线；宽限期内回归记为重连而非退会+新入会。
   */
  attachConnection(member: LifecycleMember, connId: string): void {
    if (this.closedFlag) return
    let conns = this.connections.get(member.memberId)
    const firstConn = !conns || conns.size === 0
    if (!conns) {
      conns = new Set()
      this.connections.set(member.memberId, conns)
    }
    conns.add(connId)
    if (!firstConn) return

    this.memberInfo.set(member.memberId, member)
    if (this.reconnecting.has(member.memberId)) {
      // 宽限期内回归：撤销退会计时，记重连（不产生退会贴条）
      this.clearGrace(member.memberId)
      this.reconnecting.delete(member.memberId)
      this.deps.repos?.roomMembers.setOnline(member.memberId, true)
      this.emitPresence(member, 'online')
      this.recordEvent('member.reconnect', member)
      this.enqueueLifecycle({ kind: 'member.reconnect', ...member })
    } else {
      this.deps.repos?.roomMembers.setOnline(member.memberId, true)
      this.emitPresence(member, 'online')
      this.recordEvent('member.join', member)
      this.enqueueLifecycle({ kind: 'member.join', ...member })
    }
    this.resumeSuspendedBoard(member.memberId)
  }

  /**
   * 一个连接断开。
   * @param abnormal true=异常断线（网络抖动），进入重连宽限；false=正常离席，立即判退
   */
  detachConnection(member: LifecycleMember, connId: string, abnormal: boolean): void {
    const conns = this.connections.get(member.memberId)
    if (!conns) return
    conns.delete(connId)
    if (conns.size > 0) return
    this.connections.delete(member.memberId)
    this.memberInfo.set(member.memberId, member)

    if (!abnormal) {
      this.finalizeLeave(member)
      return
    }
    if (this.reconnecting.has(member.memberId) || this.closedFlag) return
    this.reconnecting.add(member.memberId)
    this.emitPresence(member, 'reconnecting')
    const timer = setTimeout(() => {
      if (!this.reconnecting.has(member.memberId)) return
      this.graceTimers.delete(member.memberId)
      this.reconnecting.delete(member.memberId)
      this.finalizeLeave(member)
    }, this.deps.graceMs ?? DEFAULT_RECONNECT_GRACE_MS)
    timer.unref?.()
    this.graceTimers.set(member.memberId, timer)
  }

  isReconnecting(memberId: string): boolean {
    return this.reconnecting.has(memberId)
  }

  private finalizeLeave(member: LifecycleMember): void {
    this.clearGrace(member.memberId)
    this.reconnecting.delete(member.memberId)
    if (this.closedFlag) return
    this.deps.repos?.roomMembers.setOnline(member.memberId, false)
    // 其名下进行中/待处理事项自动挂起（重连或再入会时恢复）
    const suspended = this.deps.repos?.boardItems.suspendOwnedByLeave(
      this.roomId,
      member.memberId,
      `成员「${member.displayName}」退会，自动挂起`,
    )
    this.emitPresence(member, 'offline')
    this.recordEvent('member.leave', member)
    this.enqueueLifecycle({ kind: 'member.leave', ...member })
    if (suspended && suspended.length > 0) this.emitBoard()
  }

  /** 入会/重连：恢复该成员退会期间被挂起的名下事项 */
  private resumeSuspendedBoard(memberId: string): void {
    const repo = this.deps.repos?.boardItems
    if (!repo) return
    const items = repo.listByRoom(this.roomId).filter(
      (i) => i.status === 'suspended' && i.assigneeKind === 'account' && i.assigneeRef === memberId,
    )
    if (items.length === 0) return
    for (const item of items) repo.patch(item.id, { status: 'pending' })
    this.emitBoard()
  }

  /** 向频道下发会议待办全量（含已处理，客户端整体替换） */
  emitBoard(): void {
    const repo = this.deps.repos?.boardItems
    const actors = repo?.listDecidedActors(this.roomId) ?? new Map<string, string>()
    const items = repo
      ?.listByRoom(this.roomId, { includeDecided: true })
      .map((row) => toBoardItemDto(row, actors.get(row.id) ?? null))
    this.sink.emit('board.updated', { items: items ?? [] })
  }

  private clearGrace(memberId: string): void {
    const timer = this.graceTimers.get(memberId)
    if (timer) {
      clearTimeout(timer)
      this.graceTimers.delete(memberId)
    }
  }

  private emitPresence(
    member: LifecycleMember,
    status: 'online' | 'offline' | 'reconnecting',
  ): void {
    this.sink.emit('presence', {
      memberId: member.memberId,
      status,
      memberKind: member.memberKind,
      displayName: member.displayName,
    })
  }

  private recordEvent(kind: RoomEventKind, member: LifecycleMember): void {
    try {
      this.deps.repos?.eventLogs.append({ roomId: this.roomId, kind, payload: member })
    } catch (err) {
      // 审计落库失败不毁实时链路
      console.error('[zebby-server] event_log append failed:', err)
    }
  }

  /** 生命周期事件入队：无进行中发言立即贴条，否则攒到发言边界 */
  private enqueueLifecycle(event: PendingLifecycle): void {
    if (this.closing) return
    this.pendingLifecycle.push(event)
    if (this.active.size === 0) this.flushLifecycle()
  }

  /**
   * 发言边界：把攒住的进出事件抵消合并成一条贴条。
   * 以「入批前是否已宣布在场」为基准做净状态判定：
   * 入会后又退会、退会后重连，同批内一律抵消，不打扰讨论。
   */
  private flushLifecycle(): void {
    if (this.closing || this.pendingLifecycle.length === 0) {
      this.pendingLifecycle.length = 0
      return
    }
    const pending = this.pendingLifecycle.splice(0, this.pendingLifecycle.length)
    // 每席位只看本批净状态（true=在场），顺序按首次出现，避免重复贴条
    const order: string[] = []
    const state = new Map<string, boolean>()
    for (const ev of pending) {
      if (!state.has(ev.memberId)) order.push(ev.memberId)
      state.set(ev.memberId, ev.kind === 'member.leave' ? false : true)
    }
    const joins: LifecycleMember[] = []
    const leaves: LifecycleMember[] = []
    for (const memberId of order) {
      const now = state.get(memberId)!
      const before = this.announcedPresent.has(memberId)
      if (now === before) continue
      const info = pending.find((ev) => ev.memberId === memberId)!
      if (now) {
        joins.push(info)
        this.announcedPresent.add(memberId)
      } else {
        leaves.push(info)
        this.announcedPresent.delete(memberId)
      }
    }
    if (joins.length === 0 && leaves.length === 0) return
    this.sink.emit('room.event.batch', { at: Date.now(), joins, leaves })
    try {
      this.deps.onLifecycleBoundary?.(this.roomId, { joins, leaves })
    } catch (err) {
      console.error('[zebby-server] lifecycle boundary hook failed:', err)
    }
  }

  /** invoke 数量可能归零的路径统一收口：队列态刷新 + 边界贴条 */
  private onInvokeSettled(): void {
    this.broadcastQueue()
    if (this.active.size === 0) this.flushLifecycle()
  }

  /* ------------------------------- 状态流转 ------------------------------- */

  /** 房间关闭：拒收新 invoke 并真中止全部进行中生成 */
  close(): ActiveInvoke[] {
    this.closing = true
    this.closedFlag = true
    for (const timer of this.graceTimers.values()) clearTimeout(timer)
    this.graceTimers.clear()
    this.reconnecting.clear()
    this.connections.clear()
    this.pendingLifecycle.length = 0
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
  private lifecycleHook: SessionDeps['onLifecycleBoundary']

  constructor(
    private readonly repos: Repositories,
    private readonly sinkFactory: (roomId: string) => RoomEventSink,
    private readonly options: { graceMs?: number } = {},
  ) {}

  /** 注册生命周期边界钩子（进程启动时由边界秘书挂入；须在任何会话创建前设置） */
  setLifecycleHook(hook: NonNullable<SessionDeps['onLifecycleBoundary']>): void {
    this.lifecycleHook = hook
  }

  /** 取房间会话；房间不存在返回 null（WS 建连/REST 触发均据此 404） */
  getOrCreate(roomId: string): RoomSession | null {
    const cached = this.sessions.get(roomId)
    if (cached) return cached
    const room = this.repos.rooms.get(roomId)
    if (!room) return null
    const session = RoomSession.restore(roomId, this.sinkFactory(roomId), room.status !== 'open', {
      repos: this.repos,
      graceMs: this.options.graceMs,
      onLifecycleBoundary: this.lifecycleHook,
    })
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

  /** 席位增删后向在连客户端推送最新成员列表 */
  broadcastMembers(roomId: string): void {
    const rows = this.repos.roomMembers.listByRoom(roomId)
    this.sinkFactory(roomId).emit('members.updated', {
      members: decorateMembersWithAvatars(rows, this.repos),
    })
  }
}
