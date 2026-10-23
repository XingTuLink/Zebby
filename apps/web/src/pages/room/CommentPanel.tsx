import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageDto } from '@zebby/shared'
import { MessageSquarePlus } from 'lucide-react'
import { Markdown } from '../../components/Markdown.js'
import { EmptyState } from '../../components/ui.js'

/** 旁观批注面板：只列出议事模式下在场者写下的旁注，按时间正序 */
export function CommentPanel({ comments }: { comments: MessageDto[] }) {
  const { t, i18n } = useTranslation()

  const ordered = useMemo(
    () => [...comments].sort((a, b) => a.createdAt - b.createdAt),
    [comments],
  )

  if (ordered.length === 0) {
    return (
      <EmptyState
        icon={<MessageSquarePlus size={26} strokeWidth={1.25} />}
        text={t('rooms.commentsEmpty')}
      />
    )
  }

  const timeLabel = (ts: number) =>
    new Intl.DateTimeFormat(i18n.language, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts))

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-tertiary">{t('rooms.commentsHint')}</p>
      {ordered.map((comment) => {
        const payload = comment.payload
        if (payload.type !== 'comment') return null
        return (
          <article key={comment.id} className="rounded-card border border-line bg-surface p-3">
            <header className="mb-1.5 flex items-baseline gap-2">
              <span className="min-w-0 truncate text-[13px] font-medium text-content">
                {payload.authorName}
              </span>
              <span className="shrink-0 text-[11px] text-tertiary">
                {timeLabel(comment.createdAt)}
              </span>
            </header>
            <div className="break-words text-[13px] text-secondary">
              <Markdown text={payload.text} />
            </div>
          </article>
        )
      })}
    </div>
  )
}
