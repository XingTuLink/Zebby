import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MessagesSquare, Reply as ReplyIcon, SendHorizontal, X } from 'lucide-react'
import type { MessageDto, Persona, RoomMemberDto } from '@zebby/shared'
import type { HumanRefMeta } from '../../components/QuoteCard.js'
import { Button, TextArea } from '../../components/ui.js'
import { MessageBubble } from './MessageBubble.js'
import { isOwnMessage, resolveAvatar, resolveName } from './messageView.js'

export interface ThreadPopoverProps {
  root: MessageDto
  replies: MessageDto[]
  members: RoomMemberDto[]
  personaById: Map<string, Persona>
  humanAvatar: string | null
  /** 分身标签：坐职能席时显示主持人/秘书/起草人，否则显示通用分身文案 */
  resolvePersonaLabel: (personaId: string | null) => string
  highlightId: string | null
  resolveRefMeta: (id: string) => HumanRefMeta | undefined
  onJumpRef: (id: string) => void
  popoverReplyId: string | null
  setPopoverReplyId: (id: string | null) => void
  canSend: boolean
  /** 当前会话本人身份（账号 user id / 访客席位 id），用于消息左右归属 */
  self: { userId?: string | null; memberId?: string | null }
  onClose: () => void
  onSubmit: (text: string, replyToId: string | null) => Promise<boolean>
  scrollRef: React.RefObject<HTMLDivElement>
}

export function ThreadPopover({
  root,
  replies,
  members,
  personaById,
  humanAvatar,
  resolvePersonaLabel,
  highlightId,
  resolveRefMeta,
  onJumpRef,
  popoverReplyId,
  setPopoverReplyId,
  canSend,
  self,
  onClose,
  onSubmit,
  scrollRef,
}: ThreadPopoverProps) {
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
    <div className="fixed inset-0 z-40 flex items-center justify-center p-3 sm:p-6">
      <button
        type="button"
        aria-label={t('rooms.threadTitle')}
        className="absolute inset-0 cursor-default bg-overlay"
        onClick={onClose}
      />
      <div className="relative flex h-[72dvh] max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-card bg-surface shadow-card">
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
              avatarRef={resolveAvatar(root, members, personaById, humanAvatar)}
              personaLabel={resolvePersonaLabel(root.personaId)}
              persona={root.personaId ? personaById.get(root.personaId) : undefined}
              highlighted={highlightId === root.id}
              cardHighlightId={highlightId}
              replyToName={root.replyToId ? resolveRefMeta(root.replyToId)?.name ?? null : null}
              resolveRefMeta={resolveRefMeta}
              onJumpRef={onJumpRef}
              isOwn={isOwnMessage(root, self)}
            />
            {replies.length > 0 ? <div className="border-t border-line" /> : null}
            {replies.map((m) => (
              <MessageBubble
                key={m.id}
                message={m}
                displayName={resolveName(m, members, personaById)}
                avatarRef={resolveAvatar(m, members, personaById, humanAvatar)}
                personaLabel={resolvePersonaLabel(m.personaId)}
                persona={m.personaId ? personaById.get(m.personaId) : undefined}
                highlighted={highlightId === m.id}
                cardHighlightId={highlightId}
                replyToName={m.replyToId ? resolveRefMeta(m.replyToId)?.name ?? null : null}
                resolveRefMeta={resolveRefMeta}
                onJumpRef={onJumpRef}
                canAct={canSend}
                onReply={() => setPopoverReplyId(m.id)}
                isOwn={isOwnMessage(m, self)}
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
