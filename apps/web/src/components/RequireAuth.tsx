import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuthStatus } from '../lib/auth.js'

/**
 * 路由守卫：
 * - 尚未首启 → /setup
 * - 无会话 → /login
 * - 访客会话 → 仅放行其绑定的房间，其余路径一律送回该房间
 */
export function RequireAuth() {
  const { t } = useTranslation()
  const { data, isLoading } = useAuthStatus()
  const location = useLocation()

  if (isLoading) {
    return <p className="p-6 text-sm text-secondary">{t('auth.checking')}</p>
  }
  if (!data) return <Navigate to="/login" replace />
  if (data.needsSetup) return <Navigate to="/setup" replace />
  if (data.sessionKind === null) return <Navigate to="/login" replace />

  if (data.sessionKind === 'visitor') {
    const roomPath = `/rooms/${data.roomId}`
    if (location.pathname !== roomPath) return <Navigate to={roomPath} replace />
  }
  return <Outlet />
}
