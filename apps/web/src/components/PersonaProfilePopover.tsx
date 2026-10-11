import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Flower2 } from 'lucide-react'
import type { Persona } from '@zebby/shared'
import { api } from '../lib/api.js'
import { Avatar } from './Avatar.js'
import { PersonaTags } from './PersonaTags.js'

const CARD_WIDTH = 288
const GAP = 8

/**
 * 头像资料小窗（仿微信联系人卡片）：头像/名字/性格设定/花茄累计 +
 * 标签查看与贴标。此窗内只能看标签、加标签、给标签投票，不能删除标签。
 * 固定定位 + portal，贴在被点头像旁；点外部/Esc 关闭。
 */
export function PersonaProfilePopover({
  persona,
  personaLabel,
  canVote,
  anchor,
  onClose,
}: {
  persona: Persona
  personaLabel: string
  canVote: boolean
  anchor: HTMLElement
  onClose: () => void
}) {
  const { t } = useTranslation()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const signals = useQuery({
    queryKey: ['persona-signals', persona.id],
    queryFn: () => api.getPersonaSignals(persona.id),
  })

  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const card = cardRef.current
      const vw = window.innerWidth
      const vh = window.innerHeight
      const height = card?.offsetHeight ?? 320
      let left = rect.left
      left = Math.max(GAP, Math.min(left, vw - CARD_WIDTH - GAP))
      let top = rect.bottom + GAP
      if (top + height > vh - GAP) {
        const above = rect.top - height - GAP
        top = above >= GAP ? above : Math.max(GAP, vh - height - GAP)
      }
      setPos({ left, top })
    }
    place()
    // 页面滚动时跟随头像重新定位（捕获阶段才能收到容器滚动）
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <>
      <button
        type="button"
        aria-label={t('signals.viewProfile')}
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 z-40 cursor-default bg-transparent"
      />
      <div
        ref={cardRef}
        role="dialog"
        aria-label={persona.name}
        style={{ left: pos.left, top: pos.top, width: CARD_WIDTH }}
        className="fixed z-50 max-h-[72vh] overflow-y-auto rounded-card border border-line bg-surface shadow-card"
      >
        <div className="flex flex-col items-center gap-1.5 px-4 pb-3 pt-4 text-center">
          <Avatar avatarRef={persona.avatarRef} size={56} />
          <div className="mt-1 flex items-center gap-1.5">
            <span className="text-[15px] font-semibold text-content">{persona.name}</span>
            <span className="rounded-tag bg-accent-soft px-1.5 py-px text-[10px] text-accent">
              {personaLabel}
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-tertiary">
            <span className="inline-flex items-center gap-1 text-success" title={t('signals.flowersHint')}>
              <Flower2 size={12} strokeWidth={1.6} />
              {signals.data?.flowers ?? 0}
            </span>
            <span className="inline-flex items-center gap-1 text-danger" title={t('signals.tomatoesHint')}>
              <span aria-hidden>🍅</span>
              {signals.data?.tomatoes ?? 0}
            </span>
          </div>
        </div>

        {persona.personality ? (
          <div className="border-t border-line px-4 py-3">
            <p className="mb-1 text-[10px] uppercase tracking-wide text-tertiary">
              {t('signals.profilePersonality')}
            </p>
            <p className="line-clamp-4 whitespace-pre-line text-[12px] leading-relaxed text-secondary">
              {persona.personality}
            </p>
          </div>
        ) : null}

        <div className="border-t border-line px-4 py-3">
          <p className="mb-1.5 text-[10px] uppercase tracking-wide text-tertiary">
            {t('signals.profileTags')}
          </p>
          <PersonaTags personaId={persona.id} canVote={canVote} allowRevoke={false} allowWithdraw={false} />
        </div>
      </div>
    </>,
    document.body,
  )
}
