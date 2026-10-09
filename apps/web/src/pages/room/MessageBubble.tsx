import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Brain,
  ChevronDown,
  MessagesSquare,
  Pin,
  Quote as QuoteIcon,
  Reply as ReplyIcon,
} from 'lucide-react'
import type { MessageDto } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { Markdown } from '../../components/Markdown.js'
import { QuoteCards, type HumanRefMeta } from '../../components/QuoteCard.js'
import { cn } from '../../components/ui.js'

export interface MessageBubbleProps {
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
  /** 房主可钉住关键发言 */
  pinnable?: boolean
  onPin?: (pinned: boolean) => void
}

export function MessageBubble({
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
  pinnable,
  onPin,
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
              {pinnable && onPin ? (
                <button
                  type="button"
                  onClick={() => onPin(!message.pinned)}
                  title={message.pinned ? t('rooms.unpin') : t('rooms.pin')}
                  aria-label={message.pinned ? t('rooms.unpin') : t('rooms.pin')}
                  className={cn(
                    'rounded-pill p-0.5 transition-colors hover:bg-muted hover:text-accent focus-visible:opacity-100',
                    message.pinned && 'text-accent opacity-100',
                  )}
                >
                  <Pin size={12} strokeWidth={1.6} />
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
