import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Flower2 } from 'lucide-react'
import { api } from '../lib/api.js'
import { cn } from './ui.js'
import { PersonaTags } from './PersonaTags.js'

/**
 * 分身名片信号区：跨房间花/茄累计 + Top5 风格标签（标签部分见 PersonaTags）。
 */
export function PersonaSignals({
  personaId,
  compact = false,
  liveTotals,
  canVote = true,
}: {
  personaId: string
  compact?: boolean
  /** 房间 snapshot/事件给出的实时累计，优先于查询值 */
  liveTotals?: { flowers: number; tomatoes: number }
  canVote?: boolean
}) {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: ['persona-signals', personaId],
    queryFn: () => api.getPersonaSignals(personaId),
  })

  const data = query.data
  return (
    <div className={cn('flex flex-col gap-1.5', compact ? 'text-[11px]' : 'text-xs')}>
      <div className="flex items-center gap-3 text-tertiary">
        <span
          className="inline-flex items-center gap-1 text-success"
          title={t('signals.flowersHint')}
        >
          <Flower2 size={compact ? 12 : 13} strokeWidth={1.6} />
          {liveTotals?.flowers ?? data?.flowers ?? 0}
        </span>
        <span className="inline-flex items-center gap-1 text-danger" title={t('signals.tomatoesHint')}>
          {/* 番茄无对应 lucide 图标，用产品化 emoji 形象（tokens 约定的例外） */}
          <span aria-hidden>🍅</span>
          {liveTotals?.tomatoes ?? data?.tomatoes ?? 0}
        </span>
      </div>

      <PersonaTags personaId={personaId} canVote={canVote} />
    </div>
  )
}
