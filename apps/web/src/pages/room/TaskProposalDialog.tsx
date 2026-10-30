import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type {
  TaskOutputSpec,
  TaskProposalConfirm,
  TaskProposalDto,
  TaskReviewerSuggestion,
} from '@zebby/shared'
import { Button, Modal, Select } from '../../components/ui.js'
import { ApiError } from '../../lib/api.js'

/** 按任务时区格式化下次运行时刻；时区非法时退回本地时间 */
function formatAt(at: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(at))
  } catch {
    return new Date(at).toLocaleString()
  }
}

/** 产出要求的人读摘要；无要求时返回 null */
function describeSpec(spec: TaskOutputSpec, t: TFunction): string | null {
  const parts: string[] = []
  if (spec.requireSummary) parts.push(t('task.output.summary'))
  if (spec.requireSources) parts.push(t('task.output.sources'))
  if (spec.requireDate) parts.push(t('task.output.date'))
  if (spec.minItems) parts.push(t('task.output.minItems', { count: spec.minItems }))
  if (spec.windowDays) parts.push(t('task.output.windowDays', { count: spec.windowDays }))
  return parts.length > 0 ? parts.join(t('common.nameSeparator')) : null
}

/**
 * 定时任务草案确认卡：创建/修改都不在服务端落库，
 * 真人确认后才按最终配置写入；可改执行人与审阅方式。
 */
export function TaskProposalDialog(props: {
  proposal: TaskProposalDto | null
  personas: { id: string; name: string }[]
  busy: boolean
  errorKey: string | null
  onClose: () => void
  onConfirm: (proposal: TaskProposalDto, body: TaskProposalConfirm) => void
  onCancel: (proposal: TaskProposalDto) => void
  onSuggest: (proposal: TaskProposalDto) => Promise<TaskReviewerSuggestion | null>
}) {
  const { proposal } = props
  if (!proposal) return null
  // key 绑定提案 id：换一条草案时本地编辑态自动重置
  return <TaskProposalBody key={proposal.id} {...props} proposal={proposal} />
}

function TaskProposalBody({
  proposal,
  personas,
  busy,
  errorKey,
  onClose,
  onConfirm,
  onCancel,
  onSuggest,
}: {
  proposal: TaskProposalDto
  personas: { id: string; name: string }[]
  busy: boolean
  errorKey: string | null
  onClose: () => void
  onConfirm: (proposal: TaskProposalDto, body: TaskProposalConfirm) => void
  onCancel: (proposal: TaskProposalDto) => void
  onSuggest: (proposal: TaskProposalDto) => Promise<TaskReviewerSuggestion | null>
}) {
  const { t } = useTranslation()
  const { draft } = proposal
  const isCreate = draft.op === 'create'
  const [executorId, setExecutorId] = useState(draft.executorPersonaId ?? '')
  const [reviewMode, setReviewMode] = useState(draft.reviewMode)
  const [reviewerId, setReviewerId] = useState(draft.reviewerPersonaId ?? '')
  const [suggestion, setSuggestion] = useState<TaskReviewerSuggestion | null>(null)
  const [suggesting, setSuggesting] = useState(false)
  const [suggestError, setSuggestError] = useState<string | null>(null)

  const taskName = isCreate ? draft.name : draft.taskName
  const nextRunAt = draft.nextRunAt
  const timezone = draft.timezone
  const schedule = isCreate
    ? draft.cronExpr
    : draft.changes.cronExpr ?? null
  const catchUp = isCreate ? draft.catchUp : draft.changes.catchUp
  const outputSpec = isCreate ? draft.outputSpec : draft.changes.outputSpec
  const changedFields = isCreate ? [] : Object.keys(draft.changes)
  const reviewerOptions = personas.filter((persona) => persona.id !== executorId)
  const canConfirm = Boolean(executorId) && (reviewMode !== 'persona' || Boolean(reviewerId))

  async function requestSuggestion() {
    setSuggesting(true)
    setSuggestError(null)
    try {
      const result = await onSuggest(proposal)
      setSuggestion(result)
      if (result?.suggestedPersonaId) {
        setReviewMode('persona')
        setReviewerId(result.suggestedPersonaId)
      }
    } catch (err) {
      setSuggestion(null)
      setSuggestError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setSuggesting(false)
    }
  }

  function confirm() {
    if (!canConfirm) return
    if (isCreate) {
      onConfirm(proposal, {
        op: 'create',
        config: {
          name: draft.name,
          description: draft.description,
          cronExpr: draft.cronExpr,
          timezone: draft.timezone,
          executorPersonaId: executorId,
          reviewMode,
          reviewerPersonaId: reviewMode === 'persona' ? reviewerId : null,
          catchUp: draft.catchUp,
          outputSpec: draft.outputSpec,
        },
      })
      return
    }
    onConfirm(proposal, {
      op: 'update',
      changes: {
        ...draft.changes,
        executorPersonaId: executorId,
        reviewMode,
        reviewerPersonaId: reviewMode === 'persona' ? reviewerId : null,
      },
    })
  }

  return (
    <Modal
      open
      title={t('task.proposalTitle')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => onCancel(proposal)}>
            {t('task.cancel')}
          </Button>
          <Button disabled={busy || !canConfirm} onClick={confirm}>
            {isCreate ? t('task.confirmCreate') : t('task.confirmUpdate')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-secondary">{t('task.proposalHint')}</p>

        <div className="rounded-button border border-line bg-page px-3 py-2">
          <div className="text-[11px] text-tertiary">{t('task.fieldName')}</div>
          <div className="mt-1 text-[13px] text-primary">{taskName}</div>
        </div>

        {isCreate ? (
          <div className="rounded-button border border-line bg-page px-3 py-2">
            <div className="text-[11px] text-tertiary">{t('task.fieldSchedule')}</div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-primary">
              <span>{schedule}</span>
              <span className="text-tertiary">{timezone}</span>
            </div>
          </div>
        ) : (
          <div className="rounded-button border border-line bg-page px-3 py-2">
            <div className="text-[11px] text-tertiary">{t('task.fieldChanged')}</div>
            <div className="mt-1 text-[13px] text-primary">
              {changedFields
                .map((field) => t(`task.field.${field}`, { defaultValue: field }))
                .join(t('common.nameSeparator'))}
            </div>
          </div>
        )}

        <div className="rounded-button border border-line bg-page px-3 py-2">
          <div className="text-[11px] text-tertiary">{t('task.fieldNextRun')}</div>
          <div className="mt-1 text-[13px] text-primary">
            {nextRunAt ? formatAt(nextRunAt, timezone) : t('task.nextRunNone')}
          </div>
        </div>

        {schedule || catchUp || outputSpec ? (
          <div className="rounded-button border border-line bg-page px-3 py-2">
            <div className="text-[11px] text-tertiary">{t('task.fieldOther')}</div>
            <div className="mt-1 flex flex-col gap-1 text-[13px] text-primary">
              {!isCreate && schedule ? (
                <span className="flex flex-wrap items-center gap-2">
                  <span>{schedule}</span>
                  <span className="text-tertiary">{timezone}</span>
                </span>
              ) : null}
              {catchUp ? (
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-tertiary">{t('task.fieldCatchUp')}</span>
                  <span>{t(`task.catchUp.${catchUp}`)}</span>
                </span>
              ) : null}
              {outputSpec ? (
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-tertiary">{t('task.fieldOutput')}</span>
                  <span>{describeSpec(outputSpec, t) ?? t('task.outputNone')}</span>
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-tertiary">{t('task.fieldExecutor')}</span>
          <Select
            value={executorId}
            onChange={(e) => setExecutorId(e.target.value)}
            disabled={busy}
            className="h-8 w-full rounded-button border border-line bg-page px-2 text-[13px] text-primary"
          >
            {personas.map((persona) => (
              <option key={persona.id} value={persona.id}>
                {persona.name}
              </option>
            ))}
          </Select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-tertiary">{t('task.fieldReview')}</span>
          <Select
            value={reviewMode}
            onChange={(e) => setReviewMode(e.target.value as typeof reviewMode)}
            disabled={busy}
            className="h-8 w-full rounded-button border border-line bg-page px-2 text-[13px] text-primary"
          >
            <option value="none">{t('task.review.none')}</option>
            <option value="persona">{t('task.review.persona')}</option>
            <option value="human">{t('task.review.human')}</option>
          </Select>
        </label>

        {reviewMode === 'persona' ? (
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-tertiary">{t('task.fieldReviewer')}</span>
            <Select
              value={reviewerId}
              onChange={(e) => setReviewerId(e.target.value)}
              disabled={busy}
              className="h-8 w-full rounded-button border border-line bg-page px-2 text-[13px] text-primary"
            >
              <option value="">{t('task.reviewerPlaceholder')}</option>
              {reviewerOptions.map((persona) => (
                <option key={persona.id} value={persona.id}>
                  {persona.name}
                </option>
              ))}
            </Select>
          </label>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" disabled={busy || suggesting} onClick={() => void requestSuggestion()}>
            {suggesting ? t('task.suggesting') : t('task.suggest')}
          </Button>
          {suggestion ? (
            <span className="text-[12px] text-secondary">{suggestion.suggestion}</span>
          ) : null}
        </div>
        {suggestion && !suggestion.suggestedPersonaId ? (
          <p className="text-[12px] text-tertiary">{t('task.suggestionNoMatch')}</p>
        ) : null}
        {suggestError ? <p className="text-[13px] text-danger">{t(suggestError)}</p> : null}
        {errorKey ? <p className="text-[13px] text-danger">{t(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}
