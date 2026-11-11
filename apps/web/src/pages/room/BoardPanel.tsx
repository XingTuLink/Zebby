import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BoardItemDto } from '@zebby/shared'
import { Badge, Button, Select, TextArea } from '../../components/ui.js'

export interface BoardPanelProps {
  board: BoardItemDto[]
  isClosed: boolean
  draft: string
  assignee: string
  assigneeOptions: Array<{ value: string; label: string }>
  onDraftChange: (value: string) => void
  onAssigneeChange: (value: string) => void
  onCreate: () => void
  onPatch: (itemId: string, patch: { status: BoardItemDto['status'] }) => void
  assigneeName: (item: BoardItemDto) => string | null
  raisedByName: (item: BoardItemDto) => string | null
  onJumpToMessage: (messageId: string) => void
}

export function BoardPanel({
  board,
  isClosed,
  draft,
  assignee,
  assigneeOptions,
  onDraftChange,
  onAssigneeChange,
  onCreate,
  onPatch,
  assigneeName,
  raisedByName,
  onJumpToMessage,
}: BoardPanelProps) {
  const { t, i18n } = useTranslation()
  const active = board.filter((item) => item.status !== 'decided')
  const decided = board.filter((item) => item.status === 'decided').reverse()
  const [processedOpen, setProcessedOpen] = useState(true)
  const previousDecided = useRef(decided.length)

  // 新处理完的事项默认展开，避免用户以为条目“消失”了
  useEffect(() => {
    if (decided.length > previousDecided.current) setProcessedOpen(true)
    previousDecided.current = decided.length
  }, [decided.length])

  const formatTime = (ts: number) =>
    new Intl.DateTimeFormat(i18n.language, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts))

  return (
    <div className="flex flex-col gap-2">
      <p className="rounded-card border border-line bg-surface px-3 py-2 text-xs leading-relaxed text-secondary">
        {t('rooms.boardIntro')}
      </p>

      {active.length === 0 && decided.length === 0 ? (
        <p className="py-4 text-center text-xs text-tertiary">{t('rooms.boardEmpty')}</p>
      ) : null}
      {active.length === 0 && decided.length > 0 ? (
        <p className="py-2 text-center text-xs text-tertiary">{t('rooms.boardAllDone')}</p>
      ) : null}

      {active.map((item) => {
        const owner = assigneeName(item)
        const raisedBy = raisedByName(item)
        return (
          <div
            key={item.id}
            className="flex flex-col gap-1.5 rounded-card border border-line bg-surface px-3 py-2 text-sm"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge tone="muted">{t('rooms.boardStatusPending')}</Badge>
              <span className="ml-auto text-[11px] text-tertiary">
                {t('rooms.boardAssignee')}：{owner ?? t('rooms.boardUnassigned')}
              </span>
            </div>
            <span className="break-words">{item.content}</span>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-tertiary">
              <span>
                {t('rooms.boardRaisedBy')}：{raisedBy ?? t('rooms.boardUnknownMember')}
              </span>
              <span>{formatTime(item.raisedAt)}</span>
              {item.sourceMessageId ? (
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => onJumpToMessage(item.sourceMessageId!)}
                >
                  {t('rooms.boardSource')}
                </button>
              ) : null}
            </div>
            {item.note ? (
              <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-tertiary">
                {t('rooms.boardNote')}：{item.note}
              </p>
            ) : null}
            {!isClosed ? (
              <span className="flex flex-wrap items-center gap-1">
                <Button
                  variant="ghost"
                  className="!px-2 py-1 text-xs"
                  onClick={() => onPatch(item.id, { status: 'decided' })}
                >
                  {t('rooms.boardDecide')}
                </Button>
              </span>
            ) : null}
          </div>
        )
      })}

      {decided.length > 0 ? (
        <div className="flex flex-col gap-2 pt-1">
          <button
            type="button"
            className="flex items-center justify-between rounded-card border border-line bg-surface px-3 py-1.5 text-xs text-secondary"
            onClick={() => setProcessedOpen((open) => !open)}
          >
            <span>{t('rooms.boardProcessedCount', { count: decided.length })}</span>
            <span className="text-tertiary">
              {processedOpen ? t('rooms.boardCollapse') : t('rooms.boardExpand')}
            </span>
          </button>
          {processedOpen
            ? decided.map((item) => {
                const raisedBy = raisedByName(item)
                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-1.5 rounded-card border border-line bg-surface px-3 py-2 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Badge tone="success">{t('rooms.boardStatusDone')}</Badge>
                      <span className="ml-auto text-[11px] text-tertiary">
                        {t('rooms.boardProcessedBy')}：
                        {item.decidedBy ?? t('rooms.boardUnknownMember')}
                      </span>
                    </div>
                    <span className="break-words text-secondary">{item.content}</span>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-tertiary">
                      {item.decidedAt ? (
                        <span>
                          {t('rooms.boardProcessedAt')}：{formatTime(item.decidedAt)}
                        </span>
                      ) : null}
                      <span>
                        {t('rooms.boardRaisedBy')}：
                        {raisedBy ?? t('rooms.boardUnknownMember')}
                      </span>
                      {item.sourceMessageId ? (
                        <button
                          type="button"
                          className="text-accent hover:underline"
                          onClick={() => onJumpToMessage(item.sourceMessageId!)}
                        >
                          {t('rooms.boardSource')}
                        </button>
                      ) : null}
                    </div>
                    {item.note ? (
                      <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-tertiary">
                        {t('rooms.boardNote')}：{item.note}
                      </p>
                    ) : null}
                    {!isClosed ? (
                      <span className="flex flex-wrap items-center gap-1">
                        <Button
                          variant="ghost"
                          className="!px-2 py-1 text-xs"
                          onClick={() => onPatch(item.id, { status: 'pending' })}
                        >
                          {t('rooms.boardReopen')}
                        </Button>
                      </span>
                    ) : null}
                  </div>
                )
              })
            : null}
        </div>
      ) : null}

      {!isClosed ? (
        <div className="flex flex-col gap-2 pt-1">
          <TextArea
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            rows={2}
            placeholder={t('rooms.boardAddPlaceholder')}
            className="text-sm"
          />
          <Select
            value={assignee}
            onChange={(e) => onAssigneeChange(e.target.value)}
            className="text-xs"
          >
            {assigneeOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Button
            variant="secondary"
            className="py-1.5 text-xs"
            disabled={draft.trim().length === 0}
            onClick={onCreate}
          >
            {t('rooms.boardAdd')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
