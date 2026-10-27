import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '../../components/ui.js'
import type { RailTab, RightTab } from './types.js'

export interface RightRailProps {
  tabs: RailTab[]
  active: RightTab | null
  onSelect: (tab: RightTab) => void
  onClose: () => void
  panels: Record<RightTab, ReactNode>
}

/** 宽度常量：最小 320px（w-80 是默认展开宽度），最大 640px */
const MIN_WIDTH = 320
const MAX_WIDTH = 640
const DEFAULT_WIDTH = 320
const STORAGE_KEY = 'zebby.rightRail.width'

/** 右栏功能区：收起时只剩窄条图标，展开时显示单个面板并可在页签间切换；
 *  展开时左边缘有拖拽 handle，可手动调宽（持久化到 localStorage） */
export function RightRail({ tabs, active, onSelect, onClose, panels }: RightRailProps) {
  const { t } = useTranslation()
  const activeTab = tabs.find((tab) => tab.key === active)

  // 展开状态下的面板宽度；未展开时不生效
  const [width, setWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return DEFAULT_WIDTH
    const saved = parseInt(localStorage.getItem(STORAGE_KEY) ?? '', 10)
    return saved >= MIN_WIDTH && saved <= MAX_WIDTH ? saved : DEFAULT_WIDTH
  })

  // 拖拽态
  const draggingRef = useRef(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(DEFAULT_WIDTH)

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    draggingRef.current = true
    startXRef.current = e.clientX
    startWidthRef.current = width
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  const onMouseMove = useCallback((e: MouseEvent) => {
    if (!draggingRef.current) return
    // 右栏在屏幕最右侧，向左拖增大宽度（delta 为负，width - delta）
    const delta = e.clientX - startXRef.current
    const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidthRef.current - delta))
    setWidth(next)
  }, [])

  const onMouseUp = useCallback(() => {
    if (!draggingRef.current) return
    draggingRef.current = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    try {
      localStorage.setItem(STORAGE_KEY, String(width))
    } catch {
      /* ignore */
    }
  }, [width])

  useEffect(() => {
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [onMouseMove, onMouseUp])

  return (
    <aside
      className={cn(
        'flex h-dvh shrink-0 flex-col border-line bg-panel transition-[transform] duration-200 ease-[var(--ease)]',
        // lg 及以上：内联栏，收起为窄图标条；展开为可调宽度
        'lg:border-l',
        active ? 'lg:relative' : 'lg:w-14',
        active ? undefined : 'lg:sticky lg:top-0',
        active ? undefined : 'lg:self-start',
        // 用内联 style 设展开时的宽度，className 里固定宽度让位
        // lg 以下：右侧抽屉
        'max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[86vw] max-lg:max-w-80 max-lg:border-l max-lg:shadow-card',
        active
          ? 'max-lg:translate-x-0'
          : 'max-lg:pointer-events-none max-lg:translate-x-full',
      )}
      // 内联 style 给展开态设宽度；未展开时 width 不生效（lg:w-14 覆盖）
      style={
        active
          ? { width: width, minWidth: MIN_WIDTH, maxWidth: MAX_WIDTH }
          : undefined
      }
    >
      {active === null ? (
        <nav className="flex flex-col items-center gap-1 py-3">
          {tabs.map(({ key, icon: Icon, label, badge }) => (
            <button
              key={key}
              type="button"
              onClick={() => onSelect(key)}
              title={label}
              aria-label={label}
              className="relative rounded-button p-2.5 text-secondary transition-colors duration-[180ms] hover:bg-muted hover:text-accent"
            >
              <Icon size={17} strokeWidth={1.5} />
              {badge && badge > 0 ? (
                <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-medium leading-none text-on-accent">
                  {badge}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
      ) : (
        <>
          {/* 拖拽 handle：贴面板左边缘 4px 宽 */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('common.resizePanel')}
            aria-valuenow={width}
            aria-valuemin={MIN_WIDTH}
            aria-valuemax={MAX_WIDTH}
            onMouseDown={onMouseDown}
            className="absolute -left-1 top-0 z-10 h-full w-2 cursor-col-resize bg-transparent hover:bg-accent/30 active:bg-accent/50 lg:block max-lg:hidden"
          />
          <div className="flex items-center gap-1 border-b border-line px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
              {activeTab?.label}
            </span>
            <button
              type="button"
              onClick={onClose}
              title={t('common.collapsePanel')}
              aria-label={t('common.collapsePanel')}
              className="rounded-button p-1.5 text-tertiary transition-colors hover:bg-muted hover:text-content"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M13 17l-5-5 5-5" />
              </svg>
            </button>
          </div>

          {/* 右栏内页签：同层级快速切换 */}
          <div className="flex shrink-0 gap-0.5 border-b border-line px-2 py-1.5">
            {tabs.map(({ key, icon: Icon, label, badge }) => (
              <button
                key={key}
                type="button"
                onClick={() => onSelect(key)}
                title={label}
                aria-pressed={active === key}
                className={cn(
                  'relative flex flex-1 items-center justify-center rounded-button py-1.5 transition-colors duration-[180ms]',
                  active === key
                    ? 'bg-accent-soft text-accent'
                    : 'text-tertiary hover:bg-muted hover:text-content',
                )}
              >
                <Icon size={15} strokeWidth={1.5} />
                {badge && badge > 0 ? (
                  <span className="absolute right-1 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-medium leading-none text-on-accent">
                    {badge}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">{panels[active]}</div>
        </>
      )}
    </aside>
  )
}
