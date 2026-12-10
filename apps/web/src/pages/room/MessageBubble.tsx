import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  Brain,
  Check,
  ChevronDown,
  Copy,
  Layers,
  Loader2,
  Maximize2,
  Megaphone,
  MessagesSquare,
  Pin,
  Quote as QuoteIcon,
  Reply as ReplyIcon,
  Volume2,
  X,
} from 'lucide-react'
import type { ArtifactRef, MessageDto, Persona, ReactionCounts, ReactionKind } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { Markdown } from '../../components/Markdown.js'
import { ArtifactCard } from '../../components/richtext/ArtifactCard.js'
import { PersonaProfilePopover } from '../../components/PersonaProfilePopover.js'
import { QuoteCards, type HumanRefMeta } from '../../components/QuoteCard.js'
import { cn } from '../../components/ui.js'
import { api } from '../../lib/api.js'
import { copyText } from '../../lib/clipboard.js'
import { TaskRunCard } from './TaskRunCard.js'
import { PlanCard } from './PlanCard.js'
import { ToolCallCard } from './ToolCallCard.js'
import { VoicePlayer } from './VoicePlayer.js'

/** 当前渲染管线认识的载荷类型；未知类型走兜底占位，不中断会话 */
const RENDERABLE_PAYLOAD_TYPES = new Set([
  'text',
  'image',
  'quote',
  'system',
  'status',
  'tool',
  'comment',
  'artifact',
  'task_run',
  'plan',
])

/** 服务端可选字段：引用上限外未下发的条数（旧消息没有） */
function refsOmittedOf(payload: unknown): number {
  if (typeof payload !== 'object' || payload === null) return 0
  const value = (payload as { refsOmitted?: unknown }).refsOmitted
  return typeof value === 'number' && value > 0 ? Math.floor(value) : 0
}

/**
 * 片段是否有可渲染的正文：工具轮之间会产生只带 reasoning 的空正文片段，
 * 它们若照常渲染，每条都会留下一条分隔线和 padding，叠成一片横线。
 */
function partHasBody(part: MessageDto): boolean {
  const payload = part.payload
  if (payload.type !== 'text' && payload.type !== 'quote') return false
  if (payload.text.trim().length > 0) return true
  // 流式中的空片段保留，用光标提示还在续写
  if (part.status === 'streaming') return true
  return (
    payload.type === 'quote' &&
    (payload.refs.length > 0 || refsOmittedOf(payload) > 0)
  )
}

/** 产物卡列表：工具轮与带产物正文共用 */
function ArtifactList({ roomId, artifacts }: { roomId: string; artifacts?: ArtifactRef[] }) {
  if (!artifacts || artifacts.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5">
      {artifacts.map((artifact) => (
        <ArtifactCard key={artifact.path} roomId={roomId} artifact={artifact} />
      ))}
    </div>
  )
}

/** 同一任务的工具轮：收进气泡内的可折叠过程区，展开后保留原有调用详情交互 */
export function ToolProcessSection({ roomId, parts }: { roomId: string; parts: MessageDto[] }) {
  const { t } = useTranslation()
  const running = parts.some(
    (part) =>
      part.payload.type === 'tool' && part.payload.calls.some((call) => call.status === 'running'),
  )
  const [open, setOpen] = useState(running)
  const userToggled = useRef(false)
  // 运行中自动展开，让实时工具进度仍可见；用户手动收合后不再强制打开
  useEffect(() => {
    if (running && !userToggled.current) setOpen(true)
  }, [running])
  if (parts.length === 0) return null
  return (
    <div className="mt-2 min-w-0 rounded-tag border border-line bg-muted/40">
      <button
        type="button"
        onClick={() => {
          userToggled.current = true
          setOpen((v) => !v)
        }}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-tertiary transition-colors hover:text-content"
      >
        <Layers size={11} strokeWidth={1.7} className="shrink-0" />
        <span className="flex-1 truncate text-left">
          {t('tools.process', { count: parts.length })}
        </span>
        <ChevronDown
          size={11}
          strokeWidth={1.8}
          className={cn('shrink-0 transition-transform duration-[180ms]', open && 'rotate-180')}
        />
      </button>
      {open ? (
        <div className="flex flex-col gap-1.5 px-2.5 pb-2.5">
          {parts.map((part) =>
            part.payload.type === 'tool' ? (
              <div key={part.id} className="flex flex-col gap-1.5">
                <ToolCallCard embedded calls={part.payload.calls} round={part.payload.round} />
                <ArtifactList roomId={roomId} artifacts={part.payload.artifacts} />
              </div>
            ) : null,
          )}
        </div>
      ) : null}
    </div>
  )
}

/** 总结帖折叠条里的一条原始回答 */
export interface SummarySource {
  id: string
  name: string
  text: string
}

export interface MessageBubbleProps {
  message: MessageDto
  displayName: string
  avatarRef: string | null
  personaLabel: string
  /** 分身消息附带档案：点头像弹出资料小窗 */
  persona?: Persona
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
  /** 房主可钉住关键发言 */
  pinnable?: boolean
  onPin?: (pinned: boolean) => void
  /** 本条花/茄计数 */
  reactionCounts?: ReactionCounts
  /** 送花/扔番茄：无数量限制，连点连送（动画在组件内播放） */
  onSendReaction?: (kind: ReactionKind) => void
  /** 当前会话本人发言：靠右气泡；分身与其他真人靠左 */
  isOwn?: boolean
  /** 正文 [n] 引用角标：跳到本轮证据卡对应片段 */
  onCite?: (index: number) => void
  /** 同一轮工具调用的后续片段（工具记录与续答正文），合并进当前气泡 */
  chainParts?: MessageDto[]
  /** 新式任务组：后续正文片段与折叠的工具过程；旧消息走 chainParts */
  taskGroup?: {
    contentParts: MessageDto[]
    processParts: MessageDto[]
  }
  /** 任务卡跳转任务面板；无权查看面板时缺省 */
  onOpenTask?: () => void
  /** 任务卡结算待审运行；房主或持配置权限时开启 */
  canReviewTasks?: boolean
  /** 计划卡停止执行：按本次受理锚点中止 */
  onStopPlan?: (invokeId: string) => void
  /** 总结帖汇总的原帖（按 summaryOf 顺序解析，默认收起） */
  summarySources?: SummarySource[]
}

export function MessageBubble({
  message,
  displayName,
  avatarRef,
  personaLabel,
  persona,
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
  pinnable,
  onPin,
  reactionCounts,
  onSendReaction,
  isOwn = false,
  onCite,
  chainParts,
  taskGroup,
  onOpenTask,
  canReviewTasks,
  onStopPlan,
  summarySources,
}: MessageBubbleProps) {
  const { t } = useTranslation()
  const isPersona = message.senderKind === 'persona'
  const isSystem = message.senderKind === 'system'
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const fxLayerRef = useRef<HTMLDivElement | null>(null)
  /** 资料小窗锚点头像元素；非空时开窗 */
  const [profileAnchor, setProfileAnchor] = useState<HTMLButtonElement | null>(null)
  /** 右键菜单光标位置；非空时开窗 */
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  /** 超长正文折叠状态；流式输出期间不折叠 */
  const [bodyExpanded, setBodyExpanded] = useState(false)
  /** 点击图片全屏预览时的 assetId；非空时渲染 modal */
  const [imagePreviewId, setImagePreviewId] = useState<string | null>(null)
  /** 整条消息正文全屏查看（只放正文，不带头像/名字） */
  const [fullscreen, setFullscreen] = useState(false)

  // Esc 关闭图片预览 modal
  useEffect(() => {
    if (!imagePreviewId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setImagePreviewId(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [imagePreviewId])

  useEffect(() => {
    if (!fullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [fullscreen])
  const quotable =
    canAct &&
    onQuote &&
    message.status === 'done' &&
    (message.payload.type === 'text' || message.payload.type === 'quote')

  /** 任务组后续正文：复制、朗读、全屏都应与锚点正文一起呈现 */
  const taskContentText = (taskGroup?.contentParts ?? [])
    .map((part) =>
      part.payload.type === 'text' || part.payload.type === 'quote'
        ? part.payload.text.trim()
        : '',
    )
    .filter(Boolean)
    .join('\n\n')
  /** 可复制纯文本：仅正文/引用消息 */
  const ownText =
    message.payload.type === 'text' || message.payload.type === 'quote' ? message.payload.text : null
  const copyText =
    ownText === null ? null : [ownText.trim(), taskContentText].filter(Boolean).join('\n\n')
  const { copied, copy } = useCopyAction(copyText)
  /** 本人最近一次触发动效的时间戳：用于抑制同一次点击被回执事件重复播放 */
  const lastLocalFxAt = useRef(0)
  const bodyCollapsible =
    copyText !== null && message.status !== 'streaming' && copyText.length > 600
  /** 旧式调用链与任务组只保留有内容的片段：空正文的工具轮片段不再各占一条分隔线 */
  const visibleChainParts = (chainParts ?? []).filter(
    (part) => part.payload.type === 'tool' || partHasBody(part),
  )
  const visibleGroupContents = (taskGroup?.contentParts ?? []).filter(partHasBody)

  /** 语音附件只渲染音频；图片走上面的多模态通道 */
  const audioAttachments =
    message.payload.type === 'text' || message.payload.type === 'quote'
      ? (message.payload.attachments ?? []).filter((a) => a.mediaKind === 'audio')
      : []
  /** 只有分身发言且有正文时才提供朗读；任务组把后续正文一并朗读 */
  const speakableText = 'text' in message.payload
    ? [String(message.payload.text ?? '').trim(), taskContentText].filter(Boolean).join('\n\n')
    : taskContentText
  const canSpeak = message.senderKind === 'persona' && speakableText.length > 0
  /** 终态且正文非空时可全屏阅读（图表/长文档在窄气泡里挤） */
  const canFullscreen = message.status !== 'streaming' && speakableText.length > 0
  const bodyArtifacts = 'artifacts' in message.payload ? message.payload.artifacts : undefined
  const [speaking, setSpeaking] = useState(false)
  const [speakError, setSpeakError] = useState<string | null>(null)
  const speechRef = useRef<HTMLAudioElement | null>(null)

  /**
   * 朗读：直接播流式地址，服务端边合成边推，收到第一段就开始出声。
   * 播放中再点击则停止（同时会中止上游合成，不白烧额度）。
   */
  async function handleSpeak() {
    if (speechRef.current) {
      const current = speechRef.current
      speechRef.current = null
      current.onended = null
      current.onerror = null
      current.pause()
      current.src = ''
      setSpeaking(false)
      return
    }
    setSpeaking(true)
    setSpeakError(null)
    const url = api.speechStreamUrl(message.roomId, message.id)
    const audio = new Audio(url)
    audio.preload = 'auto'
    speechRef.current = audio
    audio.onended = () => {
      speechRef.current = null
      setSpeaking(false)
    }
    audio.onerror = () => {
      speechRef.current = null
      setSpeaking(false)
      // 流式响应状态码恒为 200，播放失败只能靠再拉一次拿服务端的 messageKey
      void fetch(url, { credentials: 'same-origin' })
        .then((res) => res.json())
        .then((body: unknown) => {
          const key = (body as { error?: { messageKey?: string } } | null)?.error?.messageKey
          setSpeakError(key ?? 'model.upstream_error')
        })
        .catch(() => setSpeakError('model.upstream_error'))
    }
    try {
      await audio.play()
    } catch {
      speechRef.current = null
      setSpeaking(false)
    }
  }

  /** 点击即播放花/茄动效并送出（连点连送，无数量限制） */
  const handleReactionClick = (kind: ReactionKind) => (ev: ReactMouseEvent<HTMLButtonElement>) => {
    lastLocalFxAt.current = Date.now()
    spawnReactionFx({
      layer: fxLayerRef.current,
      kind,
      fromEl: ev.currentTarget,
      bubbleEl: bubbleRef.current,
    })
    ev.currentTarget.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.22)' }, { transform: 'scale(1)' }],
      { duration: 260, easing: 'cubic-bezier(.34,1.56,.64,1)' },
    )
    onSendReaction?.(kind)
  }

  /**
   * 别人送花/茄：计数变化时在我这边也放一次动效，而不是只有数字跳。
   * 自己刚点过的 600ms 内跳过，避免同一次点击播放两遍。
   */
  const prevReactions = useRef<ReactionCounts | undefined>(reactionCounts)
  useEffect(() => {
    const prev = prevReactions.current
    const next = reactionCounts
    prevReactions.current = next
    if (!prev || !next) return
    const flowers = (next.flower ?? 0) - (prev.flower ?? 0)
    const tomatoes = (next.tomato ?? 0) - (prev.tomato ?? 0)
    if (flowers <= 0 && tomatoes <= 0) return
    if (Date.now() - lastLocalFxAt.current < 600) return
    const bubble = bubbleRef.current
    const layer = fxLayerRef.current
    if (!bubble || !layer) return
    // 不在视口内不播，避免长列表里同时炸开一堆粒子
    const rect = bubble.getBoundingClientRect()
    if (rect.bottom < 0 || rect.top > window.innerHeight) return
    spawnReactionFx({
      layer,
      kind: flowers > 0 ? 'flower' : 'tomato',
      fromEl: bubble,
      bubbleEl: bubble,
    })
  }, [reactionCounts])

  /** 悬停行与右键菜单共用的操作项（顺序即展示顺序） */
  const actionItems: ActionItem[] = []
  if (quotable && onQuote) {
    actionItems.push({
      key: 'quote',
      label: t('rooms.quote'),
      icon: <QuoteIcon size={12} strokeWidth={1.6} />,
      onClick: onQuote,
    })
  }
  if (pinnable && onPin) {
    actionItems.push({
      key: 'pin',
      label: message.pinned ? t('rooms.unpin') : t('rooms.pin'),
      icon: <Pin size={12} strokeWidth={1.6} />,
      onClick: () => onPin(!message.pinned),
    })
  }
  if (canAct && onReply) {
    actionItems.push({
      key: 'reply',
      label: t('rooms.reply'),
      icon: <ReplyIcon size={12} strokeWidth={1.6} />,
      onClick: onReply,
    })
  }
  if (copyText != null) {
    actionItems.push({
      key: 'copy',
      label: copied ? t('rooms.copied') : t('rooms.copy'),
      icon: copied ? (
        <Check size={12} strokeWidth={1.8} className="text-success" />
      ) : (
        <Copy size={12} strokeWidth={1.6} />
      ),
      onClick: () => void copy(),
    })
  }

  /** 气泡上右键：长消息就近操作。已选中文字时放行浏览器原生菜单，方便复制片段 */
  const handleContextMenu = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (actionItems.length === 0) return
    if (window.getSelection?.()?.toString().trim()) return
    ev.preventDefault()
    const vw = window.innerWidth
    const vh = window.innerHeight
    setMenuAt({
      x: Math.max(8, Math.min(ev.clientX, vw - 184)),
      y: Math.max(8, Math.min(ev.clientY, vh - actionItems.length * 36 - 16)),
    })
  }

  // 旧客户端遇到未来新增的载荷类型：保留可读文本，不崩溃也不空白
  if (!RENDERABLE_PAYLOAD_TYPES.has((message.payload as { type: string }).type)) {
    const fallbackText = (message.payload as { text?: string }).text
    return (
      <div id={`msg-${message.id}`} className="min-w-0 flex-1">
        <div className="rounded-card bg-surface px-3 py-2 text-[13px] text-tertiary shadow-card">
          {fallbackText ?? t('richText.unsupportedMessage')}
        </div>
      </div>
    )
  }

  // 纯调度回合：主持人只点名、不发正文，压成一行动作条，不撑高时间线
  if (message.payload.type === 'text' && message.payload.kind === 'facilitation') {
    return (
      <div id={`msg-${message.id}`} className="flex justify-center">
        <span className="flex max-w-full items-center gap-1.5 rounded-pill bg-muted px-3 py-1 text-[11px] text-tertiary">
          <Megaphone size={11} strokeWidth={1.7} className="shrink-0 text-accent" />
          <span className="shrink-0">{t('rooms.facilitationTag', { name: displayName })}</span>
          {message.payload.text.trim() ? (
            <span className="truncate text-secondary">{message.payload.text}</span>
          ) : null}
        </span>
      </div>
    )
  }

  if (message.payload.type === 'tool') {
    return (
      <div id={`msg-${message.id}`} className="flex min-w-0 flex-1 flex-col gap-1.5">
        <ToolCallCard
          calls={message.payload.calls}
          round={message.payload.round}
          displayName={displayName}
          personaLabel={personaLabel}
          avatarRef={avatarRef}
        />
        <ArtifactList roomId={message.roomId} artifacts={message.payload.artifacts} />
      </div>
    )
  }

  if (message.payload.type === 'artifact') {
    return (
      <div id={`msg-${message.id}`} className="min-w-0 flex-1">
        <div className="rounded-card bg-surface px-3 py-2 shadow-card">
          {message.payload.text ? (
            <Markdown text={message.payload.text} status={message.status} />
          ) : null}
          <ArtifactList roomId={message.roomId} artifacts={message.payload.artifacts} />
        </div>
      </div>
    )
  }

  // 计划卡：执行中随 message.updated 刷新，结束后保留可回看，不套聊天气泡
  if (message.payload.type === 'plan') {
    return (
      <div id={`msg-${message.id}`} className="min-w-0 flex-1">
        <PlanCard
          payload={message.payload}
          canStop={Boolean(canAct)}
          onStop={onStopPlan}
        />
      </div>
    )
  }

  // 定时任务卡与闲聊正文隔离：整条消息只渲染卡片，不套气泡与花/茄操作
  if (message.payload.type === 'task_run') {
    return (
      <div id={`msg-${message.id}`} className="min-w-0 flex-1">
        <TaskRunCard
          roomId={message.roomId}
          payload={message.payload}
          canReview={canReviewTasks}
          onOpenTask={onOpenTask}
        />
      </div>
    )
  }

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
    <div
      id={`msg-${message.id}`}
      className={cn('group relative flex gap-2.5', isOwn ? 'flex-row-reverse' : 'flex-row')}
    >
      <div ref={fxLayerRef} aria-hidden className="reaction-fx-layer" />
      {isPersona && persona ? (
        <button
          type="button"
          onClick={(e) => setProfileAnchor(e.currentTarget)}
          title={t('signals.viewProfile')}
          aria-label={t('signals.viewProfile')}
          className="mt-0.5 shrink-0 cursor-pointer self-start rounded-card transition-transform duration-150 ease-out hover:scale-[1.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Avatar avatarRef={avatarRef} size={34} />
        </button>
      ) : (
        <Avatar avatarRef={avatarRef} size={34} className="mt-0.5 shrink-0 self-start" />
      )}
      <div className={cn('flex min-w-0 max-w-[92%] flex-col gap-1 sm:max-w-[78%]', isOwn ? 'items-end' : 'items-start')}>
        {/* 自己的发言反向排列：悬停操作按钮虽被隐藏仍占位，放在名字左侧，
            名字才能贴住右侧头像，而不是被挤到气泡中间 */}
        <div
          className={cn(
            'flex items-center gap-1.5 text-xs text-tertiary',
            isOwn && 'flex-row-reverse',
          )}
        >
          <span className="font-medium text-secondary">{displayName}</span>
          {isPersona ? <span className="rounded-tag bg-accent-soft px-1.5 text-[10px] text-accent">{personaLabel}</span> : null}
          {message.pinned ? (
            <span
              className="flex items-center gap-0.5 text-accent"
              title={t('rooms.pinned')}
              aria-label={t('rooms.pinned')}
            >
              <Pin size={11} strokeWidth={1.8} />
            </span>
          ) : null}
          {message.status === 'streaming' ? <span className="animate-pulse text-accent">▍</span> : null}
          {actionItems.length > 0 ? (
            <span className="flex items-center opacity-100 transition-opacity duration-[180ms] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
              {actionItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={item.onClick}
                  title={item.label}
                  aria-label={item.label}
                  className={cn(
                    'rounded-pill p-1 transition-colors hover:bg-muted hover:text-accent focus-visible:opacity-100 [@media(hover:hover)]:p-0.5',
                    item.key === 'copy' && copied && 'text-success',
                    item.key === 'pin' && message.pinned && 'text-accent opacity-100',
                  )}
                >
                  {item.icon}
                </button>
              ))}
            </span>
          ) : null}
        </div>
        <div
          ref={bubbleRef}
          onContextMenu={handleContextMenu}
          className={cn(
            'min-w-0 max-w-full rounded-card px-3.5 py-2 text-[14px] leading-relaxed',
            isOwn ? 'bg-bubble text-content' : 'bg-surface shadow-card',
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
            <div className={cn(bodyCollapsible && !bodyExpanded && 'max-h-60 overflow-hidden')}>
              {/* 占位气泡：模型还在思考/等待首 token，别让界面看起来像停了 */}
              {message.status === 'streaming' &&
              message.payload.text.trim().length === 0 &&
              !(message.payload.reasoning ?? '').trim() ? (
                <span className="flex items-center gap-1.5 text-xs text-tertiary">
                  <span className="flex gap-0.5 text-accent">
                    <span className="animate-bounce [animation-delay:-0.3s]">●</span>
                    <span className="animate-bounce [animation-delay:-0.15s]">●</span>
                    <span className="animate-bounce">●</span>
                  </span>
                  {t('rooms.thinking')}…
                </span>
              ) : message.status === 'failed' &&
                message.payload.text.trim().length === 0 &&
                !(message.payload.reasoning ?? '').trim() ? (
                // 失败但没有半截正文：以前是一个空泡，看起来像模型自己停了
                <span className="text-xs">{t('rooms.messageFailed')}</span>
              ) : (
                <Markdown text={message.payload.text} onCite={onCite} status={message.status} />
              )}
            </div>
          ) : null}
          {canSpeak || canFullscreen ? (
            <div className="mt-1.5 flex items-center gap-1">
              {canSpeak ? (
                <button
                  type="button"
                  onClick={() => void handleSpeak()}
                  className="flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {speaking ? <Loader2 size={12} className="animate-spin" /> : <Volume2 size={12} />}
                  {speaking ? t('room.stopSpeaking') : t('room.speak')}
                </button>
              ) : null}
              {canSpeak && speakError ? (
                <span className="text-[11px] text-danger">{t(speakError)}</span>
              ) : null}
              {canFullscreen ? (
                <button
                  type="button"
                  onClick={() => setFullscreen(true)}
                  title={t('richText.fullscreen')}
                  aria-label={t('richText.fullscreen')}
                  className="flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <Maximize2 size={12} />
                  {t('richText.fullscreen')}
                </button>
              ) : null}
            </div>
          ) : null}
          {(message.payload.type === 'text' || message.payload.type === 'image') &&
          message.payload.imageAssetIds?.length ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {message.payload.imageAssetIds.map((assetId) => (
                <button
                  key={assetId}
                  type="button"
                  onClick={() => setImagePreviewId(assetId)}
                  className="group"
                >
                  <img
                    src={`/api/assets/${assetId}`}
                    alt=""
                    loading="lazy"
                    className="max-h-52 max-w-72 cursor-zoom-in rounded-[12px] object-contain transition-transform group-hover:scale-[1.02]"
                  />
                </button>
              ))}
            </div>
          ) : null}
          {audioAttachments.map((a) => (
            <VoicePlayer key={a.assetId} src={`/api/assets/${a.assetId}`} />
          ))}
          {bodyCollapsible ? (
            <button
              type="button"
              onClick={() => setBodyExpanded((v) => !v)}
              className="mt-1 flex items-center gap-0.5 text-[11px] text-accent transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronDown
                size={11}
                strokeWidth={1.8}
                className={cn('transition-transform', bodyExpanded && 'rotate-180')}
              />
              {bodyExpanded ? t('rooms.collapseText') : t('rooms.expandText')}
            </button>
          ) : null}
          {message.payload.type === 'quote' &&
          (message.payload.refs.length > 0 || refsOmittedOf(message.payload) > 0) ? (
            <QuoteCards
              refs={message.payload.refs}
              omitted={refsOmittedOf(message.payload)}
              resolveHuman={resolveRefMeta}
              onJump={onJumpRef}
              highlightId={cardHighlightId}
            />
          ) : null}
          {message.payload.type === 'text' && message.payload.summaryOf?.length ? (
            <SummarySources
              sources={summarySources ?? []}
              count={message.payload.summaryOf.length}
              onJump={onJumpRef}
            />
          ) : null}
          {message.payload.type === 'text' && message.payload.artifacts?.length ? (
            <div className="mt-2">
              <ArtifactList roomId={message.roomId} artifacts={message.payload.artifacts} />
            </div>
          ) : null}
          {visibleChainParts.length > 0 ? (
            <div className="mt-2 flex flex-col gap-2">
              {visibleChainParts.map((part) => {
                if (part.payload.type === 'tool') {
                  return (
                    <div key={part.id} className="flex flex-col gap-1.5">
                      <ToolCallCard embedded calls={part.payload.calls} round={part.payload.round} />
                      <ArtifactList roomId={message.roomId} artifacts={part.payload.artifacts} />
                    </div>
                  )
                }
                if (part.payload.type !== 'text' && part.payload.type !== 'quote') return null
                return (
                  <div key={part.id} className="border-t border-line pt-2">
                    <Markdown text={part.payload.text} onCite={onCite} status={part.status} />
                    {part.payload.type === 'quote' &&
                    (part.payload.refs.length > 0 || refsOmittedOf(part.payload) > 0) ? (
                      <QuoteCards
                        refs={part.payload.refs}
                        omitted={refsOmittedOf(part.payload)}
                        resolveHuman={resolveRefMeta}
                        onJump={onJumpRef}
                        highlightId={cardHighlightId}
                      />
                    ) : null}
                    {part.status === 'streaming' ? (
                      <span className="animate-pulse text-accent">▍</span>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
          {taskGroup ? (
            <>
              <ToolProcessSection roomId={message.roomId} parts={taskGroup.processParts} />
              {visibleGroupContents.length > 0 ? (
                <div className="mt-2 flex flex-col gap-2">
                  {visibleGroupContents.map((part) => {
                    if (part.payload.type !== 'text' && part.payload.type !== 'quote') return null
                    return (
                      <div key={part.id} className="border-t border-line pt-2">
                        <Markdown text={part.payload.text} onCite={onCite} status={part.status} />
                        {part.payload.type === 'quote' &&
                        (part.payload.refs.length > 0 || refsOmittedOf(part.payload) > 0) ? (
                          <QuoteCards
                            refs={part.payload.refs}
                            omitted={refsOmittedOf(part.payload)}
                            resolveHuman={resolveRefMeta}
                            onJump={onJumpRef}
                            highlightId={cardHighlightId}
                          />
                        ) : null}
                        {part.status === 'streaming' ? (
                          <span className="animate-pulse text-accent">▍</span>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </>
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
          <span className="hidden text-[10px] text-tertiary sm:inline">
            {message.tokensIn + message.tokensOut} tokens · ¥{message.cost.toFixed(6)}
            {message.costEstimated ? ' ~' : ''}
          </span>
        ) : null}
        {isPersona && message.status === 'done' && canAct && onSendReaction ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <ReactionButton
              icon={<span aria-hidden>🌸</span>}
              count={reactionCounts?.flower ?? 0}
              label={t('signals.sendFlower')}
              hoverClass="hover:border-success/50 hover:text-success hover:bg-success-soft"
              onClick={handleReactionClick('flower')}
            />
            <ReactionButton
              icon={<span aria-hidden>🍅</span>}
              count={reactionCounts?.tomato ?? 0}
              label={t('signals.sendTomato')}
              hoverClass="hover:border-danger/50 hover:text-danger hover:bg-danger-soft"
              onClick={handleReactionClick('tomato')}
            />
          </div>
        ) : null}
      </div>
      {isPersona && persona && profileAnchor ? (
        <PersonaProfilePopover
          persona={persona}
          personaLabel={personaLabel}
          canVote={Boolean(canAct)}
          anchor={profileAnchor}
          onClose={() => setProfileAnchor(null)}
        />
      ) : null}
      {menuAt ? (
        <BubbleContextMenu items={actionItems} x={menuAt.x} y={menuAt.y} onClose={() => setMenuAt(null)} />
      ) : null}
      {fullscreen
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 flex flex-col bg-surface"
            >
              <button
                type="button"
                onClick={() => setFullscreen(false)}
                title={t('common.close')}
                aria-label={t('common.close')}
                className="absolute right-4 top-4 z-10 rounded-full border border-line bg-surface p-1.5 text-secondary shadow-card transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X size={16} strokeWidth={1.8} />
              </button>
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
                <div className="mx-auto w-full max-w-[920px] text-[15px] leading-relaxed">
                  <Markdown text={speakableText} onCite={onCite} status={message.status} />
                  {bodyArtifacts?.length ? (
                    <div className="mt-3">
                      <ArtifactList roomId={message.roomId} artifacts={bodyArtifacts} />
                    </div>
                  ) : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
      {imagePreviewId
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
              onClick={() => setImagePreviewId(null)}
            >
              <img
                src={`/api/assets/${imagePreviewId}`}
                alt=""
                className="max-h-[88vh] max-w-[88vw] rounded-[16px] shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              />
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

interface ActionItem {
  key: string
  label: string
  icon: ReactNode
  onClick: () => void
}

/** 并行批次的总结帖：默认收起，展开后可逐条跳回被汇总的原帖 */
function SummarySources({
  sources,
  count,
  onJump,
}: {
  sources: SummarySource[]
  count: number
  onJump: (id: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)

  return (
    <div className="mt-1.5 min-w-0 rounded-tag border border-line bg-muted/60">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-tertiary transition-colors hover:text-content"
      >
        <Layers size={11} strokeWidth={1.7} className="shrink-0" />
        <span className="flex-1 truncate text-left">{t('rooms.summarySources', { count })}</span>
        <ChevronDown
          size={11}
          strokeWidth={1.8}
          className={cn('shrink-0 transition-transform duration-[180ms]', open && 'rotate-180')}
        />
      </button>
      {open && sources.length > 0 ? (
        <div className="flex flex-col gap-1 px-2.5 pb-2">
          {sources.map((source) => (
            <button
              key={source.id}
              type="button"
              onClick={() => onJump(source.id)}
              className="min-w-0 rounded-tag bg-surface px-2 py-1.5 text-left transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <span className="block text-[11px] font-medium text-secondary">{source.name}</span>
              <span className="line-clamp-2 text-[12px] text-tertiary">{source.text}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 气泡右键菜单：长消息时在光标位置就近给出 引用/钉住/回复/复制 */
function BubbleContextMenu({
  items,
  x,
  y,
  onClose,
}: {
  items: ActionItem[]
  x: number
  y: number
  onClose: () => void
}) {
  useEffect(() => {
    const close = () => onClose()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  return createPortal(
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label={items[0]?.label}
        onClick={onClose}
        onContextMenu={close}
        className="fixed inset-0 z-40 cursor-default bg-transparent"
      />
      <div
        role="menu"
        style={{ left: x, top: y }}
        className="fixed z-50 min-w-[168px] rounded-card border border-line bg-surface py-1 shadow-card"
      >
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            onClick={() => {
              item.onClick()
              onClose()
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-secondary transition-colors hover:bg-muted hover:text-content"
          >
            <span className="text-tertiary">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </>,
    document.body,
  )
}

/** 复制消息正文：优先剪贴板 API，失败降级 execCommand；成功后短暂反馈"已复制" */
function useCopyAction(text: string | null) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
    },
    [],
  )

  const copy = useCallback(async () => {
    if (text == null) return
    const ok = await copyText(text)
    if (ok) {
      setCopied(true)
      if (timerRef.current) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1400)
    }
  }, [text])

  return { copied, copy, label: copied ? t('rooms.copied') : t('rooms.copy') }
}

function ReactionButton({
  icon,
  count,
  label,
  hoverClass,
  onClick,
}: {
  icon: ReactNode
  count: number
  label: string
  hoverClass: string
  onClick: (ev: ReactMouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'flex items-center gap-1 rounded-pill border border-line px-1.5 py-0.5 text-[11px] text-tertiary transition-colors duration-150',
        hoverClass,
      )}
    >
      {icon}
      <span>{count}</span>
    </button>
  )
}

/**
 * 推理模型思考区：生成中实时展开（头部"思考中"脉冲），
 * 生成结束自动折叠为一行"思考过程"，可随时点开回看。
 */
function ThoughtBlock({ reasoning, streaming }: { reasoning: string; streaming: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(streaming)
  const wasStreaming = useRef(streaming)
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      wasStreaming.current = false
      setOpen(false)
    }
  }, [streaming])

  return (
    <div className="mb-1.5 min-w-0 rounded-tag border border-line bg-muted/70 no-underline">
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

/* --------------------------- 花/茄点击动效 --------------------------- */

interface ReactionFxArgs {
  layer: HTMLDivElement | null
  kind: ReactionKind
  fromEl: HTMLElement
  bubbleEl: HTMLDivElement | null
}

const rand = (min: number, max: number) => min + Math.random() * (max - min)

/**
 * 在消息行的粒子层里播放一次性动效：
 * - 番茄：从按钮沿抛物线砸向气泡，💥 爆开后拍成一坨碎番茄并溅汁；
 * - 花：主花带着花瓣从按钮摇摆上升、旋转淡出。
 * prefers-reduced-motion 下降级为原地短淡入淡出。
 */
function spawnReactionFx({ layer, kind, fromEl, bubbleEl }: ReactionFxArgs): void {
  if (!layer) return
  const layerRect = layer.getBoundingClientRect()
  const fromRect = fromEl.getBoundingClientRect()
  const ox = fromRect.left + fromRect.width / 2 - layerRect.left
  const oy = fromRect.top + fromRect.height / 2 - layerRect.top

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    spawnEmoji(layer, kind === 'flower' ? '🌸' : '🍅', ox, oy, 'fx-fade-quiet')
    return
  }

  if (kind === 'flower') {
    spawnFlowerFx(layer, ox, oy)
    return
  }
  spawnTomatoFx(layer, ox, oy, bubbleEl, layerRect)
}

function spawnFlowerFx(layer: HTMLDivElement, ox: number, oy: number): void {
  // 四瓣花瓣先飘，主花随后
  for (let i = 0; i < 4; i += 1) {
    spawnEmoji(
      layer,
      '🌸',
      ox,
      oy,
      'fx-petal',
      {
        '--fx-dx': `${rand(-74, 74)}px`,
        '--fx-dy': `${rand(-120, -185)}px`,
        '--fx-rot': `${rand(-90, 90)}deg`,
        '--fx-delay': `${i * 70}ms`,
        '--fx-size': `${rand(1.1, 1.5)}em`,
      },
      1500,
    )
  }
  spawnEmoji(layer, '🌸', ox, oy, 'fx-flower', {
    '--fx-dx': `${rand(-34, 34)}px`,
    '--fx-dy': `${rand(-92, -132)}px`,
    '--fx-rot': `${rand(-46, 46)}deg`,
    '--fx-sway': `${rand(14, 30)}px`,
  })
}

function spawnTomatoFx(
  layer: HTMLDivElement,
  ox: number,
  oy: number,
  bubbleEl: HTMLDivElement | null,
  layerRect: DOMRect,
): void {
  // 落点：气泡朝头像一侧的上沿附近；没有气泡参照时就近砸在按钮上方
  let tx = ox + rand(-18, 18)
  let ty = oy - 40
  if (bubbleEl) {
    const r = bubbleEl.getBoundingClientRect()
    tx = r.left - layerRect.left + rand(10, Math.max(14, r.width * 0.35))
    ty = r.top - layerRect.top + r.height * rand(0.2, 0.45)
  }
  const flying = spawnEmoji(
    layer,
    '🍅',
    ox,
    oy,
    'fx-tomato',
    {
      '--fx-dx': `${tx - ox}px`,
      '--fx-dy': `${ty - oy}px`,
      '--fx-rot': `${rand(-260, -150)}deg`,
      '--fx-lift': `${rand(-48, -28)}px`,
    },
    520,
  )
  window.setTimeout(() => {
    // 撞击闪光
    spawnEmoji(layer, '💥', tx, ty, 'fx-bonk', {
      '--fx-rot': `${rand(-25, 25)}deg`,
    })
    // 碎成一坨：拍扁的番茄
    spawnEmoji(
      layer,
      '🍅',
      tx,
      ty,
      'fx-splat',
      {
        '--fx-rot': `${rand(-18, 18)}deg`,
      },
      900,
    )
    // 溅出的汁滴
    for (let i = 0; i < 6; i += 1) {
      const ang = rand(-Math.PI * 0.95, -Math.PI * 0.05)
      const dist = rand(30, 62)
      const drop = document.createElement('span')
      drop.className = 'fx-juice'
      drop.setAttribute('aria-hidden', 'true')
      drop.style.left = `${tx}px`
      drop.style.top = `${ty}px`
      drop.style.setProperty('--fx-ddx', `${Math.cos(ang) * dist}px`)
      drop.style.setProperty('--fx-ddy', `${Math.sin(ang) * dist}px`)
      drop.style.setProperty('--fx-size', `${rand(8, 13)}px`)
      layer.appendChild(drop)
      window.setTimeout(() => drop.remove(), 720)
    }
  }, 430)
}

/** 生成一个绝对定位的 emoji 粒子；ttl 到点自动移除 */
function spawnEmoji(
  layer: HTMLDivElement,
  text: string,
  x: number,
  y: number,
  className: string,
  vars: Record<string, string> = {},
  ttl = 1300,
): HTMLSpanElement {
  const el = document.createElement('span')
  el.className = `fx-particle ${className}`
  el.setAttribute('aria-hidden', 'true')
  el.textContent = text
  el.style.left = `${x}px`
  el.style.top = `${y}px`
  for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v)
  layer.appendChild(el)
  window.setTimeout(() => el.remove(), ttl)
  return el
}
