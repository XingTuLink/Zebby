import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Circle, ListChecks, Loader2, OctagonX, Square, X } from 'lucide-react'
import type { MessagePayload, PlanStepStatus } from '@zebby/shared'
import { cn } from '../../components/ui.js'

type PlanPayload = Extract<MessagePayload, { type: 'plan' }>

/** 计划状态配色：沿用任务卡的同一套语义色 */
const PLAN_STATUS_TONE: Record<PlanPayload['status'], string> = {
  running: 'bg-accent-soft text-accent',
  succeeded: 'bg-success-soft text-success',
  failed: 'bg-danger-soft text-danger',
  exhausted: 'bg-warning-soft text-warning',
  abandoned: 'bg-muted text-tertiary',
}

/** 步骤状态配色 */
const PLAN_STEP_TONE: Record<PlanStepStatus, string> = {
  pending: 'text-tertiary',
  running: 'text-accent',
  succeeded: 'text-success',
  failed: 'text-danger',
  skipped: 'text-tertiary',
}

function StepIcon({ status }: { status: PlanStepStatus }) {
  if (status === 'running') return <Loader2 size={13} className="animate-spin" strokeWidth={1.8} />
  if (status === 'succeeded') return <Check size={13} strokeWidth={2.2} />
  if (status === 'failed') return <X size={13} strokeWidth={2.2} />
  if (status === 'skipped') return <OctagonX size={13} strokeWidth={1.8} />
  return <Circle size={9} strokeWidth={1.8} />
}

/**
 * 时间线计划卡：整份计划挂一条消息，执行中随步骤状态刷新。
 * 结束后保留在时间线里可回看；运行中房内成员可中止。
 */
export function PlanCard({
  payload,
  canStop = false,
  onStop,
}: {
  payload: PlanPayload
  /** 运行中且未关桌时显示停止按钮 */
  canStop?: boolean
  onStop?: (invokeId: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  // 停止请求在途：禁用按钮，等 message.updated 回来改变状态
  const [stopping, setStopping] = useState(false)

  const running = payload.status === 'running'
  const doneCount = payload.steps.filter(
    (step) => step.status === 'succeeded' || step.status === 'skipped',
  ).length

  async function stop() {
    if (!onStop || stopping) return
    setStopping(true)
    try {
      onStop(payload.invokeId)
    } finally {
      setStopping(false)
    }
  }

  return (
    <div className="rounded-card border border-line bg-surface px-3.5 py-2.5 shadow-card">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <ListChecks size={13} strokeWidth={1.7} className="text-accent" />
        <span className="font-medium text-content">{t('plan.title')}</span>
        <span className={cn('rounded-tag px-1.5 text-[10px]', PLAN_STATUS_TONE[payload.status])}>
          {t(`plan.status.${payload.status}`)}
        </span>
        {payload.revision > 0 ? (
          <span className="rounded-tag bg-muted px-1.5 text-[10px] text-tertiary">
            {t('plan.revision', { n: payload.revision })}
          </span>
        ) : null}
        <span className="text-[10px] text-tertiary">
          {t('plan.progress', { done: doneCount, total: payload.steps.length })}
        </span>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="ml-auto flex items-center gap-0.5 rounded-tag px-1 text-[11px] text-tertiary transition-colors hover:text-secondary"
        >
          {open ? t('common.collapse') : t('common.expand')}
          <ChevronDown
            size={12}
            strokeWidth={1.8}
            className={cn('transition-transform', open && 'rotate-180')}
          />
        </button>
      </div>

      {open ? (
        <>
          {payload.goal.trim() ? (
            <div className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-[12px] leading-relaxed text-tertiary">
              {payload.goal}
            </div>
          ) : null}
          <ol className="mt-2 flex flex-col gap-1">
            {payload.steps.map((step) => (
              <li key={step.ordinal} className="flex gap-2 text-[12.5px] leading-relaxed">
                <span
                  className={cn(
                    'mt-[3px] flex w-3.5 shrink-0 justify-center',
                    PLAN_STEP_TONE[step.status],
                  )}
                >
                  <StepIcon status={step.status} />
                </span>
                <div className="min-w-0 flex-1">
                  <div
                    className={cn(
                      'flex flex-wrap items-baseline gap-1.5',
                      step.status === 'pending' ? 'text-tertiary' : 'text-secondary',
                    )}
                  >
                    <span className="font-medium text-content">
                      {step.ordinal}. {step.title}
                    </span>
                    <span className={cn('text-[10px]', PLAN_STEP_TONE[step.status])}>
                      {t(`plan.stepStatus.${step.status}`)}
                    </span>
                    {step.assignee ? (
                      <span
                        className={cn(
                          'rounded-tag px-1 text-[10px]',
                          step.assigneeFallback
                            ? 'bg-warning-soft text-warning'
                            : 'bg-muted text-tertiary',
                        )}
                      >
                        {step.assigneeFallback
                          ? t('plan.assigneeFallback', { name: step.assignee })
                          : t('plan.assignee', { name: step.assignee })}
                      </span>
                    ) : null}
                  </div>
                  {step.outputSummary ? (
                    <div className="mt-0.5 line-clamp-2 text-[11.5px] text-tertiary">
                      {step.outputSummary}
                    </div>
                  ) : null}
                  {step.error ? (
                    <div className="mt-0.5 text-[11px] text-danger">
                      {t('plan.failedReason', { reason: step.error })}
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        </>
      ) : null}

      {running && canStop && onStop ? (
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            disabled={stopping}
            onClick={() => void stop()}
            className="flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-tertiary transition-colors hover:border-danger/40 hover:text-danger disabled:opacity-50"
          >
            <Square size={10} strokeWidth={2} />
            {stopping ? t('plan.stopping') : t('plan.stop')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
