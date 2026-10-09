import { useTranslation } from 'react-i18next'
import type { BoardItemDto } from '@zebby/shared'
import { Badge, Button, TextArea } from '../../components/ui.js'

export interface BoardPanelProps {
  board: BoardItemDto[]
  isClosed: boolean
  draft: string
  onDraftChange: (value: string) => void
  onCreate: () => void
  onPatch: (itemId: string, patch: { status: BoardItemDto['status'] }) => void
  assigneeName: (item: BoardItemDto) => string | null
}

export function BoardPanel({
  board,
  isClosed,
  draft,
  onDraftChange,
  onCreate,
  onPatch,
  assigneeName,
}: BoardPanelProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col gap-2">
      {board.length === 0 ? (
        <p className="py-4 text-center text-xs text-tertiary">{t('rooms.boardEmpty')}</p>
      ) : (
        board.map((item) => {
          const assignee = assigneeName(item)
          return (
            <div
              key={item.id}
              className="flex flex-col gap-1.5 rounded-card border border-line bg-surface px-3 py-2 text-sm"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Badge
                  tone={item.status === 'suspended' ? 'danger' : item.status === 'in_progress' ? 'success' : undefined}
                >
                  {t(
                    item.status === 'in_progress'
                      ? 'rooms.boardStatusInProgress'
                      : item.status === 'suspended'
                        ? 'rooms.boardStatusSuspended'
                        : 'rooms.boardStatusPending',
                  )}
                </Badge>
                {assignee ? (
                  <span className="ml-auto text-[11px] text-tertiary">
                    {t('rooms.boardAssignee')}：{assignee}
                  </span>
                ) : null}
              </div>
              <span className="break-words">{item.content}</span>
              {!isClosed ? (
                <span className="flex flex-wrap items-center gap-1">
                  {item.status === 'pending' ? (
                    <Button
                      variant="ghost"
                      className="!px-2 py-1 text-xs"
                      onClick={() => onPatch(item.id, { status: 'in_progress' })}
                    >
                      {t('rooms.boardMarkInProgress')}
                    </Button>
                  ) : null}
                  {item.status === 'suspended' ? (
                    <Button
                      variant="ghost"
                      className="!px-2 py-1 text-xs"
                      onClick={() => onPatch(item.id, { status: 'pending' })}
                    >
                      {t('rooms.boardMarkPending')}
                    </Button>
                  ) : null}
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
        })
      )}
      {!isClosed ? (
        <div className="flex flex-col gap-2 pt-1">
          <TextArea
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            rows={2}
            placeholder={t('rooms.boardAddPlaceholder')}
            className="text-sm"
          />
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
