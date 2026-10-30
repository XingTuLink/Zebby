import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, CalendarClock, ChevronDown, FileText, Loader2 } from 'lucide-react'
import type { TaskRunPayload, TaskRunStatus } from '@zebby/shared'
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

/** 摘要折叠阈值：超过这个长度才给展开按钮，短摘要直接完整显示 */
const SUMMARY_COLLAPSE_LIMIT = 180

/** 时间线任务卡：只放状态、摘要与审阅意见，完整报告点开弹窗阅读 */
export function TaskRunCard({
  roomId,
  payload,
  onOpenTask,
}: {
  roomId: string
  payload: TaskRunPayload
  /** 打开任务面板查看配置与历史；无权限时缺省 */
  onOpenTask?: () => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportText, setReportText] = useState<string | null>(null)
  const [reportBusy, setReportBusy] = useState(false)
  const [reportError, setReportError] = useState(false)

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
