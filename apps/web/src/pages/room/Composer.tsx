import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Hand,
  MessagesSquare,
  Quote as QuoteIcon,
  Reply as ReplyIcon,
  SendHorizontal,
  X,
} from 'lucide-react'
import { Button, TextArea } from '../../components/ui.js'

export interface ComposerChip {
  kind: 'quote' | 'reply'
  name: string
}

export interface ComposerProps {
  isClosed: boolean
  draft: string
  onDraftChange: (value: string) => void
  myHandRaised: boolean
  onSend: () => void
  /** 输入态变化：开始/停止打字 */
  onTyping: (typing: boolean) => void
  onToggleHand: () => void
  showInvokeAll: boolean
  onInvokeAll: () => void
  chip: ComposerChip | null
  onCancelChip: () => void
}

export function Composer({
  isClosed,
  draft,
  onDraftChange,
  myHandRaised,
  onSend,
  onTyping,
  onToggleHand,
  showInvokeAll,
  onInvokeAll,
  chip,
  onCancelChip,
}: ComposerProps) {
  const { t } = useTranslation()
  const typingSent = useRef(false)

  return (
    <>
      {/* 引用/回复目标 chip */}
      {chip ? (
        <div className="mx-auto w-full max-w-3xl px-6 pb-2">
          <div className="flex items-center gap-2 rounded-tag bg-muted px-3 py-1.5 text-xs">
            {chip.kind === 'quote' ? (
              <QuoteIcon size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
            ) : (
              <ReplyIcon size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
            )}
            <span className="shrink-0 text-secondary">
              {chip.kind === 'quote'
                ? t('rooms.quoteChip', { name: chip.name })
                : t('rooms.replyChip', { name: chip.name })}
            </span>
            <button
              type="button"
              className="ml-auto shrink-0 rounded-pill p-0.5 text-tertiary transition-colors hover:text-content"
              aria-label={t('rooms.chipCancel')}
              onClick={onCancelChip}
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
              onDraftChange(e.target.value)
              if (!typingSent.current && e.target.value.trim()) {
                typingSent.current = true
                onTyping(true)
              }
            }}
            onBlur={() => {
              if (typingSent.current) {
                typingSent.current = false
                onTyping(false)
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                typingSent.current = false
                onTyping(false)
                onSend()
              }
            }}
          />
          {!isClosed ? (
            <Button
              variant={myHandRaised ? 'primary' : 'secondary'}
              onClick={onToggleHand}
              aria-pressed={myHandRaised}
              title={myHandRaised ? t('rooms.lowerHand') : t('rooms.raiseHand')}
              aria-label={myHandRaised ? t('rooms.lowerHand') : t('rooms.raiseHand')}
              className="h-[38px] w-[38px] !px-0"
            >
              <Hand size={16} strokeWidth={1.6} />
            </Button>
          ) : null}
          <Button
            onClick={onSend}
            disabled={isClosed || draft.trim().length === 0}
            aria-label={t('rooms.send')}
            className="h-[38px] w-[38px] !px-0"
          >
            <SendHorizontal size={17} strokeWidth={1.5} />
          </Button>
        </div>
        {showInvokeAll ? (
          <div className="mx-auto mt-2 flex max-w-3xl items-center gap-2">
            <Button variant="secondary" onClick={onInvokeAll} className="py-1.5 text-xs">
              <MessagesSquare size={14} strokeWidth={1.5} />
              {t('rooms.invokeAll')}
            </Button>
            <span className="text-xs text-tertiary">{t('rooms.invokeHint')}</span>
          </div>
        ) : null}
      </div>
    </>
  )
}
