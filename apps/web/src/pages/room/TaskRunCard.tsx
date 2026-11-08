import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, CalendarClock, Check, ChevronDown, FileText, Loader2, X } from 'lucide-react'
import type { PlanStepStatus, TaskRunPayload, TaskRunStatus } from '@zebby/shared'
import { Markdown } from '../../components/Markdown.js'
import { cn, Modal } from '../../components/ui.js'
import { api } from '../../lib/api.js'

/** 运行状态配色：待审阅标黄，其余沿用中性/成功/失败语义色 */
export const TASK_STATUS_TONE: Record<TaskRunStatus, string> = {
  queued: 'bg-muted text-tertiary',
  running: 'bg-accent-soft text-accent',
  succeeded: 'bg-success-soft text-success',
  failed: 'bg-danger-soft text-danger',
  skipped: 'bg-muted text-tertiary',
  needs_review: 'bg-warning-soft text-warning',
}

/** 计划步骤状态配色：与任务状态同一套语义色 */
const PLAN_STEP_TONE: Record<PlanStepStatus, string> = {
  pending: 'text-tertiary',
  running: 'text-accent',
  succeeded: 'text-success',
  failed: 'text-danger',
  skipped: 'text-tertiary',
}

/** 摘要折叠阈值：超过这个长度才给展开按钮，短摘要直接完整显示 */
const SUMMARY_COLLAPSE_LIMIT = 180

/** 时间线任务卡：只放状态、摘要与审阅意见，完整报告点开弹窗阅读 */
export function TaskRunCard({
  roomId,
  payload,
  canReview = false,
  onOpenTask,
}: {
  roomId: string
  payload: TaskRunPayload
  /** 房主或持配置权限的账号可结算 needs_review 运行 */
  canReview?: boolean
  /** 打开任务面板查看配置与历史；无权限时缺省 */
  onOpenTask?: () => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportText, setReportText] = useState<string | null>(null)
  const [reportBusy, setReportBusy] = useState(false)
  const [reportError, setReportError] = useState(false)
  const [reviewBusy, setReviewBusy] = useState<'approve' | 'reject' | null>(null)
  const [reviewError, setReviewError] = useState(false)

  const summary = (payload.summaryText ?? '').trim()
  const collapsible = summary.length > SUMMARY_COLLAPSE_LIMIT

  async function openReport() {
    const path = payload.reportPath
    if (!path || reportBusy) return
    setReportBusy(true)
    setReportError(false)
    try {
      const result = await api.readRoomFileText(roomId, path)
      setReportText(result.text)
      setReportOpen(true)
    } catch {
      setReportError(true)
    } finally {
      setReportBusy(false)
    }
  }

  /** 结算待审运行；状态刷新由服务端广播回写卡片载荷 */
  async function submitReview(decision: 'approve' | 'reject') {
    if (!payload.runId || reviewBusy) return
    setReviewBusy(decision)
    setReviewError(false)
    try {
      await api.reviewRoomTaskRun(roomId, payload.runId, decision)
    } catch {
      setReviewError(true)
    } finally {
      setReviewBusy(null)
    }
  }

  return (
    <>
      <div className="rounded-card border border-line bg-surface px-3.5 py-2.5 shadow-card">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <CalendarClock size={13} strokeWidth={1.7} className="text-accent" />
          <span className="font-medium text-content">{payload.taskName}</span>
          <span className={cn('rounded-tag px-1.5 text-[10px]', TASK_STATUS_TONE[payload.status])}>
            {t(`task.status.${payload.status}`)}
          </span>
          <span className="rounded-tag bg-muted px-1.5 text-[10px] text-tertiary">
            {t(`task.trigger.${payload.trigger}`)}
          </span>
        </div>

        {summary ? (
          <div
            className={cn(
              'mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-secondary',
              collapsible && !expanded && 'line-clamp-3',
            )}
          >
            {summary}
          </div>
        ) : (
          <div className="mt-1.5 text-[12px] text-tertiary">{t('task.card.noSummary')}</div>
        )}

        {collapsible ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 flex items-center gap-0.5 text-[11px] text-accent transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <ChevronDown
              size={11}
              strokeWidth={1.8}
              className={cn('transition-transform', expanded && 'rotate-180')}
            />
            {expanded ? t('task.card.collapse') : t('task.card.expand')}
          </button>
        ) : null}

        {payload.plan && payload.plan.steps.length > 0 ? (
          <div className="mt-2 rounded-tag border border-line bg-muted/40">
            <button
              type="button"
              onClick={() => setPlanOpen((v) => !v)}
              className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-secondary transition-colors hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronDown
                size={11}
                strokeWidth={1.6}
                className={cn('transition-transform duration-[180ms]', planOpen ? '' : '-rotate-90')}
              />
              <span>{t('task.card.plan')}</span>
              <span className="text-tertiary">
                {t('task.card.planSteps', { total: payload.plan.steps.length })}
              </span>
              {payload.plan.revision > 0 ? (
                <span className="text-tertiary">
                  {t('task.card.planRevision', { revision: payload.plan.revision + 1 })}
                </span>
              ) : null}
            </button>
            {planOpen ? (
              <ol className="space-y-1 px-2.5 pb-2 text-[12px] leading-relaxed">
                {payload.plan.steps.map((step) => (
                  <li key={step.ordinal} className="flex items-start gap-1.5">
                    <span className="shrink-0 tabular-nums text-tertiary">{step.ordinal}.</span>
                    <span className="min-w-0 flex-1 text-secondary">
                      {step.title}
                      {step.outputSummary ? (
                        <span className="mt-0.5 block text-[11px] text-tertiary">
                          {step.outputSummary}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={cn('shrink-0 text-[10px]', PLAN_STEP_TONE[step.status])}
                    >
                      {t(`task.card.step.${step.status}`)}
                    </span>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        ) : null}

        {payload.reviewNote ? (
          <div className="mt-2 rounded-tag border border-line bg-muted/40">
            <button
              type="button"
              onClick={() => setReviewOpen((v) => !v)}
              className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-secondary transition-colors hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronDown
                size={11}
                strokeWidth={1.6}
                className={cn('transition-transform duration-[180ms]', reviewOpen ? '' : '-rotate-90')}
              />
              <span>
                {payload.reviewerName
                  ? t('task.card.reviewBy', { name: payload.reviewerName })
                  : t('task.card.review')}
              </span>
            </button>
            {reviewOpen ? (
              <div className="whitespace-pre-wrap px-2.5 pb-2 text-[12.5px] leading-relaxed text-secondary">
                {payload.reviewNote}
              </div>
            ) : null}
          </div>
        ) : null}

        {canReview && payload.status === 'needs_review' ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void submitReview('approve')}
              disabled={reviewBusy !== null}
              className="flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:border-success/50 hover:bg-success-soft hover:text-success disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {reviewBusy === 'approve' ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Check size={12} />
              )}
              {t('task.card.approve')}
            </button>
            <button
              type="button"
              onClick={() => void submitReview('reject')}
              disabled={reviewBusy !== null}
              className="flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:border-danger/50 hover:bg-danger-soft hover:text-danger disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {reviewBusy === 'reject' ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <X size={12} />
              )}
              {t('task.card.reject')}
            </button>
            {reviewError ? (
              <span className="text-[11px] text-danger">{t('task.card.reviewFailed')}</span>
            ) : null}
          </div>
        ) : null}

        {payload.reportPath || onOpenTask ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {payload.reportPath ? (
              <>
                <button
                  type="button"
                  onClick={() => void openReport()}
                  className="flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {reportBusy ? <Loader2 size={12} className="animate-spin" /> : <FileText size={12} />}
                  {t('task.card.report')}
                </button>
                {reportError ? (
                  <span className="text-[11px] text-danger">{t('task.card.reportUnavailable')}</span>
                ) : null}
              </>
            ) : null}
            {onOpenTask ? (
              <button
                type="button"
                onClick={onOpenTask}
                className="flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <ArrowUpRight size={12} />
                {t('task.card.openPanel')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <Modal
        open={reportOpen}
        title={payload.taskName}
        onClose={() => setReportOpen(false)}
        wide
      >
        <div className="max-h-[62vh] overflow-auto text-[13px] leading-relaxed">
          <Markdown text={reportText ?? ''} />
        </div>
      </Modal>
    </>
  )
}
