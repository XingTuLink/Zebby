import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  Brain,
  ChevronDown,
  CircleStop,
  MessagesSquare,
  Quote as QuoteIcon,
  Reply as ReplyIcon,
  SendHorizontal,
  Users,
  X,
} from 'lucide-react'
import type {
  BroadcastEvent,
  MessageDto,
  Persona,
  RoomDto,
  RoomMemberDto,
} from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { useRoomChannel } from '../lib/useRoomChannel.js'
import { Avatar } from '../components/Avatar.js'
import { Markdown } from '../components/Markdown.js'
import { QuoteCards, type HumanRefMeta } from '../components/QuoteCard.js'
import { Badge, Button, EmptyState, TextArea } from '../components/ui.js'
import { cn } from '../components/ui.js'

type PresenceMap = Record<string, 'online' | 'offline' | 'typing'>

export function RoomPage() {
  const { roomId } = useParams<{ roomId: string }>()
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const [room, setRoom] = useState<RoomDto | null>(null)
  const [members, setMembers] = useState<RoomMemberDto[]>([])
  const [messages, setMessages] = useState<MessageDto[]>([])
  const [presence, setPresence] = useState<PresenceMap>({})
  const [error, setError] = useState<string | null>(null)
  const [threadCounts, setThreadCounts] = useState<Record<string, number>>({})
  const [quoteTargetId, setQuoteTargetId] = useState<string | null>(null)
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null)
  const [threadRootOpen, setThreadRootOpen] = useState<string | null>(null)
  const [popoverReplyId, setPopoverReplyId] = useState<string | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)

  const detailQuery = useQuery({
    queryKey: ['room', roomId],
    queryFn: () => api.getRoom(roomId!),
    enabled: Boolean(roomId),
  })
  const personasQuery = useQuery({ queryKey: ['personas'], queryFn: api.listPersonas })
  const profileQuery = useQuery({ queryKey: ['profile'], queryFn: api.getProfile })

  const personaById = useMemo(() => {
    const map = new Map<string, Persona>()
    for (const p of personasQuery.data ?? []) map.set(p.id, p)
    return map
  }, [personasQuery.data])

  const upsertMessage = useCallback((incoming: MessageDto) => {
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === incoming.id)
      if (idx === -1) {
        // 按创建序插入（snapshot 已正序，迟到的 created 追加）
        return [...prev, incoming].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
      }
      const next = [...prev]
      next[idx] = incoming
      return next
    })
  }, [])

  const onBroadcast = useCallback(
    (event: BroadcastEvent) => {
      switch (event.event) {
        case 'room.updated':
          setRoom(event.payload.room)
          if (event.payload.room.status !== 'open') {
            void queryClient.invalidateQueries({ queryKey: ['rooms'] })
          }
          break
        case 'message.created':
          upsertMessage(event.payload.message)
          break
        case 'message.delta':
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== event.payload.messageId) return m
              if (m.payload.type !== 'text' && m.payload.type !== 'quote') return m
              return {
                ...m,
                payload: { ...m.payload, text: m.payload.text + event.payload.textDelta },
              }
            }),
          )
          break
        case 'message.reasoning':
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== event.payload.messageId) return m
              if (m.payload.type !== 'text' && m.payload.type !== 'quote') return m
              return {
                ...m,
                payload: {
                  ...m.payload,
                  reasoning: (m.payload.reasoning ?? '') + event.payload.textDelta,
                },
              }
            }),
          )
          break
        case 'message.done':
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== event.payload.messageId) return m
              const p = event.payload
              let nextPayload = m.payload
              if (m.payload.type === 'text' || m.payload.type === 'quote') {
                if (p.refs && p.refs.length > 0) {
                  // 终态服务端确认引用：流式 text 载荷转为 quote 载荷
                  nextPayload = {
                    type: 'quote' as const,
                    text: p.text ?? m.payload.text,
                    refs: p.refs,
                    ...(m.payload.reasoning ? { reasoning: m.payload.reasoning } : {}),
                  }
                } else if (p.text !== undefined) {
                  nextPayload = { ...m.payload, text: p.text }
                }
              }
              return {
                ...m,
                payload: nextPayload,
                status: 'done' as const,
                tokensIn: p.tokensIn,
                tokensOut: p.tokensOut,
                cost: p.cost,
                costEstimated: p.costEstimated,
              }
            }),
          )
          break
        case 'message.aborted':
          setMessages((prev) =>
            prev.map((m) => (m.id === event.payload.messageId ? { ...m, status: 'aborted' as const } : m)),
          )
          break
        case 'message.failed':
          setMessages((prev) =>
            prev.map((m) => (m.id === event.payload.messageId ? { ...m, status: 'failed' as const } : m)),
          )
          break
        case 'presence':
          setPresence((prev) => ({ ...prev, [event.payload.memberId]: event.payload.status }))
          break
        default:
          // queue/board 等后续事件先忽略
          break
      }
    },
    [queryClient, upsertMessage],
  )

  const { connected, send } = useRoomChannel(roomId, {
    onSnapshot: (payload) => {
      setRoom(payload.room)
      setMembers(payload.members)
      setThreadCounts(payload.threadCounts ?? {})
      // 合并而非整体替换：已展开线程里加载的回复保留
      setMessages((prev) => {
        const byId = new Map(prev.map((m) => [m.id, m]))
        for (const m of payload.messages) byId.set(m.id, m)
        return [...byId.values()].sort(
          (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
        )
      })
      const next: PresenceMap = {}
      for (const m of payload.members) next[m.id] = m.online ? 'online' : 'offline'
      setPresence(next)
    },
    onBroadcast,
  })

  // REST 详情在首个 snapshot 前兜底；snapshot 后以实时态为准
  useEffect(() => {
    if (detailQuery.data && !room) {
      setRoom(detailQuery.data.room)
      setMembers(detailQuery.data.members)
    }
  }, [detailQuery.data, room])

  const messageById = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages])

  /** 解析任意消息的发言人信息（引用卡、回复抬头共用） */
  const resolveMeta = useCallback(
    (id: string): HumanRefMeta | undefined => {
      const x = messageById.get(id)
      if (!x) return undefined
      if (x.senderKind === 'human') {
        return {
          name: members.find((mm) => mm.userId === x.senderId)?.displayName ?? '',
          avatarRef: profileQuery.data?.avatarRef ?? null,
        }
      }
      if (x.personaId) {
        const seat = members.find((mm) => mm.personaId === x.personaId)
        return {
          name: seat?.displayName ?? personaById.get(x.personaId)?.name ?? '',
          avatarRef: personaById.get(x.personaId)?.avatarRef ?? null,
        }
      }
      return undefined
    },
    [messageById, members, personaById, profileQuery.data],
  )

  // 线程回复数：服务端 snapshot 计数与本地已加载回复取大
  const replyCountOf = useCallback(
    (rootId: string) => {
      const local = messages.reduce(
        (n, m) => (m.threadRootId === rootId ? n + 1 : n),
        0,
      )
      return Math.max(threadCounts[rootId] ?? 0, local)
    },
    [messages, threadCounts],
  )

  const streamingCount = messages.filter((m) => m.status === 'streaming').length
  const isClosed = room?.status !== 'open'
  const timelineRef = useRef<HTMLDivElement>(null)
  const threadScrollRef = useRef<HTMLDivElement>(null)
  const timeline = useMemo(() => messages.filter((m) => !m.threadRootId), [messages])
  const lastTimeline = timeline[timeline.length - 1]
  useEffect(() => {
    const el = timelineRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [
    lastTimeline?.id,
    (lastTimeline as { payload?: { text?: string } } | undefined)?.payload?.text,
    (lastTimeline as { payload?: { reasoning?: string } } | undefined)?.payload?.reasoning,
  ])

  const [draft, setDraft] = useState('')
  const typingSent = useRef(false)
  const flashError = (key: string) => setError(t(key))
  useEffect(() => {
    if (!error) return
    const timer = setTimeout(() => setError(null), 4000)
    return () => clearTimeout(timer)
  }, [error])

  const scrollMessageIntoView = useCallback((targetId: string, inThread: boolean) => {
    const doScroll = () => {
      const node = document.getElementById(`msg-${targetId}`)
      const container = inThread ? threadScrollRef.current : timelineRef.current
      if (node && container) {
        container.scrollTop +=
          node.getBoundingClientRect().top - container.getBoundingClientRect().top - 80
      }
    }
    requestAnimationFrame(() => requestAnimationFrame(doScroll))
  }, [])

  const jumpToMessage = useCallback(
    (targetId: string) => {
      const target = messageById.get(targetId)
      if (!target) return // 不在已加载范围：静默
      setHighlightId(targetId)
      if (target.threadRootId) {
        void openThread(target.threadRootId, targetId)
      } else {
        scrollMessageIntoView(targetId, false)
      }
      window.setTimeout(
        () => setHighlightId((cur) => (cur === targetId ? null : cur)),
        2000,
      )
    },
    // openThread 定义在下方，靠同一渲染周期闭包即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messageById, scrollMessageIntoView],
  )

  const openThread = useCallback(
    async (rootId: string, pendingId?: string) => {
      if (!roomId) return
      setThreadRootOpen(rootId)
      setPopoverReplyId(null)
      try {
        const data = await api.getThread(roomId, rootId)
        upsertMessage(data.root)
        for (const r of data.replies) upsertMessage(r)
        if (pendingId) scrollMessageIntoView(pendingId, true)
        else
          requestAnimationFrame(() => {
            const el = threadScrollRef.current
            if (el) el.scrollTop = el.scrollHeight
          })
      } catch {
        // 线程加载失败不打断阅读，浮层展示本地已有内容
      }
    },
    [roomId, upsertMessage, scrollMessageIntoView],
  )

  // Esc 关闭线程浮层
  useEffect(() => {
    if (!threadRootOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThreadRootOpen(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [threadRootOpen])

  async function submitMessage(
    text: string,
    opts: { refs?: string[]; replyToId?: string | null } = {},
  ): Promise<boolean> {
    if (!roomId || isClosed) return false
    try {
      const saved = await api.postMessage(roomId, {
        text,
        ...(opts.refs?.length ? { refs: opts.refs } : {}),
        ...(opts.replyToId ? { replyToId: opts.replyToId } : {}),
      })
      upsertMessage(saved)
      return true
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
      return false
    }
  }

  async function handleSend() {
    const text = draft.trim()
    if (!text || !roomId || isClosed) return
    setDraft('')
    send({ op: 'typing', state: false })
    typingSent.current = false
    const ok = await submitMessage(text, {
      refs: quoteTargetId ? [quoteTargetId] : undefined,
      replyToId: replyTargetId,
    })
    if (ok) {
      setQuoteTargetId(null)
      setReplyTargetId(null)
    } else {
      setDraft(text)
    }
  }

  async function handleInvoke(target: 'all' | string) {
    if (!roomId || isClosed) return
    try {
      await api.invoke(
        roomId,
        target === 'all' ? { target: 'all' } : { target: 'personas', personaIds: [target] },
      )
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  async function handleAbort() {
    if (!roomId) return
    try {
      await api.abort(roomId)
    } catch {
      // 中止失败不打断界面，进行中的流会随连接状态自然收口
    }
  }

  async function handleClose() {
    if (!roomId || !window.confirm(t('rooms.closeConfirm'))) return
    try {
      const detail = await api.closeRoom(roomId)
      setRoom(detail.room)
      void queryClient.invalidateQueries({ queryKey: ['rooms'] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  const personaMembers = members.filter((m) => m.memberKind === 'persona' && m.personaId)
  const chipTargetId = quoteTargetId ?? replyTargetId
  const chipMeta = chipTargetId ? resolveMeta(chipTargetId) : undefined
  const threadRoot = threadRootOpen ? messageById.get(threadRootOpen) : undefined
  const threadReplies = useMemo(
    () =>
      threadRootOpen
        ? messages
            .filter((m) => m.threadRootId === threadRootOpen)
            .sort((a, b) => a.createdAt - b.createdAt)
        : [],
    [messages, threadRootOpen],
  )

  if (detailQuery.isLoading && !room) {
    return <p className="text-sm text-secondary">{t('common.loading')}</p>
  }
  if (detailQuery.isError || !room || !roomId) {
    return (
      <EmptyState
        icon={<MessagesSquare size={32} strokeWidth={1.25} />}
        text={t('rooms.notFound')}
        action={
          <Link to="/">
            <Button variant="secondary">{t('rooms.backToList')}</Button>
          </Link>
        }
      />
    )
  }

  return (
    <div className="absolute inset-y-0 left-52 right-0 z-10 flex h-screen min-w-0 flex-col bg-page">
      {/* 头部 */}
      <header className="flex items-center gap-3 border-b border-line px-6 py-3.5">
        <Link
          to="/"
          className="rounded-button p-1.5 text-secondary transition-colors hover:bg-muted hover:text-content"
          aria-label={t('rooms.backToList')}
        >
          <ArrowLeft size={18} strokeWidth={1.5} />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[16px]">{room.title}</h1>
            {isClosed ? (
              <Badge>{t('rooms.statusClosed')}</Badge>
            ) : (
              <Badge tone="success">{t('rooms.statusOpen')}</Badge>
            )}
            {!connected ? <Badge tone="danger">{t('rooms.reconnecting')}</Badge> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Users size={13} strokeWidth={1.5} className="text-tertiary" />
            {personaMembers.map((m) => {
              const persona = m.personaId ? personaById.get(m.personaId) : undefined
              const state = presence[m.id]
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={isClosed}
                  onClick={() => m.personaId && void handleInvoke(m.personaId)}
                  title={t('rooms.invokePersona', { name: m.displayName })}
                  className={cn(
                    'flex items-center gap-1.5 rounded-pill border px-2 py-0.5 text-xs transition-colors duration-[180ms]',
                    isClosed
                      ? 'border-line text-tertiary'
                      : 'border-line text-secondary hover:border-accent hover:text-accent',
                  )}
                >
                  <Avatar avatarRef={persona?.avatarRef ?? null} size={18} />
                  <span>{m.displayName}</span>
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      state === 'typing'
                        ? 'bg-accent'
                        : state === 'online'
                          ? 'bg-success'
                          : 'bg-tertiary',
                    )}
                  />
                </button>
              )
            })}
          </div>
        </div>
        {streamingCount > 0 ? (
          <Button variant="danger" onClick={() => void handleAbort()}>
            <CircleStop size={15} strokeWidth={1.5} />
            {t('rooms.abortAll')}
          </Button>
        ) : null}
        {!isClosed ? (
          <Button variant="ghost" onClick={() => void handleClose()}>
            {t('rooms.closeRoom')}
          </Button>
        ) : null}
      </header>

      {/* 时间线（线程回复收拢，只显示根消息） */}
      <div ref={timelineRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {timeline.length === 0 ? (
          <EmptyState icon={<MessagesSquare size={30} strokeWidth={1.25} />} text={t('rooms.timelineEmpty')} />
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {timeline.map((m) => (
              <MessageBubble
                key={m.id}
                message={m}
                displayName={resolveName(m, members, personaById)}
                avatarRef={resolveAvatar(m, personaById, profileQuery.data?.avatarRef ?? null)}
                personaLabel={t('rooms.personaLabel')}
                highlighted={highlightId === m.id}
                cardHighlightId={highlightId}
                replyToName={m.replyToId ? resolveMeta(m.replyToId)?.name ?? null : null}
                resolveRefMeta={resolveMeta}
                onJumpRef={jumpToMessage}
                replyCount={replyCountOf(m.id)}
                onOpenThread={() => void openThread(m.id)}
                canAct={!isClosed}
                onQuote={() => {
                  setQuoteTargetId(m.id)
                  setReplyTargetId(null)
                }}
                onReply={() => {
                  setReplyTargetId(m.id)
                  setQuoteTargetId(null)
                }}
              />
            ))}
          </div>
        )}
      </div>

      {/* 错误提示 */}
      {error ? (
        <div className="mx-6 mb-2 rounded-button bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error}
        </div>
      ) : null}

      {/* 引用/回复目标 chip */}
      {chipTargetId && chipMeta ? (
        <div className="mx-auto w-full max-w-3xl px-6 pb-2">
          <div className="flex items-center gap-2 rounded-tag bg-muted px-3 py-1.5 text-xs">
          {quoteTargetId ? (
            <QuoteIcon size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
          ) : (
            <ReplyIcon size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
          )}
          <span className="shrink-0 text-secondary">
            {quoteTargetId
              ? t('rooms.quoteChip', { name: chipMeta.name })
              : t('rooms.replyChip', { name: chipMeta.name })}
          </span>
          <button
            type="button"
            className="ml-auto shrink-0 rounded-pill p-0.5 text-tertiary transition-colors hover:text-content"
            aria-label={t('rooms.chipCancel')}
            onClick={() => {
              setQuoteTargetId(null)
              setReplyTargetId(null)
            }}
          >
            <X size={13} strokeWidth={1.6} />
          </button>
          </div>
        </div>
      ) : null}

      {/* 输入区 */}
      <div className="border-t border-line px-6 py-4">
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <TextArea
            value={draft}
            rows={2}
            disabled={isClosed}
            placeholder={t('rooms.composerPlaceholder')}
            onChange={(e) => {
              setDraft(e.target.value)
              if (!typingSent.current && e.target.value.trim()) {
                typingSent.current = true
                send({ op: 'typing', state: true })
              }
            }}
            onBlur={() => {
              if (typingSent.current) {
                typingSent.current = false
                send({ op: 'typing', state: false })
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleSend()
              }
            }}
          />
          <Button
            onClick={() => void handleSend()}
            disabled={isClosed || draft.trim().length === 0}
            aria-label={t('rooms.send')}
            className="h-[38px] w-[38px] !px-0"
          >
            <SendHorizontal size={17} strokeWidth={1.5} />
          </Button>
        </div>
        {personaMembers.length > 0 && !isClosed ? (
          <div className="mx-auto mt-2 flex max-w-3xl items-center gap-2">
            <Button variant="secondary" onClick={() => void handleInvoke('all')} className="py-1.5 text-xs">
              <MessagesSquare size={14} strokeWidth={1.5} />
              {t('rooms.invokeAll')}
            </Button>
            <span className="text-xs text-tertiary">{t('rooms.invokeHint')}</span>
          </div>
        ) : null}
      </div>

      {/* 线程浮层 */}
      {threadRootOpen && threadRoot ? (
        <ThreadPopover
          root={threadRoot}
          replies={threadReplies}
          members={members}
          personaById={personaById}
          humanAvatar={profileQuery.data?.avatarRef ?? null}
          personaLabel={t('rooms.personaLabel')}
          highlightId={highlightId}
          resolveRefMeta={resolveMeta}
          onJumpRef={jumpToMessage}
          popoverReplyId={popoverReplyId}
          setPopoverReplyId={setPopoverReplyId}
          canSend={!isClosed}
          onClose={() => setThreadRootOpen(null)}
          onSubmit={async (text, replyToId) => {
            const ok = await submitMessage(text, { replyToId })
            if (ok) setPopoverReplyId(null)
            return ok
          }}
          scrollRef={threadScrollRef}
        />
      ) : null}
    </div>
  )
}

/* ------------------------------- 消息气泡 ------------------------------- */

interface MessageBubbleProps {
  message: MessageDto
  displayName: string
  avatarRef: string | null
  personaLabel: string
  highlighted?: boolean
  cardHighlightId?: string | null
  replyToName?: string | null
  resolveRefMeta: (id: string) => HumanRefMeta | undefined
  onJumpRef: (id: string) => void
  replyCount?: number
  onOpenThread?: () => void
  canAct?: boolean
  onQuote?: () => void
  onReply?: () => void
}

function MessageBubble({
  message,
  displayName,
  avatarRef,
  personaLabel,
  highlighted,
  cardHighlightId,
  replyToName,
  resolveRefMeta,
  onJumpRef,
  replyCount = 0,
  onOpenThread,
  canAct,
  onQuote,
  onReply,
}: MessageBubbleProps) {
  const { t } = useTranslation()
  const isPersona = message.senderKind === 'persona'
  const isSystem = message.senderKind === 'system'
  const quotable =
    canAct &&
    onQuote &&
    message.status === 'done' &&
    (message.payload.type === 'text' || message.payload.type === 'quote')

  if (isSystem) {
    return (
      <div id={`msg-${message.id}`} className="flex justify-center">
        <span className="rounded-pill bg-muted px-3 py-1 text-xs text-tertiary">
          {message.payload.type === 'text' || message.payload.type === 'system'
            ? message.payload.text
            : ''}
        </span>
      </div>
    )
  }

  return (
    <div id={`msg-${message.id}`} className={cn('group flex gap-2.5', isPersona ? 'flex-row' : 'flex-row-reverse')}>
      <Avatar avatarRef={avatarRef} size={34} className="mt-0.5 shrink-0" />
      <div className={cn('flex min-w-0 max-w-[78%] flex-col gap-1', isPersona ? 'items-start' : 'items-end')}>
        <div className="flex items-center gap-1.5 text-xs text-tertiary">
          <span className="font-medium text-secondary">{displayName}</span>
          {isPersona ? <span className="rounded-tag bg-accent-soft px-1.5 text-[10px] text-accent">{personaLabel}</span> : null}
          {message.status === 'streaming' ? <span className="animate-pulse text-accent">▍</span> : null}
          {canAct && onReply ? (
            <span className="flex items-center opacity-0 transition-opacity duration-[180ms] group-hover:opacity-100 group-focus-within:opacity-100">
              {quotable ? (
                <button
                  type="button"
                  onClick={onQuote}
                  title={t('rooms.quote')}
                  aria-label={t('rooms.quote')}
                  className="rounded-pill p-0.5 transition-colors hover:bg-muted hover:text-accent focus-visible:opacity-100"
                >
                  <QuoteIcon size={12} strokeWidth={1.6} />
                </button>
              ) : null}
              <button
                type="button"
                onClick={onReply}
                title={t('rooms.reply')}
                aria-label={t('rooms.reply')}
                className="rounded-pill p-0.5 transition-colors hover:bg-muted hover:text-accent focus-visible:opacity-100"
              >
                <ReplyIcon size={12} strokeWidth={1.6} />
              </button>
            </span>
          ) : null}
        </div>
        <div
          className={cn(
            'rounded-card px-3.5 py-2 text-[14px] leading-relaxed',
            isPersona ? 'bg-surface shadow-card' : 'bg-bubble text-content',
            message.status === 'aborted' && 'text-tertiary line-through opacity-70',
            message.status === 'failed' && 'text-danger',
            highlighted && 'msg-bubble--hl',
          )}
        >
          {replyToName ? (
            <div className="mb-1 flex items-center gap-1 text-[11px] text-tertiary">
              <ReplyIcon size={11} strokeWidth={1.6} />
              <span className="truncate">{t('rooms.replyChip', { name: replyToName })}</span>
            </div>
          ) : null}
          {isPersona &&
          (message.payload.type === 'text' || message.payload.type === 'quote') &&
          message.payload.reasoning ? (
            <ThoughtBlock
              reasoning={message.payload.reasoning}
              streaming={message.status === 'streaming'}
            />
          ) : null}
          {message.payload.type === 'text' || message.payload.type === 'quote' ? (
            <Markdown text={message.payload.text} />
          ) : null}
          {message.payload.type === 'quote' && message.payload.refs.length > 0 ? (
            <QuoteCards
              refs={message.payload.refs}
              resolveHuman={resolveRefMeta}
              onJump={onJumpRef}
              highlightId={cardHighlightId}
            />
          ) : null}
        </div>
        {replyCount > 0 && onOpenThread ? (
          <button
            type="button"
            onClick={onOpenThread}
            className="flex items-center gap-1 rounded-pill px-1.5 py-0.5 text-[11px] text-tertiary transition-colors hover:bg-muted hover:text-accent"
          >
            <MessagesSquare size={12} strokeWidth={1.6} />
            {t('rooms.repliesCount', { count: replyCount })}
          </button>
        ) : null}
        {message.status === 'done' && (message.tokensIn > 0 || message.cost > 0) ? (
          <span className="text-[10px] text-tertiary">
            {message.tokensIn + message.tokensOut} tokens · ¥{message.cost.toFixed(6)}
            {message.costEstimated ? ' ~' : ''}
          </span>
        ) : null}
      </div>
    </div>
  )
}

/* ------------------------------- 线程浮层 ------------------------------- */

function ThreadPopover({
  root,
  replies,
  members,
  personaById,
  humanAvatar,
  personaLabel,
  highlightId,
  resolveRefMeta,
  onJumpRef,
  popoverReplyId,
  setPopoverReplyId,
  canSend,
  onClose,
  onSubmit,
  scrollRef,
}: {
  root: MessageDto
  replies: MessageDto[]
  members: RoomMemberDto[]
  personaById: Map<string, Persona>
  humanAvatar: string | null
  personaLabel: string
  highlightId: string | null
  resolveRefMeta: (id: string) => HumanRefMeta | undefined
  onJumpRef: (id: string) => void
  popoverReplyId: string | null
  setPopoverReplyId: (id: string | null) => void
  canSend: boolean
  onClose: () => void
  onSubmit: (text: string, replyToId: string | null) => Promise<boolean>
  scrollRef: React.RefObject<HTMLDivElement>
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState('')
  const replyTarget = popoverReplyId ? resolveRefMeta(popoverReplyId) : undefined
  const lastReplyId = replies[replies.length - 1]?.id

  // 新回复到达时浮层滚到底
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lastReplyId, scrollRef])

  async function handleSend() {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    const ok = await onSubmit(text, popoverReplyId ?? root.id)
    if (!ok) setDraft(text)
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-6">
      <button
        type="button"
        aria-label={t('rooms.threadTitle')}
        className="absolute inset-0 cursor-default bg-black/30"
        onClick={onClose}
      />
      <div className="relative flex h-[72vh] w-full max-w-2xl flex-col overflow-hidden rounded-card bg-surface shadow-card">
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          <MessagesSquare size={15} strokeWidth={1.6} className="text-accent" />
          <span className="text-sm font-medium">{t('rooms.threadTitle')}</span>
          <span className="text-xs text-tertiary">
            {t('rooms.repliesCount', { count: replies.length })}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('rooms.chipCancel')}
            className="ml-auto rounded-pill p-1 text-tertiary transition-colors hover:bg-muted hover:text-content"
          >
            <X size={15} strokeWidth={1.6} />
          </button>
        </header>
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="flex flex-col gap-4">
            <MessageBubble
              message={root}
              displayName={resolveName(root, members, personaById)}
              avatarRef={resolveAvatar(root, personaById, humanAvatar)}
              personaLabel={personaLabel}
              highlighted={highlightId === root.id}
              cardHighlightId={highlightId}
              replyToName={root.replyToId ? resolveRefMeta(root.replyToId)?.name ?? null : null}
              resolveRefMeta={resolveRefMeta}
              onJumpRef={onJumpRef}
            />
            {replies.length > 0 ? <div className="border-t border-line" /> : null}
            {replies.map((m) => (
              <MessageBubble
                key={m.id}
                message={m}
                displayName={resolveName(m, members, personaById)}
                avatarRef={resolveAvatar(m, personaById, humanAvatar)}
                personaLabel={personaLabel}
                highlighted={highlightId === m.id}
                cardHighlightId={highlightId}
                replyToName={m.replyToId ? resolveRefMeta(m.replyToId)?.name ?? null : null}
                resolveRefMeta={resolveRefMeta}
                onJumpRef={onJumpRef}
                canAct={canSend}
                onReply={() => setPopoverReplyId(m.id)}
              />
            ))}
          </div>
        </div>
        <div className="border-t border-line px-4 py-3">
          {popoverReplyId && replyTarget ? (
            <div className="mb-2 flex items-center gap-2 rounded-tag bg-muted px-3 py-1.5 text-xs">
              <ReplyIcon size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
              <span className="truncate text-secondary">
                {t('rooms.replyChip', { name: replyTarget.name })}
              </span>
              <button
                type="button"
                className="ml-auto shrink-0 rounded-pill p-0.5 text-tertiary hover:text-content"
                aria-label={t('rooms.chipCancel')}
                onClick={() => setPopoverReplyId(null)}
              >
                <X size={13} strokeWidth={1.6} />
              </button>
            </div>
          ) : null}
          <div className="flex items-end gap-2">
            <TextArea
              value={draft}
              rows={2}
              disabled={!canSend}
              placeholder={t('rooms.threadPlaceholder')}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
            />
            <Button
              onClick={() => void handleSend()}
              disabled={!canSend || draft.trim().length === 0}
              aria-label={t('rooms.send')}
              className="h-[38px] w-[38px] !px-0"
            >
              <SendHorizontal size={17} strokeWidth={1.5} />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 推理模型思考区：生成中实时展开（头部"思考中"脉冲），
 * 生成结束自动折叠为一行"思考过程"，可随时点开回看。
 */
function ThoughtBlock({ reasoning, streaming }: { reasoning: string; streaming: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  const wasStreaming = useRef(streaming)
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      wasStreaming.current = false
      setOpen(false)
    }
  }, [streaming])

  return (
    <div className="mb-1.5 rounded-tag border border-line bg-muted/70 no-underline">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-xs text-secondary transition-colors hover:text-content"
      >
        {streaming ? (
          <Brain size={13} strokeWidth={1.5} className="animate-pulse text-accent" />
        ) : (
          <ChevronDown
            size={13}
            strokeWidth={1.5}
            className={cn('transition-transform duration-[180ms]', open ? '' : '-rotate-90')}
          />
        )}
        <span>{streaming ? t('rooms.thinking') : t('rooms.thought')}</span>
        {streaming ? <span className="animate-pulse text-accent">▍</span> : null}
      </button>
      {open ? (
        <div className="max-h-72 overflow-y-auto px-2.5 pb-2 text-[12.5px] leading-relaxed text-tertiary [&_.md-body]:leading-relaxed">
          <Markdown text={reasoning} />
        </div>
      ) : null}
    </div>
  )
}

function resolveName(
  m: MessageDto,
  members: RoomMemberDto[],
  personaById: Map<string, { name: string }>,
): string {
  if (m.senderKind === 'human') {
    return members.find((x) => x.userId === m.senderId)?.displayName ?? ''
  }
  if (m.personaId) {
    return (
      members.find((x) => x.personaId === m.personaId)?.displayName ??
      personaById.get(m.personaId)?.name ??
      ''
    )
  }
  return ''
}

function resolveAvatar(
  m: MessageDto,
  personaById: Map<string, { avatarRef: string | null }>,
  humanAvatar: string | null,
): string | null {
  if (m.senderKind === 'human') return humanAvatar
  if (m.personaId) return personaById.get(m.personaId)?.avatarRef ?? null
  return null
}
