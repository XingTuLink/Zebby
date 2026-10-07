import { NavLink, Outlet } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Cpu, MessagesSquare, Monitor, Moon, Sun, UserRound, Users } from 'lucide-react'
import { LANGS, LANG_LABELS } from './i18n/index.js'
import { useThemeMode, type ThemeMode } from './lib/theme.js'
import { cn, Select } from './components/ui.js'

const NAV = [
  { to: '/', icon: MessagesSquare, key: 'nav.rooms' as const, end: true },
  { to: '/settings/profile', icon: UserRound, key: 'nav.profile' as const, end: false },
  { to: '/settings/models', icon: Cpu, key: 'nav.models' as const, end: false },
  { to: '/settings/personas', icon: Users, key: 'nav.personas' as const, end: false },
]

const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark']

export function App() {
  const { t, i18n } = useTranslation()
  const { mode, setMode } = useThemeMode()

  return (
    <div className="relative mx-auto flex h-screen w-full max-w-5xl">
      <aside className="flex h-screen w-52 shrink-0 flex-col gap-1 border-r border-line px-3 py-6">
        <div className="px-2 pb-5">
          <div className="text-lg font-semibold tracking-tight">
            {t('app.name')}
          </div>
          <div className="mt-0.5 text-xs text-tertiary">{t('app.tagline')}</div>
        </div>

        <nav className="flex flex-col gap-0.5">
          {NAV.map(({ to, icon: Icon, key, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2.5 rounded-button px-3 py-2 text-[13px] font-medium transition-colors duration-[180ms]',
                  isActive
                    ? 'bg-accent-soft text-accent'
                    : 'text-secondary hover:bg-muted hover:text-content',
                )
              }
            >
              <Icon size={17} strokeWidth={1.5} />
              {t(key)}
            </NavLink>
          ))}
        </nav>

        <div className="mt-auto flex flex-col gap-3 px-1 pt-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-tertiary">{t('prefs.language')}</span>
            <Select
              value={i18n.language}
              onChange={(e) => void i18n.changeLanguage(e.target.value)}
              className="py-1.5 text-[13px]"
            >
              {LANGS.map((l) => (
                <option key={l} value={l}>
                  {LANG_LABELS[l]}
                </option>
              ))}
            </Select>
          </label>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-tertiary">{t('prefs.theme')}</span>
            <div
              role="radiogroup"
              className="flex rounded-button bg-muted p-0.5"
            >
              {THEME_MODES.map((m) => {
                const Icon =
                  m === 'system' ? Monitor : m === 'light' ? Sun : Moon
                return (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={mode === m}
                    title={t(`prefs.theme${m === 'system' ? 'System' : m === 'light' ? 'Light' : 'Dark'}`)}
                    onClick={() => setMode(m)}
                    className={cn(
                      'flex flex-1 items-center justify-center rounded-[8px] py-1.5 transition-colors duration-[180ms]',
                      mode === m
                        ? 'bg-surface text-accent shadow-card'
                        : 'text-tertiary hover:text-content',
                    )}
                  >
                    <Icon size={15} strokeWidth={1.5} />
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </aside>

      <main className="h-screen min-w-0 flex-1 overflow-y-auto px-8 py-8">
        <Outlet />
      </main>
    </div>
  )
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string
  subtitle: string
  action?: React.ReactNode
}) {
  return (
    <header className="mb-6 flex items-end justify-between gap-4">
      <div>
        <h1 className="text-[22px]">{title}</h1>
        <p className="mt-1 text-[13px] text-secondary">{subtitle}</p>
      </div>
      {action}
    </header>
  )
}
