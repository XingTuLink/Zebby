import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Flower2, X } from 'lucide-react'
import { api, ApiError } from '../lib/api.js'
import { cn } from './ui.js'

/**
 * 分身名片信号区：跨房间花/茄累计 + Top5 风格标签。
 * 点标签 = 投/撤一票；标签旁 x = 房主撤下（v0.1 单机即房主）。
 */
export function PersonaSignals({
  personaId,
  compact = false,
  liveTotals,
}: {
  personaId: string
  compact?: boolean
  /** 房间 snapshot/事件给出的实时累计，优先于查询值 */
  liveTotals?: { flowers: number; tomatoes: number }
}) {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['persona-signals', personaId],
    queryFn: () => api.getPersonaSignals(personaId),
  })
  const [draft, setDraft] = useState('')
  const [errorKey, setErrorKey] = useState<string | null>(null)

  const key = ['persona-signals', personaId] as const
  const applyResult = (data: Awaited<ReturnType<typeof api.putPersonaTag>>) => {
    queryClient.setQueryData(key, data)
  }

  const addTag = useMutation({
    mutationFn: (text: string) => api.putPersonaTag(personaId, text),
    onSuccess: (data) => {
      applyResult(data)
      setDraft('')
      setErrorKey(null)
    },
    onError: (e) => setErrorKey(e instanceof ApiError ? e.messageKey : 'error.generic'),
  })
  const withdrawVote = useMutation({
    mutationFn: (tagId: string) => api.deletePersonaTagVote(personaId, tagId),
    onSuccess: applyResult,
  })
  const revoke = useMutation({
    mutationFn: (tagId: string) => api.revokePersonaTag(personaId, tagId),
    onSuccess: applyResult,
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

      <div className="flex flex-wrap gap-1">
        {data?.tags.map((tag) => (
          <span
            key={tag.id}
            className={cn(
              'group/tag inline-flex items-center gap-0.5 rounded-tag border px-1.5 py-0.5',
              tag.mine
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-line bg-surface text-secondary',
            )}
          >
            <button
              type="button"
              disabled={withdrawVote.isPending}
              onClick={() => void withdrawVote.mutateAsync(tag.id)}
              title={tag.mine ? t('signals.withdrawVote') : t('signals.vote')}
              className="cursor-pointer"
            >
              {tag.text}（{tag.votes}）
            </button>
            <button
              type="button"
              onClick={() => void revoke.mutateAsync(tag.id)}
              title={t('signals.revokeTag')}
              aria-label={t('signals.revokeTag')}
              className="text-tertiary opacity-0 transition-opacity hover:text-danger group-hover/tag:opacity-100 focus-visible:opacity-100"
            >
              <X size={10} strokeWidth={2} />
            </button>
          </span>
        ))}
      </div>

      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault()
          const text = draft.trim()
          if (!text) return
          void addTag.mutateAsync(text)
        }}
      >
        <input
          value={draft}
          maxLength={20}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t('signals.tagPlaceholder')}
          aria-label={t('signals.tagPlaceholder')}
          className="min-w-0 flex-1 rounded-tag border border-line bg-surface px-1.5 py-0.5 text-[11px] text-content outline-none placeholder:text-tertiary focus:border-accent"
        />
        <button
          type="submit"
          disabled={addTag.isPending || draft.trim().length === 0}
          className="shrink-0 rounded-tag border border-line px-1.5 py-0.5 text-[11px] text-secondary transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
        >
          {t('signals.addTag')}
        </button>
      </form>
      {errorKey ? <span className="text-[11px] text-danger">{tt(errorKey)}</span> : null}
    </div>
  )
}
