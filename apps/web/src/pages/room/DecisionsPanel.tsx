import { useTranslation } from 'react-i18next'
import type { DecisionDto } from '@zebby/shared'
import { MinutesExportLinks } from '../../components/MinutesExport.js'
import { Badge, Button, TextArea } from '../../components/ui.js'
import { Markdown } from '../../components/Markdown.js'

export interface DecisionsPanelProps {
  roomId: string
  decisions: DecisionDto[]
  isClosed: boolean
  /** 房主或持 room.export 权限点的账号才显示导出入口 */
  canExport: boolean
  /** 签字归档仅房主可执行，非房主只显示说明 */
  isHost: boolean
  busy: boolean
  drafts: Record<string, string>
  onDraftChange: (decisionId: string, value: string) => void
  onDraft: () => void
  onObject: (decisionId: string) => void
  onSign: (decisionId: string) => void
}

export function DecisionsPanel({
  roomId,
  decisions,
  isClosed,
  canExport,
  isHost,
  busy,
  drafts,
  onDraftChange,
  onDraft,
  onObject,
  onSign,
}: DecisionsPanelProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col gap-3">
      {!isClosed ? (
        <Button variant="secondary" className="w-full py-1.5 text-xs" disabled={busy} onClick={onDraft}>
          {t('rooms.decisionDraft')}
        </Button>
      ) : null}
      {decisions.length === 0 ? (
        <p className="py-4 text-center text-xs text-tertiary">{t('rooms.decisionsEmpty')}</p>
      ) : (
        decisions.map((d) => {
          const windowOpen =
            d.status !== 'signed' && d.windowExpiresAt !== null && d.windowExpiresAt > Date.now()
          const statusKey =
            d.status === 'signed'
              ? d.objections.length > 0
                ? 'rooms.decisionStatusSignedPartial'
                : 'rooms.decisionStatusSigned'
              : d.status === 'partial_consensus'
                ? 'rooms.decisionStatusPartial'
                : d.status === 'consensus'
                  ? 'rooms.decisionStatusConsensus'
                  : 'rooms.decisionStatusDraft'
          return (
            <div
              key={d.id}
              className="flex flex-col gap-2 rounded-card border border-line bg-surface px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  tone={
                    d.status === 'partial_consensus'
                      ? 'danger'
                      : d.status === 'signed'
                        ? 'success'
                        : undefined
                  }
                >
                  {t(statusKey)}
                </Badge>
                <span className="text-[11px] text-tertiary">
                  {windowOpen
                    ? t('rooms.decisionWindowOpen', {
                        time: new Date(d.windowExpiresAt!).toLocaleString(),
                      })
                    : t('rooms.decisionWindowClosed')}
                </span>
              </div>
              <div className="decision-body text-sm">
                <Markdown text={d.body} />
              </div>
              {d.objections.length > 0 ? (
                <div className="flex flex-col gap-1 border-t border-line pt-2">
                  <span className="text-[11px] font-medium text-secondary">
                    {t('rooms.decisionObjections', { count: d.objections.length })}
                  </span>
                  {d.objections.map((o) => (
                    <div key={o.id} className="rounded-tag bg-danger-soft/40 px-2 py-1 text-xs">
                      <span className="font-medium text-secondary">{o.raiserName}：</span>
                      <span className="text-content">{o.content}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {!isClosed && d.status !== 'signed' ? (
                <div className="flex flex-col gap-1.5">
                  {windowOpen ? (
                    <div className="flex flex-col gap-1.5">
                      <TextArea
                        value={drafts[d.id] ?? ''}
                        onChange={(e) => onDraftChange(d.id, e.target.value)}
                        rows={2}
                        placeholder={t('rooms.decisionObjectionPlaceholder')}
                        className="text-sm"
                      />
                      <Button
                        variant="ghost"
                        className="self-end py-1 text-xs text-danger"
                        disabled={busy || (drafts[d.id] ?? '').trim().length === 0}
                        onClick={() => onObject(d.id)}
                      >
                        {t('rooms.decisionObject')}
                      </Button>
                    </div>
                  ) : null}
                  {isHost ? (
                    <Button
                      variant="primary"
                      className="w-full py-1 text-xs"
                      disabled={busy}
                      onClick={() => onSign(d.id)}
                    >
                      {t('rooms.decisionSign')}
                    </Button>
                  ) : (
                    <span className="self-start text-[11px] text-tertiary">
                      {t('rooms.decisionHostOnly')}
                    </span>
                  )}
                </div>
              ) : null}
            </div>
          )
        })
      )}
      {canExport ? (
        <div className="mt-1 flex flex-col items-start gap-1 border-t border-line pt-2.5">
          <MinutesExportLinks roomId={roomId} compact />
        </div>
      ) : null}
    </div>
  )
}
