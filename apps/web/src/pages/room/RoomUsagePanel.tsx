import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChartNoAxesColumn } from 'lucide-react'
import { ROOM_USAGE_WINDOW_DEFAULT, type RoomUsageGroup } from '@zebby/shared'
import { cn, EmptyState, Spinner } from '../../components/ui.js'
import { api } from '../../lib/api.js'

/** 时间窗可选档位（天） */
const WINDOW_OPTIONS = [7, 30, 90] as const

export interface RoomUsagePanelProps {
  roomId: string
  open: boolean
}

/** 房间成本看板：全房累计、预算余量、按分身/模型/天聚合 */
export function RoomUsagePanel({ roomId, open }: RoomUsagePanelProps) {
  const { t, i18n } = useTranslation()
  const [days, setDays] = useState<number>(ROOM_USAGE_WINDOW_DEFAULT)

  const usageQuery = useQuery({
    queryKey: ['room-usage', roomId, days],
    queryFn: () => api.getRoomUsage(roomId, days),
    enabled: open,
    refetchInterval: 30_000,
  })

  const tokenFmt = useMemo(
    () => new Intl.NumberFormat(i18n.language),
    [i18n.language],
  )
  const costFmt = useMemo(
    () => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 4 }),
    [i18n.language],
  )

  /** 进度条宽度：未设上限或上限非正时返回 0 */
  const ratio = (used: number, limit: number | null): number =>
    limit !== null && limit > 0 ? Math.min(100, (used / limit) * 100) : 0

  if (!usageQuery.data) {
    if (usageQuery.isError) {
      return <p className="py-6 text-center text-[13px] text-danger">{t('rooms.usageLoadFailed')}</p>
    }
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    )
  }

  const usage = usageQuery.data
  const usedTokens = usage.overall.tokensIn + usage.overall.tokensOut
  const windowTokens = usage.window.tokensIn + usage.window.tokensOut

  /** 分组条宽：优先按费用，费用全为 0 时按 token 数 */
  const groupWidthOf = (rows: RoomUsageGroup[]) => {
    const maxCost = Math.max(0, ...rows.map((row) => row.cost))
    const maxTokens = Math.max(0, ...rows.map((row) => row.tokensIn + row.tokensOut))
    return (row: RoomUsageGroup): number => {
      if (maxCost > 0) return (row.cost / maxCost) * 100
      if (maxTokens > 0) return ((row.tokensIn + row.tokensOut) / maxTokens) * 100
      return 0
    }
  }

  const maxDayTokens = Math.max(
    0,
    ...usage.byDay.map((day) => day.tokensIn + day.tokensOut),
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-1">
        {WINDOW_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setDays(option)}
            aria-pressed={days === option}
            className={cn(
              'flex-1 rounded-button px-2 py-1 text-[11px] transition-colors duration-[180ms]',
              days === option
                ? 'bg-accent-soft text-accent'
                : 'text-tertiary hover:bg-muted hover:text-content',
            )}
          >
            {t('rooms.usageWindow', { count: option })}
          </button>
        ))}
      </div>

      {usage.window.messages === 0 ? (
        <EmptyState
          icon={<ChartNoAxesColumn size={26} strokeWidth={1.25} />}
          text={t('rooms.usageEmpty', { count: usage.windowDays })}
        />
      ) : (
        <>
          <div className="rounded-card border border-line p-3">
            <div className="flex items-baseline justify-between">
              <span className="text-[11px] text-tertiary">{t('rooms.usageTotalTokens')}</span>
              <span className="text-[15px] font-medium tabular-nums text-content">
                {tokenFmt.format(usedTokens)}
              </span>
            </div>
            <div className="mt-1 flex items-baseline justify-between">
              <span className="text-[11px] text-tertiary">{t('rooms.usageTotalCost')}</span>
              <span className="text-[13px] tabular-nums text-secondary">
                {costFmt.format(usage.overall.cost)}
              </span>
            </div>
            <div className="mt-1 flex items-baseline justify-between">
              <span className="text-[11px] text-tertiary">
                {t('rooms.usageWindow', { count: usage.windowDays })}
              </span>
              <span className="text-[11px] tabular-nums text-secondary">
                {tokenFmt.format(windowTokens)} · {costFmt.format(usage.window.cost)}
              </span>
            </div>
            {usage.overall.estimatedMessages > 0 ? (
              <p className="mt-2 text-[11px] text-tertiary">
                {t('rooms.usageEstimated', { count: usage.overall.estimatedMessages })}
              </p>
            ) : null}
          </div>

          <section className="flex flex-col gap-2">
            <BudgetRow
              label={t('rooms.usageBudgetTokens')}
              used={usedTokens}
              limit={usage.budget.budgetTokens}
              remaining={usage.budget.tokensRemaining}
              percent={ratio(usedTokens, usage.budget.budgetTokens)}
              format={(value) => tokenFmt.format(value)}
              unlimitedLabel={t('rooms.usageUnlimited')}
              remainingLabel={(value) => t('rooms.usageRemaining', { value })}
            />
            <BudgetRow
              label={t('rooms.usageBudgetCost')}
              used={usage.overall.cost}
              limit={usage.budget.budgetCost}
              remaining={usage.budget.costRemaining}
              percent={ratio(usage.overall.cost, usage.budget.budgetCost)}
              format={(value) => costFmt.format(value)}
              unlimitedLabel={t('rooms.usageUnlimited')}
              remainingLabel={(value) => t('rooms.usageRemaining', { value })}
            />
          </section>

          {usage.byPersona.length > 0 ? (
            <GroupSection
              title={t('rooms.usageByPersona')}
              rows={usage.byPersona}
              widthOf={groupWidthOf(usage.byPersona)}
              unknownLabel={t('rooms.usageUnknown')}
              formatTokens={(row) => tokenFmt.format(row.tokensIn + row.tokensOut)}
              formatCost={(row) => costFmt.format(row.cost)}
            />
          ) : null}

          {usage.byModel.length > 0 ? (
            <GroupSection
              title={t('rooms.usageByModel')}
              rows={usage.byModel}
              widthOf={groupWidthOf(usage.byModel)}
              unknownLabel={t('rooms.usageUnknown')}
              formatTokens={(row) => tokenFmt.format(row.tokensIn + row.tokensOut)}
              formatCost={(row) => costFmt.format(row.cost)}
            />
          ) : null}

          {usage.byDay.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h3 className="text-[11px] font-medium text-tertiary">{t('rooms.usageByDay')}</h3>
              <ul className="flex flex-col gap-1">
                {usage.byDay.map((day) => {
                  const tokens = day.tokensIn + day.tokensOut
                  const percent = maxDayTokens > 0 ? (tokens / maxDayTokens) * 100 : 0
                  return (
                    <li key={day.date} className="flex items-center gap-2">
                      <span className="w-10 shrink-0 text-[11px] tabular-nums text-tertiary">
                        {day.date.slice(5)}
                      </span>
                      <div className="h-1.5 min-w-0 flex-1 rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                      <span className="shrink-0 text-[11px] tabular-nums text-secondary">
                        {costFmt.format(day.cost)}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}

interface BudgetRowProps {
  label: string
  used: number
  limit: number | null
  remaining: number | null
  percent: number
  format: (value: number) => string
  unlimitedLabel: string
  remainingLabel: (value: string) => string
}

/** 预算行：标签 + 已用/上限 + 进度条 + 余量 */
function BudgetRow({
  label,
  used,
  limit,
  remaining,
  percent,
  format,
  unlimitedLabel,
  remainingLabel,
}: BudgetRowProps) {
  return (
    <div className="rounded-card border border-line px-3 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] text-tertiary">{label}</span>
        <span className="text-[11px] tabular-nums text-secondary">
          {limit === null ? unlimitedLabel : `${format(used)} / ${format(limit)}`}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-muted">
        <div
          className={cn('h-full rounded-full', percent >= 100 ? 'bg-danger' : 'bg-accent')}
          style={{ width: `${percent}%` }}
        />
      </div>
      {remaining !== null ? (
        <p className="mt-1 text-[11px] tabular-nums text-tertiary">
          {remainingLabel(format(remaining))}
        </p>
      ) : null}
    </div>
  )
}

interface GroupSectionProps {
  title: string
  rows: RoomUsageGroup[]
  widthOf: (row: RoomUsageGroup) => number
  unknownLabel: string
  formatTokens: (row: RoomUsageGroup) => string
  formatCost: (row: RoomUsageGroup) => string
}

/** 分组列表：名称 + 条宽 + token/费用 */
function GroupSection({
  title,
  rows,
  widthOf,
  unknownLabel,
  formatTokens,
  formatCost,
}: GroupSectionProps) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[11px] font-medium text-tertiary">{title}</h3>
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.key ?? 'unknown'} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] text-content">
                {row.name ?? unknownLabel}
              </span>
              <span className="shrink-0 text-[11px] tabular-nums text-secondary">
                {formatTokens(row)} · {formatCost(row)}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-accent"
                style={{ width: `${widthOf(row)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
