import type { Server, ServerWebSocket, WebSocketHandler } from 'bun'
import type { Repositories } from '@zebby/db'
import {
  clientOpSchema,
  type BroadcastEvent,
  type ClientOp,
} from '@zebby/shared'
import { RoomSessionManager, type RoomEventSink } from '../session/room-session.js'
import { LOCAL_PROFILE_ID } from '../domain.js'
import { toMessageDto, toRoomDto, toRoomMemberDto } from '../serializers.js'

/** 单连接挂载数据 */
export interface WSData {
  roomId: string
  helloed: boolean
  pingTimer?: ReturnType<typeof setInterval>
}

/** 增量事件窗容量：断线超出窗口则改发全量 snapshot 兜底 */
const RING_CAP = 200
/** snapshot 携带的历史消息条数 */
const SNAPSHOT_LIMIT = 50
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

  constructor(private readonly repos: Repositories) {
    this.manager = new RoomSessionManager(repos, (roomId) => this.sinkFor(roomId))
  }

  /** HTTP 面升级入口：/ws/room/:roomId；返回 undefined 表示已接管升级 */
  handleUpgrade(req: Request, server: Server<WSData>, roomId: string): Response | undefined {
    if (!roomId) return new Response('room id required', { status: 400 })
    if (server.upgrade(req, { data: { roomId, helloed: false } satisfies WSData })) {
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
            this.withHumanMember(ws.data.roomId, (memberId) =>
              this.manager.get(ws.data.roomId)?.setTyping(memberId, op.state),
            )
            break
          case 'raise_hand':
            this.withHumanMember(ws.data.roomId, (memberId) =>
              this.manager.get(ws.data.roomId)?.raiseHand(memberId),
            )
            break
          case 'abort':
            this.onAbort(ws, op)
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

    close: (ws) => {
      this.onLeave(ws)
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

    // 本地真人上线
    const member = this.repos.roomMembers
      .listByRoom(roomId)
      .find((m) => m.userId === LOCAL_PROFILE_ID)
    if (member) {
      this.repos.roomMembers.setOnline(member.id, true)
      this.dispatch(roomId, 'presence', {
        memberId: member.id,
        status: 'online',
        memberKind: 'human',
        displayName: member.displayName,
      })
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
      this.sendTo(ws, {
        eventId: this.nextId(channel),
        event: 'snapshot',
        payload: {
          serverTs: Date.now(),
          room: toRoomDto(room),
          members: this.repos.roomMembers.listByRoom(roomId).map(toRoomMemberDto),
          messages: this.repos.messages.listLatest(roomId, SNAPSHOT_LIMIT).map(toMessageDto),
          threadCounts: this.repos.messages.threadCounts(roomId),
        },
      })
    }
  }

  private onLeave(ws: ServerWebSocket<WSData>): void {
    if (ws.data.pingTimer) {
      clearInterval(ws.data.pingTimer)
      ws.data.pingTimer = undefined
    }
    if (!ws.data.helloed) return
    const roomId = ws.data.roomId
    const channel = this.channels.get(roomId)
    channel?.sockets.delete(ws)

    const member = this.repos.roomMembers
      .listByRoom(roomId)
      .find((m) => m.userId === LOCAL_PROFILE_ID)
    if (member) {
      this.repos.roomMembers.setOnline(member.id, false)
      this.dispatch(roomId, 'presence', {
        memberId: member.id,
        status: 'offline',
        memberKind: 'human',
        displayName: member.displayName,
      })
    }
  }

  private onAbort(ws: ServerWebSocket<WSData>, op: Extract<ClientOp, { op: 'abort' }>): void {
    const session = this.manager.get(ws.data.roomId)
    if (!session) return
    // 半截消息的 aborted 落账由发言链路统一处理（register 时绑定 messageIds）
    if (op.invokeId) session.abortInvoke(op.invokeId)
    else session.abortAll()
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

  private withHumanMember(roomId: string, fn: (memberId: string) => void): void {
    const member = this.repos.roomMembers
      .listByRoom(roomId)
      .find((m) => m.userId === LOCAL_PROFILE_ID)
    if (member) fn(member.id)
  }
}
