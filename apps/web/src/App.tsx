import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  ChevronDown,
  Cpu,
  KeyRound,
  Lightbulb,
  LogOut,
  MessagesSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  ShieldCheck,
  Sun,
  UserRound,
  Users,
} from 'lucide-react'
import type { PermissionKey } from '@zebby/shared'
import { LANGS, LANG_LABELS } from './i18n/index.js'
import { api } from './lib/api.js'
import { AUTH_QUERY_KEY, hasPermission, useAuthStatus } from './lib/auth.js'
import { useThemeMode, type ThemeMode } from './lib/theme.js'
import { Avatar } from './components/Avatar.js'
import { ChangePasswordModal } from './components/ChangePasswordModal.js'
import { CompanyMark } from './components/CompanyMark.js'
import { cn, Select } from './components/ui.js'

interface NavItem {
  to: string
  icon: typeof MessagesSquare
  key: string
  end: boolean
  /** 任一权限点命中即显示；缺省对所有账号可见 */
  anyPerm?: PermissionKey[]
}

const NAV: NavItem[] = [
  { to: '/', icon: MessagesSquare, key: 'nav.rooms', end: true },
  { to: '/settings/profile', icon: UserRound, key: 'nav.profile', end: false },
  { to: '/settings/models', icon: Cpu, key: 'nav.models', end: false, anyPerm: ['workspace.models'] },
  { to: '/settings/personas', icon: Users, key: 'nav.personas', end: false, anyPerm: ['workspace.personas'] },
  { to: '/settings/skills', icon: Lightbulb, key: 'nav.skills', end: false, anyPerm: ['workspace.skills'] },
  { to: '/settings/mcp', icon: Plug, key: 'nav.mcp', end: false, anyPerm: ['workspace.mcp'] },
  {
    to: '/admin',
    icon: ShieldCheck,
    key: 'nav.admin',
    end: false,
    anyPerm: [
      'admin.accounts',
      'admin.departments',
      'admin.roles',
      'admin.rooms',
      'admin.settings',
    ],
  },
]

const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark']
const NAV_COLLAPSED_KEY = 'zebby.nav.collapsed'

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(NAV_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

export function App() {
  const { t, i18n } = useTranslation()
  const { mode, setMode } = useThemeMode()
  const queryClient = useQueryClient()
  const { data: auth } = useAuthStatus()
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const location = useLocation()
  // 房间页自己占满主区（三栏布局）；其余页面保持带留白的滚动页
  const isRoomRoute = /^\/rooms\/[^/]+/.test(location.pathname)
  // 访客只有受邀房间的访问权，隐藏账号级导航
  const isVisitor = auth?.sessionKind === 'visitor'
  const accountName = auth?.user ? auth.user.displayName || auth.user.username : null
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement>(null)

  // 账号菜单：点击外部或 Esc 关闭，切换路由亦关闭
  useEffect(() => {
    if (!accountMenuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [accountMenuOpen])

  useEffect(() => {
    setAccountMenuOpen(false)
  }, [location.pathname])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(NAV_COLLAPSED_KEY, next ? '1' : '0')
      } catch {
        // 隐私模式等场景忽略持久化失败
      }
      return next
    })
  }

  const handleLogout = async () => {
    setAccountMenuOpen(false)
    try {
      await api.logout()
    } catch {
      // 登出失败也继续刷新会话状态
    }
    void queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY })
  }

  return (
    <div className="relative flex h-dvh w-full">
      <aside
        className={cn(
          'h-dvh shrink-0 flex-col gap-1 border-r border-line transition-[width] duration-200 ease-[var(--ease)]',
          // 房间页在窄屏整条收起：左侧图标轨白占 56px，入口已在顶栏 ⋯ 里
          isRoomRoute ? 'hidden md:flex' : 'flex',
          collapsed ? 'w-14 px-2 py-4' : 'w-52 px-3 py-6',
          // md 以下强制图标轨，给房间三栏让位
          'max-md:w-14 max-md:px-2 max-md:py-4',
        )}
      >
        <div
          className={cn(
            'flex items-center pb-5',
            collapsed ? 'justify-center px-0' : 'justify-between px-2',
            'max-md:justify-center max-md:px-0',
          )}
        >
          {collapsed ? null : (
            <div className="min-w-0 max-md:hidden">
              <div className="truncate text-lg font-semibold tracking-tight">{t('app.name')}</div>
              <div className="mt-0.5 truncate text-xs text-tertiary">{t('app.tagline')}</div>
            </div>
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? t('common.expandSidebar') : t('common.collapseSidebar')}
            aria-label={collapsed ? t('common.expandSidebar') : t('common.collapseSidebar')}
            aria-expanded={!collapsed}
            className="shrink-0 rounded-button p-1.5 text-tertiary transition-colors hover:bg-muted hover:text-content"
          >
            {collapsed ? (
              <PanelLeftOpen size={17} strokeWidth={1.5} />
            ) : (
              <PanelLeftClose size={17} strokeWidth={1.5} />
            )}
          </button>
        </div>

        {/* 当前身份：头像按钮展开账号菜单（登出收在菜单内） */}
        <div ref={accountMenuRef} className="relative mb-3 border-b border-line pb-3">
          <button
            type="button"
            onClick={() => setAccountMenuOpen((prev) => !prev)}
            aria-haspopup="menu"
            aria-expanded={accountMenuOpen}
            title={accountName ?? t('auth.visitor')}
            className={cn(
              'flex w-full items-center rounded-button transition-colors hover:bg-muted',
              collapsed ? 'justify-center p-1' : 'gap-2 px-1.5 py-1',
              'max-md:justify-center max-md:p-1',
            )}
          >
            <Avatar
              avatarRef={auth?.user?.avatarRef ?? null}
              size={28}
              className="shrink-0 rounded-full"
            />
            {collapsed ? null : (
              <span className="min-w-0 flex-1 text-left max-md:hidden">
                <span className="block truncate text-[13px] font-medium">
                  {accountName ?? t('auth.visitor')}
                </span>
                <span className="block truncate text-[11px] text-tertiary">
                  {auth?.user ? auth.user.username : t('auth.visitor')}
                </span>
              </span>
            )}
            {collapsed ? null : (
              <ChevronDown
                size={14}
                strokeWidth={1.5}
                className="shrink-0 text-tertiary max-md:hidden"
              />
            )}
          </button>

          {accountMenuOpen ? (
            <div
              role="menu"
              className={cn(
                'absolute z-50 w-52 overflow-hidden rounded-card border border-line bg-surface py-1 shadow-card',
                collapsed ? 'bottom-0 left-full ml-2' : 'left-0 top-full mt-1 w-full',
                'max-md:bottom-0 max-md:left-full max-md:ml-2 max-md:mt-0 max-md:w-52',
              )}
            >
              <div className="px-3 py-1.5">
                <div className="truncate text-[13px] font-medium">
                  {accountName ?? t('auth.visitor')}
                </div>
                <div className="truncate text-[11px] text-tertiary">
                  {auth?.user ? auth.user.username : t('auth.visitor')}
                </div>
              </div>
              <div className="my-1 border-t border-line" />
              {auth?.user ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false)
                    setPasswordOpen(true)
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-secondary transition-colors hover:bg-muted hover:text-content"
                >
                  <KeyRound size={15} strokeWidth={1.5} />
                  {t('auth.changePassword')}
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleLogout()}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-secondary transition-colors hover:bg-muted hover:text-content"
              >
                <LogOut size={15} strokeWidth={1.5} />
                {t('auth.logout')}
              </button>
            </div>
          ) : null}
        </div>
        <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />

        {isVisitor ? null : (
          <nav className="flex flex-col gap-0.5">
            {NAV.filter(
              (item) =>
                !item.anyPerm || item.anyPerm.some((perm) => hasPermission(auth, perm)),
            ).map(({ to, icon: Icon, key, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                title={collapsed ? t(key) : undefined}
                className={({ isActive }) =>
                  cn(
                    'flex items-center rounded-button py-2 text-[13px] font-medium transition-colors duration-[180ms]',
                    collapsed ? 'justify-center px-0' : 'gap-2.5 px-3',
                    isActive
                      ? 'bg-accent-soft text-accent'
                      : 'text-secondary hover:bg-muted hover:text-content',
                    'max-md:justify-center max-md:px-0',
                  )
                }
              >
                <Icon size={17} strokeWidth={1.5} />
                {collapsed ? null : <span className="max-md:hidden">{t(key)}</span>}
              </NavLink>
            ))}
          </nav>
        )}

        {collapsed ? null : (
          <div className="mt-auto flex max-md:hidden flex-col gap-3 px-1 pt-4">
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
              <div role="radiogroup" className="flex rounded-button bg-muted p-0.5">
                {THEME_MODES.map((m) => {
                  const Icon = m === 'system' ? Monitor : m === 'light' ? Sun : Moon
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
        )}

        {/* 窄屏（侧栏退化为图标轨）：底部只留语言与主题的紧凑控件；手动收起即整块隐藏 */}
        <div
          className={cn(
            'mt-auto hidden flex-col gap-2 px-0.5 pt-3',
            collapsed ? null : 'max-md:flex',
          )}
        >
          <Select
            aria-label={t('prefs.language')}
            value={i18n.language}
            onChange={(e) => void i18n.changeLanguage(e.target.value)}
            className="py-1 text-[12px]"
          >
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {LANG_LABELS[l]}
              </option>
            ))}
          </Select>
          <div role="radiogroup" className="flex justify-between gap-0.5">
            {THEME_MODES.map((m) => {
              const Icon = m === 'system' ? Monitor : m === 'light' ? Sun : Moon
              return (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  title={t(`prefs.theme${m === 'system' ? 'System' : m === 'light' ? 'Light' : 'Dark'}`)}
                  onClick={() => setMode(m)}
                  className={cn(
                    'flex flex-1 items-center justify-center rounded-button py-1.5 transition-colors duration-[180ms]',
                    mode === m
                      ? 'bg-accent-soft text-accent'
                      : 'text-tertiary hover:bg-muted hover:text-content',
                  )}
                >
                  <Icon size={15} strokeWidth={1.5} />
                </button>
              )
            })}
          </div>
        </div>

        {/* 开发方署名：随侧栏展开常驻底部，窄屏与收起态隐藏以免挤压图标轨 */}
        {collapsed ? null : (
          <div className="px-1 pt-3 max-md:hidden">
            <CompanyMark />
          </div>
        )}
      </aside>

      <main className="h-dvh min-w-0 flex-1 overflow-hidden">
        {isRoomRoute ? (
          <Outlet />
        ) : (
          <div className="h-full overflow-y-auto px-4 py-6 sm:px-8 sm:py-8">
            <div className="mx-auto w-full max-w-5xl">
              <Outlet />
            </div>
          </div>
        )}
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
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[22px]">{title}</h1>
        <p className="mt-1 text-[13px] text-secondary">{subtitle}</p>
      </div>
      {action}
    </header>
  )
}
