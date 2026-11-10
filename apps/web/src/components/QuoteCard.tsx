import { FileText } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { MessageRef } from '@zebby/shared'
import { Avatar } from './Avatar.js'
import { Badge } from './ui.js'

/** 真人消息引用需要由调用方提供发言人信息（消息可能不在已加载窗口内） */
export interface HumanRefMeta {
  name: string
  avatarRef: string | null
}

/**
 * 引用卡片列表：人言（可点击跳回原消息）与资料（知识库锚点，v0.1 仅展示形态）双式。
 * 注意：业务字段不得命名 ref（React 保留属性，函数组件会被剥离）。
 */
export function QuoteCards({
  refs,
  omitted = 0,
  resolveHuman,
  onJump,
  highlightId,
}: {
  refs: MessageRef[]
  /** 服务端因引用上限未下发的条数 */
  omitted?: number
  resolveHuman: (messageId: string) => HumanRefMeta | undefined
  onJump: (messageId: string) => void
  highlightId?: string | null
}) {
  const { t } = useTranslation()
  if (refs.length === 0 && omitted <= 0) return null
  return (
    <div className="quote-card-list">
      {refs.map((item, i) =>
        item.kind === 'human' ? (
          <HumanQuoteCard
            key={`${item.messageId}-${i}`}
            data={item}
            meta={resolveHuman(item.messageId)}
            highlighted={highlightId === item.messageId}
            onJump={() => onJump(item.messageId)}
          />
        ) : (
          <KbQuoteCard key={`${item.fileId}-${i}`} data={item} />
        ),
      )}
      {omitted > 0 ? (
        <div className="px-1 text-xs text-tertiary">
          {t('rooms.refsOmitted', { count: omitted })}
        </div>
      ) : null}
    </div>
  )
}

function HumanQuoteCard({
  data,
  meta,
  highlighted,
  onJump,
}: {
  data: Extract<MessageRef, { kind: 'human' }>
  meta: HumanRefMeta | undefined
  highlighted: boolean
  onJump: () => void
}) {
  const { t } = useTranslation()
  const body = (
    <>
      <Avatar avatarRef={meta?.avatarRef ?? null} size={28} className="shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-xs font-medium text-secondary">
            {meta?.name ?? t('rooms.missingRef')}
          </span>
        </div>
        <p className="quote-excerpt mt-0.5 text-xs text-tertiary">{data.excerpt}</p>
      </div>
    </>
  )
  const className = highlighted ? 'quote-card quote-card--hl' : 'quote-card'
  if (meta) {
    return (
      <button type="button" className={className} onClick={onJump} title={t('rooms.jumpHint')}>
        {body}
      </button>
    )
  }
  return <div className={className}>{body}</div>
}

function KbQuoteCard({ data }: { data: Extract<MessageRef, { kind: 'kb' }> }) {
  const { t } = useTranslation()
  return (
    <div className="quote-card">
      <span className="quote-kb-icon text-accent">
        <FileText size={18} strokeWidth={1.6} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-xs font-medium text-secondary">{data.fileName}</span>
          <Badge tone="accent">{t('rooms.kbTag')}</Badge>
        </div>
        {data.section ? (
          <p className="quote-excerpt mt-0.5 text-xs text-tertiary">{data.section}</p>
        ) : null}
      </div>
    </div>
  )
}
