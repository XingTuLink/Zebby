import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { cn } from '../../components/ui.js'
import type { RailTab, RightTab } from './types.js'

export interface RightRailProps {
  tabs: RailTab[]
  active: RightTab | null
  onSelect: (tab: RightTab) => void
  onClose: () => void
  panels: Record<RightTab, ReactNode>
}

/** 右栏功能区：收起时只剩窄条图标，展开时显示单个面板并可在页签间切换 */
export function RightRail({ tabs, active, onSelect, onClose, panels }: RightRailProps) {
  const { t } = useTranslation()
  const activeTab = tabs.find((tab) => tab.key === active)

  return (
    <aside
      className={cn(
        'flex h-screen shrink-0 flex-col border-l border-line bg-panel transition-[width] duration-200 ease-[var(--ease)]',
        active ? 'w-80' : 'w-14',
      )}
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
                <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-medium leading-none text-white">
                  {badge}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
      ) : (
        <>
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
              <X size={15} strokeWidth={1.5} />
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
                  <span className="absolute right-1 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-medium leading-none text-white">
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
