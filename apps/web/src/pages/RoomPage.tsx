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
  SendHorizontal,
  Users,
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
            prev.map((m) =>
              m.id === event.payload.messageId
                ? {
                    ...m,
                    status: 'done' as const,
                    tokensIn: event.payload.tokensIn,
                    tokensOut: event.payload.tokensOut,
                    cost: event.payload.cost,
                    costEstimated: event.payload.costEstimated,
                  }
                : m,
            ),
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
          // queue/board 等后续里程碑事件先忽略
          break
      }
    },
    [queryClient, upsertMessage],
  )

  const { connected, send } = useRoomChannel(roomId, {
    onSnapshot: (payload) => {
      setRoom(payload.room)
      setMembers(payload.members)
      setMessages(payload.messages)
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

  const streamingCount = messages.filter((m) => m.status === 'streaming').length
  const isClosed = room?.status !== 'open'
  const timelineRef = useRef<HTMLDivElement>(null)
  const lastMessage = messages[messages.length - 1]
  useEffect(() => {
    const el = timelineRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [
    lastMessage?.id,
    (lastMessage as { payload?: { text?: string } } | undefined)?.payload?.text,
    (lastMessage as { payload?: { reasoning?: string } } | undefined)?.payload?.reasoning,
  ])

  const [draft, setDraft] = useState('')
  const typingSent = useRef(false)
  const flashError = (key: string) => setError(t(key))
  useEffect(() => {
    if (!error) return
    const timer = setTimeout(() => setError(null), 4000)
    return () => clearTimeout(timer)
  }, [error])

  async function handleSend() {
    const text = draft.trim()
    if (!text || !roomId || isClosed) return
    setDraft('')
    send({ op: 'typing', state: false })
    typingSent.current = false
    try {
      const saved = await api.postMessage(roomId, text)
      upsertMessage(saved)
    } catch (err) {
      setDraft(text)
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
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

      {/* 时间线 */}
      <div ref={timelineRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {messages.length === 0 ? (
          <EmptyState icon={<MessagesSquare size={30} strokeWidth={1.25} />} text={t('rooms.timelineEmpty')} />
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {messages.map((m) => (
              <MessageBubble
                key={m.id}
                message={m}
                displayName={resolveName(m, members, personaById)}
                avatarRef={resolveAvatar(m, personaById, profileQuery.data?.avatarRef ?? null)}
                personaLabel={t('rooms.personaLabel')}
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
    </div>
  )
}

/* ------------------------------- 消息气泡 ------------------------------- */

function MessageBubble({
  message,
  displayName,
  avatarRef,
  personaLabel,
}: {
  message: MessageDto
  displayName: string
  avatarRef: string | null
  personaLabel: string
}) {
  const isPersona = message.senderKind === 'persona'
  const isSystem = message.senderKind === 'system'

  if (isSystem) {
    return (
      <div className="flex justify-center">
        <span className="rounded-pill bg-muted px-3 py-1 text-xs text-tertiary">
          {message.payload.type === 'text' || message.payload.type === 'system'
            ? message.payload.text
            : ''}
        </span>
      </div>
    )
  }

  return (
    <div className={cn('flex gap-2.5', isPersona ? 'flex-row' : 'flex-row-reverse')}>
      <Avatar avatarRef={avatarRef} size={34} className="mt-0.5 shrink-0" />
      <div className={cn('flex min-w-0 max-w-[78%] flex-col gap-1', isPersona ? 'items-start' : 'items-end')}>
        <div className="flex items-center gap-1.5 text-xs text-tertiary">
          <span className="font-medium text-secondary">{displayName}</span>
          {isPersona ? <span className="rounded-tag bg-accent-soft px-1.5 text-[10px] text-accent">{personaLabel}</span> : null}
          {message.status === 'streaming' ? (
            <span className="animate-pulse text-accent">▍</span>
          ) : null}
        </div>
        <div
          className={cn(
            'rounded-card px-3.5 py-2 text-[14px] leading-relaxed',
            isPersona ? 'bg-surface shadow-card' : 'bg-bubble text-content',
            message.status === 'aborted' && 'text-tertiary line-through opacity-70',
            message.status === 'failed' && 'text-danger',
          )}
        >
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
            <span className="mt-1.5 block whitespace-pre-wrap border-l-2 border-line pl-2 text-xs text-tertiary">
              {message.payload.refs[0]?.excerpt}
            </span>
          ) : null}
        </div>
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
