import type { Server, ServerWebSocket, WebSocketHandler } from 'bun'
import { randomUUID } from 'node:crypto'
import type { Repositories } from '@zebby/db'
import {
  clientOpSchema,
  type BroadcastEvent,
  type ClientOp,
  type LifecycleMember,
  type SessionKind,
} from '@zebby/shared'
import { RoomSessionManager, type RoomEventSink } from '../session/room-session.js'
import type { InvokeService } from '../speech/invoke.js'
import { SESSION_COOKIE, parseCookie, resolveSession } from '../auth/session.js'
import { canSeeRoom, roomUnlocked } from '../domain/access.js'
import { toConfigProposalDto } from '../domain/config-center.js'
import type { TaskProposalStore } from '../domain/task-proposal.js'
import {
  decorateMembersWithAvatars,
  toBoardItemDto,
  toEvidenceDto,
  toMessageDto,
  toRoomDto,
  toRoomMemberDto,
  toWriteProposalDto,
} from '../serializers.js'

/** 连接归属的会话身份：账号会话按 user 认席位，访客会话按席位直认 */
interface WsIdentity {
  kind: SessionKind
  userId: string | null
  memberId: string | null
}

/** 单连接挂载数据 */
export interface WSData {
  roomId: string
  connId: string
  helloed: boolean
  identity: WsIdentity
  /** 握手后归属的席位；未握手为 undefined */
  member?: LifecycleMember
  pingTimer?: ReturnType<typeof setInterval>
}

/** 增量事件窗容量：断线超出窗口则改发全量 snapshot 兜底 */
const RING_CAP = 200
/** snapshot 携带的历史消息条数 */
const SNAPSHOT_LIMIT = 50
/** snapshot 携带的旁观批注条数 */
const SNAPSHOT_COMMENT_LIMIT = 50
/** 20 秒一次协议层 ping；连接死亡由下一次发送失败/对端关闭收敛 */
const PING_INTERVAL_MS = 20_000

interface ChannelRoom {
  sockets: Set<ServerWebSocket<WSData>>
  seq: number
  ring: BroadcastEvent[]
}

/**
 * 房间 WS 频道枢纽：
 * - 每房间单调 eventId + 内存增量事件窗
 * - hello 握手后订阅：命中事件窗发 replay，否则发 snapshot 兜底
 * - 出站事件统一在此扇出，inbound 为会话领域操作
 */
export class RoomHub {
  readonly manager: RoomSessionManager
  private readonly channels = new Map<string, ChannelRoom>()
  /** 发言主链路：index.ts 创建 InvokeService 后回注，用于 WS 端提交真人决策 */
  private invoker: InvokeService | null = null
  /** 待确认任务草案：新建连接时随快照补发，避免刷新后丢失弹窗 */
  private taskProposals: TaskProposalStore | null = null

  constructor(private readonly repos: Repositories) {
    this.manager = new RoomSessionManager(repos, (roomId) => this.sinkFor(roomId))
  }

  /** 由 index.ts 在 InvokeService 实例化后调用，打破构造顺序循环 */
  setInvoker(invoker: InvokeService): void {
    this.invoker = invoker
  }

  /** 由 index.ts 注入任务提案存储；缺省时快照不带 taskProposals */
  setTaskProposals(store: TaskProposalStore): void {
    this.taskProposals = store
  }

  /** HTTP 面升级入口：/ws/room/:roomId；返回 undefined 表示已接管升级 */
  handleUpgrade(req: Request, server: Server<WSData>, roomId: string): Response | undefined {
    if (!roomId) return new Response('room id required', { status: 400 })
    // 身份来自会话 cookie：无有效会话不得建连
    const token = parseCookie(req.headers.get('cookie'), SESSION_COOKIE)
    const session = resolveSession(this.repos, token)
    if (!session) return new Response('unauthorized', { status: 401 })
    // 账号禁用会话立即失效；房间不存在或不在可见范围一律 404（访客只认绑定房间）
    const user =
      session.kind === 'account' && session.userId
        ? this.repos.users.get(session.userId)
        : null
    if (session.kind === 'account' && (!user || user.status !== 'active')) {
      return new Response('unauthorized', { status: 401 })
    }
    const room = this.repos.rooms.get(roomId)
    if (!room || !canSeeRoom(this.repos, room, session, user)) {
      return new Response('not_found', { status: 404 })
    }
    // 房间已设入口口令且账号会话未解锁时拒绝建连；房主与访客会话豁免
    if (session.kind === 'account' && room.passwordHash) {
      const isHost = session.userId !== null && room.createdBy === session.userId
      if (!isHost && !roomUnlocked(session, room.id)) {
        return new Response('password_required', { status: 403 })
      }
    }
    const identity: WsIdentity = {
      kind: session.kind,
      userId: session.userId,
      memberId: session.memberId,
    }
    if (
      server.upgrade(req, {
        data: { roomId, connId: randomUUID(), helloed: false, identity } satisfies WSData,
      })
    ) {
      return undefined
    }
    return new Response('websocket upgrade failed', { status: 400 })
  }

  readonly handler: WebSocketHandler<WSData> = {
    message: (ws, raw) => {
      if (typeof raw !== 'string') {
        this.closeWithError(ws, 1003, 'text_only')
        return
      }
      let json: unknown
      try {
        json = JSON.parse(raw)
      } catch {
        // 坏帧不毁连接：回错误事件，客户端仍可补发 hello
        this.sendError(ws, 'bad_request', 'error.badRequest')
        return
      }
      const parsed = clientOpSchema.safeParse(json)
      if (!parsed.success) {
        this.sendError(ws, 'bad_request', 'error.badRequest', parsed.error.issues)
        return
      }
      const op = parsed.data
      if (!ws.data.helloed && op.op !== 'hello') {
        this.closeWithError(ws, 1002, 'hello_required')
        return
      }
      try {
        switch (op.op) {
          case 'hello':
            this.onHello(ws, op)
            break
          case 'typing':
            if (ws.data.member) {
              this.manager
                .get(ws.data.roomId)
                ?.setTyping(ws.data.member.memberId, op.state)
            }
            break
          case 'raise_hand':
            if (ws.data.member) {
              this.manager.get(ws.data.roomId)?.raiseHand(ws.data.member.memberId)
            }
            break
          case 'lower_hand':
            if (ws.data.member) {
              this.manager.get(ws.data.roomId)?.lowerHand(ws.data.member.memberId)
            }
            break
          case 'abort':
            this.onAbort(ws, op)
            break
          case 'decision.submit':
            this.onDecisionSubmit(ws, op)
            break
          case 'ack':
            // 纯接收确认：补发只由 hello.lastEventId 驱动，无需动作
            break
        }
      } catch (err) {
        console.error('[zebby-server] ws op failed:', err)
        this.sendError(ws, 'internal_error', 'error.internal')
      }
    },

    close: (ws, code) => {
      this.onLeave(ws, code)
    },
  }

  /* ------------------------------- 握手/离席 ------------------------------- */

  private onHello(ws: ServerWebSocket<WSData>, op: Extract<ClientOp, { op: 'hello' }>): void {
    const roomId = ws.data.roomId
    const session = this.manager.getOrCreate(roomId)
    if (!session) {
      this.closeWithError(ws, 1008, 'room_not_found')
      return
    }
    ws.data.helloed = true
    const channel = this.channelFor(roomId)
    // 先订阅再构建基线，避免窗口期事件丢失（进程单线程，构建为同步读）
    channel.sockets.add(ws)

    this.startHeartbeat(ws)

    // 按会话身份认领本室席位：账号会话按 user 匹配，访客会话直接按席位 id
    const identity = ws.data.identity
    const memberRow = identity.memberId
      ? this.repos.roomMembers.get(identity.memberId)
      : identity.userId
        ? this.repos.roomMembers.listByRoom(roomId).find((m) => m.userId === identity.userId)
        : undefined
    if (memberRow && memberRow.roomId === roomId && !memberRow.leftAt) {
      const member: LifecycleMember = {
        memberId: memberRow.id,
        memberKind: memberRow.memberKind,
        displayName: memberRow.displayName,
      }
      ws.data.member = member
      session.attachConnection(member, ws.data.connId)
    }

    const last = op.lastEventId
    if (
      last !== undefined &&
      last >= (channel.ring[0]?.eventId ?? Number.POSITIVE_INFINITY) &&
      last <= channel.seq
    ) {
      const events = channel.ring.filter((e) => e.eventId > last)
      this.sendTo(ws, { eventId: this.nextId(channel), event: 'replay', payload: { events } })
    } else {
      const room = this.repos.rooms.get(roomId)
      if (!room) {
        this.closeWithError(ws, 1008, 'room_not_found')
        return
      }
      const members = this.repos.roomMembers.listByRoom(roomId)
      const boardActors = this.repos.boardItems.listDecidedActors(roomId)
      this.sendTo(ws, {
        eventId: this.nextId(channel),
        event: 'snapshot',
        payload: {
          serverTs: Date.now(),
          room: toRoomDto(room),
          members: decorateMembersWithAvatars(members, this.repos),
          messages: this.repos.messages.listLatest(roomId, SNAPSHOT_LIMIT).map(toMessageDto),
          comments: this.repos.messages
            .listComments(roomId, SNAPSHOT_COMMENT_LIMIT)
            .map(toMessageDto),
          threadCounts: this.repos.messages.threadCounts(roomId),
          board: this.repos.boardItems
            .listByRoom(roomId, { includeDecided: true })
            .map((row) => toBoardItemDto(row, boardActors.get(row.id) ?? null)),
          signals: {
            reactions: this.repos.signals.countsForRoom(roomId),
            personaTotals: this.repos.signals.totalsForPersonas(
              members.map((m) => m.personaId).filter((id): id is string => Boolean(id)),
            ),
          },
          evidences: this.repos.roomEvidences
            .listByRoom(roomId, SNAPSHOT_LIMIT)
            .map(toEvidenceDto),
          writeProposals: this.repos.roomWriteProposals
            .listPendingByRoom(roomId)
            .map(toWriteProposalDto),
          configProposals: this.repos.configProposals
            .listPendingByRoom(roomId)
            .map(toConfigProposalDto),
          taskProposals: this.taskProposals?.list(roomId) ?? [],
        },
      })
    }
  }

  private onLeave(ws: ServerWebSocket<WSData>, code: number): void {
    if (ws.data.pingTimer) {
      clearInterval(ws.data.pingTimer)
      ws.data.pingTimer = undefined
    }
    if (!ws.data.helloed) return
    const roomId = ws.data.roomId
    const channel = this.channels.get(roomId)
    channel?.sockets.delete(ws)

    // 1000 正常关闭 / 1001 端点离开按主动离席；其余关闭码（1006 异常断连等）进重连宽限
    const abnormal = code !== 1000 && code !== 1001
    const session = this.manager.get(roomId)
    if (ws.data.member && session) {
      session.detachConnection(ws.data.member, ws.data.connId, abnormal)
    }
  }

  /**
   * 房主移出席位：先向该席位的全部连接下发定向事件，再以正常关闭码收线
   * （close 回调按主动离席收敛在线态、看板挂起与书记播报）。
   */
  kickMember(roomId: string, memberId: string): void {
    const channel = this.channels.get(roomId)
    if (!channel) return
    for (const socket of [...channel.sockets]) {
      if (socket.data.member?.memberId !== memberId) continue
      this.sendTo(socket, {
        eventId: this.nextId(channel),
        event: 'member.kicked',
        payload: { memberId },
      })
      this.closeWithError(socket, 1000, 'kicked')
    }
  }

  private onAbort(ws: ServerWebSocket<WSData>, op: Extract<ClientOp, { op: 'abort' }>): void {
    const session = this.manager.get(ws.data.roomId)
    if (!session) return
    // 半截消息的 aborted 落账由发言链路统一处理（register 时绑定 messageIds）
    if (op.invokeId) session.abortInvoke(op.invokeId)
    else session.abortAll()
  }

  /** 真人提交 ask_user 决策：落库为真人消息并唤醒挂起的讨论循环 */
  private onDecisionSubmit(
    ws: ServerWebSocket<WSData>,
    op: Extract<ClientOp, { op: 'decision.submit' }>,
  ): void {
    const roomId = ws.data.roomId
    if (!this.invoker) return
    const identity = ws.data.identity
    const senderId = identity.kind === 'visitor' ? identity.memberId : identity.userId
    if (!senderId) return
    const text = `【决策】${op.question}\n选择：${op.selected.join('、')}`
    const row = this.repos.messages.create({
      roomId,
      senderKind: 'human',
      senderId,
      type: 'text',
      status: 'done',
      payloadJson: JSON.stringify({ type: 'text', text }),
    })
    this.sinkFor(roomId).emit('message.created', { message: toMessageDto(row) })
    this.invoker.resolveUserDecision(roomId, op.selected)
  }

  /* -------------------------------- 扇出 -------------------------------- */

  /** 供会话/REST 侧使用的事件出口 */
  sinkFor(roomId: string): RoomEventSink {
    return {
      emit: (event, payload) => this.dispatch(roomId, event, payload),
    }
  }

  /**
   * 事件出站唯一入口：载荷正确性由 RoomEventSink 的泛型签名在调用侧保证，
   * 此处跨判别联合分发，边界以 unknown 承接。
   */
  private dispatch(
    roomId: string,
    event: BroadcastEvent['event'],
    payload: unknown,
  ): void {
    const channel = this.channelFor(roomId)
    const envelope = {
      eventId: this.nextId(channel),
      event,
      payload,
    } as BroadcastEvent
    channel.ring.push(envelope)
    if (channel.ring.length > RING_CAP) channel.ring.shift()
    for (const socket of [...channel.sockets]) {
      this.sendTo(socket, envelope)
    }
  }

  private sendTo(socket: ServerWebSocket<WSData>, event: unknown): void {
    try {
      socket.send(JSON.stringify(event))
    } catch {
      // 已死连接发送失败：摘除并终止，close 回调会做离席收敛
      try {
        socket.terminate()
      } catch {
        // 忽略重复终止
      }
      this.channels.get(socket.data.roomId)?.sockets.delete(socket)
    }
  }

  private sendError(
    socket: ServerWebSocket<WSData>,
    code: string,
    messageKey: string,
    detail?: unknown,
  ): void {
    const channel = this.channelFor(socket.data.roomId)
    this.sendTo(socket, {
      eventId: this.nextId(channel),
      event: 'error',
      payload: { error: { code, messageKey, ...(detail === undefined ? {} : { detail }) } },
    })
  }

  private closeWithError(ws: ServerWebSocket<WSData>, code: number, reason: string): void {
    try {
      ws.close(code, reason)
    } catch {
      // 已关闭连接忽略
    }
  }

  private startHeartbeat(ws: ServerWebSocket<WSData>): void {
    const timer = setInterval(() => {
      try {
        ws.ping()
      } catch {
        try {
          ws.terminate()
        } catch {
          // 忽略
        }
      }
    }, PING_INTERVAL_MS)
    // 不阻止进程退出
    timer.unref?.()
    ws.data.pingTimer = timer
  }

  /* -------------------------------- 杂项 -------------------------------- */

  private channelFor(roomId: string): ChannelRoom {
    let channel = this.channels.get(roomId)
    if (!channel) {
      channel = { sockets: new Set(), seq: 0, ring: [] }
      this.channels.set(roomId, channel)
    }
    return channel
  }

  private nextId(channel: ChannelRoom): number {
    channel.seq += 1
    return channel.seq
  }
}
