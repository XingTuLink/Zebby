import { useTranslation } from 'react-i18next'
import { ChevronDown, FileText, Search } from 'lucide-react'
import type { EvidenceDto } from '@zebby/shared'
import { cn } from '../../components/ui.js'

export interface EvidenceCardProps {
  evidence: EvidenceDto
  /** 默认收起；点角标跳转时自动展开 */
  expanded: boolean
  /** 从消息 [n] 跳转高亮的片段编号（从 1 开始） */
  focusIndex: number | null
  onToggle: () => void
}

/**
 * 工作区证据卡：宿主本轮检索命中的片段，上墙但不进入消息历史。
 * 收起时只显示段数，展开后按 [n] 编号列出，供发言正文的角标回跳。
 */
export function EvidenceCard({ evidence, expanded, focusIndex, onToggle }: EvidenceCardProps) {
  const { t } = useTranslation()
  const chars = evidence.items.reduce((sum, item) => sum + item.content.length, 0)
  return (
    <div
      id={`evidence-${evidence.id}`}
      className="mx-auto w-full max-w-3xl rounded-card border border-line bg-surface px-3 py-2"
    >
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-1.5 text-left text-[12px] text-secondary transition-colors hover:text-content"
      >
        <Search size={12} strokeWidth={1.6} className="shrink-0 text-tertiary" />
        <span className="font-medium">{t('rooms.evidenceTitle')}</span>
        <span className="rounded-tag bg-muted px-1.5 text-[10px] text-tertiary">
          {t('rooms.evidenceCount', { count: evidence.items.length })}
        </span>
        <span className="text-[10px] text-tertiary">{t('rooms.evidenceChars', { count: chars })}</span>
        <ChevronDown
          size={13}
          strokeWidth={1.6}
          className={cn(
            'ml-auto shrink-0 text-tertiary transition-transform duration-[180ms]',
            expanded ? '' : '-rotate-90',
          )}
        />
      </button>

      {expanded ? (
        <div className="mt-2 flex flex-col gap-2">
          <p className="break-words text-[11px] leading-4 text-tertiary">
            {t('rooms.evidenceQuery')}：{evidence.query}
          </p>
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
            {evidence.items.map((item, index) => {
              const no = index + 1
              return (
                <div
                  key={`${item.docId}-${item.seq}-${no}`}
                  id={`evidence-${evidence.id}-item-${no}`}
                  className={cn(
                    'rounded-tag border border-line bg-muted/50 px-2.5 py-2',
                    focusIndex === no && 'border-accent/60 bg-accent-soft',
                  )}
                >
                  <div className="flex items-start gap-1.5 text-[11.5px] text-secondary">
                    <span className="shrink-0 rounded-tag bg-surface px-1 text-[10px] text-accent">
                      [{no}]
                    </span>
                    <FileText size={12} strokeWidth={1.5} className="mt-0.5 shrink-0 text-tertiary" />
                    <span className="min-w-0 break-words">
                      {item.docTitle}
                      {item.headingPath ? (
                        <span className="text-tertiary"> · {item.headingPath}</span>
                      ) : null}
                      {item.pageNo ? (
                        <span className="text-tertiary">
                          {' '}· {t('rooms.evidencePage', { page: item.pageNo })}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-tertiary">
                    {item.content}
                  </p>
                </div>
              )
            })}
          </div>
          <p className="text-[10.5px] leading-4 text-tertiary">{t('rooms.evidenceHint')}</p>
        </div>
      ) : null}
    </div>
  )
}
