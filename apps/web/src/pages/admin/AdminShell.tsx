import { Navigate, NavLink, Outlet } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { PermissionKey } from '@zebby/shared'
import { PageHeader } from '../../App.js'
import { useAuthStatus } from '../../lib/auth.js'
import { Card, cn } from '../../components/ui.js'

interface AdminTab {
  to: string
  perm: PermissionKey
  key: string
}

const TABS: AdminTab[] = [
  { to: '/admin/accounts', perm: 'admin.accounts', key: 'admin.tabAccounts' },
  { to: '/admin/departments', perm: 'admin.departments', key: 'admin.tabDepartments' },
  { to: '/admin/roles', perm: 'admin.roles', key: 'admin.tabRoles' },
  { to: '/admin/rooms', perm: 'admin.rooms', key: 'admin.tabRooms' },
  { to: '/admin/settings', perm: 'admin.settings', key: 'admin.tabSettings' },
]

/** /admin 入口：跳到第一个有权限的页签 */
export function AdminIndex() {
  const { t } = useTranslation()
  const { data, isLoading } = useAuthStatus()
  if (isLoading) return null
  const first = TABS.find((tab) => data?.permissions.includes(tab.perm))
  if (!first) return <Card className="text-sm text-secondary">{t('admin.forbidden')}</Card>
  return <Navigate to={first.to} replace />
}

/** 后台骨架：标题 + 权限过滤后的页签导航 + 子页出口 */
export function AdminShell() {
  const { t } = useTranslation()
  const { data: auth } = useAuthStatus()
  const tabs = TABS.filter((tab) => auth?.permissions.includes(tab.perm))

  return (
    <>
      <PageHeader title={t('admin.title')} subtitle={t('admin.subtitle')} />
      <div role="tablist" className="flex flex-wrap gap-1 rounded-card bg-muted p-1">
        {tabs.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            role="tab"
            className={({ isActive }) =>
              cn(
                'rounded-button px-3 py-1.5 text-[13px] font-medium transition-colors duration-[180ms]',
                isActive
                  ? 'bg-surface text-accent shadow-card'
                  : 'text-tertiary hover:text-content',
              )
            }
          >
            {t(tab.key)}
          </NavLink>
        ))}
      </div>
      <div className="mt-5">
        <Outlet />
      </div>
    </>
  )
}
