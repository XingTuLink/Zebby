import { useEffect, useRef, useState } from 'react'
import type { BroadcastEvent, ClientOp, ServerEvent } from '@zebby/shared'

interface ChannelHandlers {
  onSnapshot: (payload: Extract<ServerEvent, { event: 'snapshot' }>['payload']) => void
  onBroadcast: (event: BroadcastEvent) => void
}

/** 重连退避上限 10s */
const MAX_BACKOFF_MS = 10_000

/**
 * 房间 WS 频道：
 * - 断线指数退避重连（1s→2s→4s…封顶 10s）
 * - 重连带最后收到的 eventId，命中服务端事件窗只收增量，否则重下快照
 */
export function useRoomChannel(
  roomId: string | undefined,
  handlers: ChannelHandlers,
): { connected: boolean; send: (op: ClientOp) => void } {
  const [connected, setConnected] = useState(false)
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers
  const sendRef = useRef<(op: ClientOp) => void>(() => {})

  useEffect(() => {
    if (!roomId) return
    let ws: WebSocket | null = null
    let closedByHook = false
    let retry = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastEventId: number | undefined

    const deliver = (event: ServerEvent) => {
      if (event.event === 'snapshot') {
        lastEventId = event.eventId
        setConnected(true)
        handlersRef.current.onSnapshot(event.payload)
      } else if (event.event === 'replay') {
        setConnected(true)
        for (const past of event.payload.events) {
          lastEventId = Math.max(lastEventId ?? 0, past.eventId)
          handlersRef.current.onBroadcast(past)
        }
      } else {
        lastEventId = event.eventId
        handlersRef.current.onBroadcast(event)
      }
    }

    const connect = () => {
      const socket = new WebSocket(
        `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws/room/${roomId}`,
      )
      ws = socket

      socket.onopen = () => {
        retry = 0
        const hello: ClientOp = {
          op: 'hello',
          clientTs: Date.now(),
          ...(lastEventId !== undefined ? { lastEventId } : {}),
        }
        socket.send(JSON.stringify(hello))
      }
      socket.onmessage = (ev) => {
        try {
          deliver(JSON.parse(ev.data as string) as ServerEvent)
        } catch {
          // 坏帧忽略，频道错误事件不影响后续
        }
      }
      socket.onerror = () => {
        // 紧随其后会触发 onclose，统一在 close 里重连
        socket.close()
      }
      socket.onclose = () => {
        setConnected(false)
        if (closedByHook) return
        const delay = Math.min(1000 * 2 ** retry, MAX_BACKOFF_MS)
        retry += 1
        timer = setTimeout(connect, delay)
      }
    }

    sendRef.current = (op: ClientOp) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(op))
    }

    connect()
    return () => {
      closedByHook = true
      if (timer) clearTimeout(timer)
      ws?.close()
    }
  }, [roomId])

  return { connected, send: (op) => sendRef.current(op) }
}
