import { useTranslation } from 'react-i18next'
import type { SummaryVersionDto } from '@zebby/shared'
import { Button, TextArea, cn } from '../../components/ui.js'

export interface SummaryDraft {
  facts: string
  disagreements: string
  openQuestions: string
}

export interface SummaryPanelProps {
  summary: SummaryVersionDto | null
  isClosed: boolean
  editing: boolean
  busy: boolean
  error: boolean
  draft: SummaryDraft
  onDraftChange: (field: keyof SummaryDraft, value: string) => void
  onStartEdit: () => void
  onSave: () => void
  onCancel: () => void
  onRefresh: () => void
}

const EDIT_FIELDS: Array<[keyof SummaryDraft, 'rooms.summaryFacts' | 'rooms.summaryDisagreements' | 'rooms.summaryOpenQuestions', string]> = [
  ['facts', 'rooms.summaryFacts', 'rooms.summaryEditFactsHint'],
  ['disagreements', 'rooms.summaryDisagreements', 'rooms.summaryEditDisagreementsHint'],
  ['openQuestions', 'rooms.summaryOpenQuestions', 'rooms.summaryEditQuestionsHint'],
]

export function SummaryPanel({
  summary,
  isClosed,
  editing,
  busy,
  error,
  draft,
  onDraftChange,
  onStartEdit,
  onSave,
  onCancel,
  onRefresh,
}: SummaryPanelProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {summary ? (
          <span className="text-xs text-tertiary">
            {t('rooms.summaryVersion', {
              version: summary.version,
              source: t(
                summary.source === 'manual'
                  ? 'rooms.summarySourceManual'
                  : 'rooms.summarySourceAuto',
              ),
            })}
          </span>
        ) : null}
        <span className="flex-1" />
        {error ? <span className="text-xs text-danger">{t('rooms.summaryFailed')}</span> : null}
        {!isClosed && !editing ? (
          <>
            <Button variant="secondary" className="py-1 text-xs" disabled={busy} onClick={onRefresh}>
              {t('rooms.summaryRefresh')}
            </Button>
            <Button variant="ghost" className="py-1 text-xs" onClick={onStartEdit}>
              {t('rooms.summaryEdit')}
            </Button>
          </>
        ) : null}
        {editing ? (
          <>
            <Button variant="primary" className="py-1 text-xs" disabled={busy} onClick={onSave}>
              {t('rooms.summarySave')}
            </Button>
            <Button variant="ghost" className="py-1 text-xs" disabled={busy} onClick={onCancel}>
              {t('rooms.summaryCancel')}
            </Button>
          </>
        ) : null}
      </div>

      {editing ? (
        <div className="flex flex-col gap-3">
          {EDIT_FIELDS.map(([key, labelKey, hintKey]) => (
            <label key={key} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-secondary">{t(labelKey)}</span>
              <TextArea
                value={draft[key]}
                onChange={(e) => onDraftChange(key, e.target.value)}
                rows={key === 'disagreements' ? 4 : 3}
                placeholder={t(hintKey)}
                className="text-sm"
              />
            </label>
          ))}
        </div>
      ) : summary ? (
        <div className="flex flex-col gap-3 text-sm">
          <SummarySection title={t('rooms.summaryFacts')} items={summary.body.facts} />
          <SummarySection
            title={t('rooms.summaryDisagreements')}
            items={summary.body.disagreements.map((d) =>
              [d.party || t('rooms.summaryUnspecifiedParty'), d.claim].join(
                t('rooms.summaryPartySep'),
              ),
            )}
            tone="danger"
          />
          <SummarySection
            title={t('rooms.summaryOpenQuestions')}
            items={summary.body.openQuestions}
            tone="muted"
          />
        </div>
      ) : (
        <p className="py-4 text-center text-xs text-tertiary">{t('rooms.summaryEmpty')}</p>
      )}
    </div>
  )
}

/** 摘要三段中的一段：标题 + 条目列表；空段不渲染 */
function SummarySection({
  title,
  items,
  tone,
}: {
  title: string
  items: string[]
  tone?: 'danger' | 'muted'
}) {
  if (items.length === 0) return null
  return (
    <section className="flex flex-col gap-1">
      <h4
        className={cn(
          'text-xs font-medium',
          tone === 'danger' ? 'text-danger' : tone === 'muted' ? 'text-tertiary' : 'text-secondary',
        )}
      >
        {title}
      </h4>
      <ul className="flex flex-col gap-1">
        {items.map((item, i) => (
          <li key={`${i}-${item.slice(0, 12)}`} className="flex gap-1.5 leading-relaxed">
            <span className="select-none text-tertiary">·</span>
            <span className="min-w-0 break-words">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
