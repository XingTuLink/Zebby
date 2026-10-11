import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { api, ApiError } from '../lib/api.js'
import { cn } from './ui.js'

/**
 * 分身性格标签区：Top5 标签 + 投票/新增标签。
 * 分身配置页（只读）、席位面板、对话头像资料窗共用，
 * 同 react-query key 缓存实时同步。
 *
 * @param canVote       房间关闭/只读档案：只能看
 * @param allowRevoke   资料窗内禁止删标签：不渲染房主撤下 x
 * @param allowWithdraw 资料窗内禁止删除：我投过的 chip 也不可点灰撤票
 */
export function PersonaTags({
  personaId,
  canVote = true,
  allowRevoke = true,
  allowWithdraw = true,
}: {
  personaId: string
  canVote?: boolean
  allowRevoke?: boolean
  allowWithdraw?: boolean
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
  const voteTag = useMutation({
    mutationFn: (text: string) => api.putPersonaTag(personaId, text),
    onSuccess: applyResult,
  })
  const withdrawVote = useMutation({
    mutationFn: (tagId: string) => api.deletePersonaTagVote(personaId, tagId),
    onSuccess: applyResult,
  })
  const revoke = useMutation({
    mutationFn: (tagId: string) => api.revokePersonaTag(personaId, tagId),
    onSuccess: applyResult,
  })

  const tags = query.data?.tags ?? []
  const tagCount = tags.length
  const busy = withdrawVote.isPending || voteTag.isPending

  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <div className="flex flex-wrap gap-1">
        {tags.map((tag) => {
          const clickable =
            canVote && (!tag.mine || allowWithdraw) && !busy
          const chipNode = (
            <>
              {tag.text}（{tag.votes}）
            </>
          )
          return (
            <span
              key={tag.id}
              className={cn(
                'group/tag inline-flex items-center gap-0.5 rounded-tag border px-1.5 py-0.5',
                tag.mine
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-line bg-surface text-secondary',
              )}
            >
              {clickable ? (
                <button
                  type="button"
                  onClick={() =>
                    tag.mine
                      ? void withdrawVote.mutateAsync(tag.id)
                      : void voteTag.mutateAsync(tag.text)
                  }
                  title={tag.mine ? t('signals.withdrawVote') : t('signals.vote')}
                  className="cursor-pointer"
                >
                  {chipNode}
                </button>
              ) : (
                <span aria-label={tag.mine ? t('signals.withdrawVote') : t('signals.vote')}>
                  {chipNode}
                </span>
              )}
              {canVote && allowRevoke ? (
                <button
                  type="button"
                  onClick={() => void revoke.mutateAsync(tag.id)}
                  title={t('signals.revokeTag')}
                  aria-label={t('signals.revokeTag')}
                  className="text-tertiary opacity-0 transition-opacity hover:text-danger group-hover/tag:opacity-100 focus-visible:opacity-100"
                >
                  <X size={10} strokeWidth={2} />
                </button>
              ) : null}
            </span>
          )
        })}
        {tagCount === 0 ? (
          <span className="rounded-tag border border-dashed border-line px-2 py-0.5 text-tertiary">
            {t('signals.tagsEmpty')}
          </span>
        ) : null}
      </div>

      {canVote ? (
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
            className="min-w-0 flex-1 rounded-tag border border-line bg-surface px-2 py-1 text-xs text-content outline-none placeholder:text-tertiary focus:border-accent"
          />
          <button
            type="submit"
            disabled={addTag.isPending || draft.trim().length === 0}
            className="shrink-0 rounded-tag border border-line px-2 py-1 text-xs text-secondary transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
          >
            {t('signals.addTag')}
          </button>
        </form>
      ) : null}
      {errorKey ? <span className="text-[11px] text-danger">{tt(errorKey)}</span> : null}
    </div>
  )
}
