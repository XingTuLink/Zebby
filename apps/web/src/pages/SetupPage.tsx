import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api.js'
import { AUTH_QUERY_KEY, useAuthStatus } from '../lib/auth.js'
import { AuthShell } from '../components/AuthShell.js'
import { Button, Field, Input } from '../components/ui.js'

/** 首启初始化：设置管理员账号与口令，成功后自动登入 */
export function SetupPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data } = useAuthStatus()

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    if (password.length < 8) {
      setError(t('auth.passwordTooShort'))
      return
    }
    if (password !== confirm) {
      setError(t('auth.passwordMismatch'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const name = displayName.trim()
      await api.setup({ username: username.trim(), password, ...(name ? { displayName: name } : {}) })
      await queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY })
      navigate('/', { replace: true })
    } catch (err) {
      setError(t(err instanceof ApiError ? err.messageKey : 'error.generic'))
    } finally {
      setBusy(false)
    }
  }

  // 已初始化过：直接去登录（或进入已登录状态）
  if (data && !data.needsSetup) {
    return <Navigate to={data.sessionKind ? '/' : '/login'} replace />
  }

  return (
    <AuthShell title={t('auth.setupTitle')} subtitle={t('auth.setupSubtitle')}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t('auth.username')} required htmlFor="setup-username">
          <Input
            id="setup-username"
            value={username}
            autoComplete="username"
            placeholder={t('auth.usernamePlaceholder')}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field label={t('auth.password')} required htmlFor="setup-password">
          <Input
            id="setup-password"
            type="password"
            value={password}
            autoComplete="new-password"
            placeholder={t('auth.passwordPlaceholder')}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Field label={t('auth.passwordConfirm')} required htmlFor="setup-password-confirm">
          <Input
            id="setup-password-confirm"
            type="password"
            value={confirm}
            autoComplete="new-password"
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <Field label={t('auth.displayName')} hint={t('auth.displayNamePlaceholder')} htmlFor="setup-display-name">
          <Input
            id="setup-display-name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </Field>
        {error ? <p className="text-[13px] text-danger">{error}</p> : null}
        <Button
          type="submit"
          disabled={busy || username.trim().length === 0 || password.length === 0}
          className="mt-1"
        >
          {busy ? t('auth.settingUp') : t('auth.setupSubmit')}
        </Button>
      </form>
    </AuthShell>
  )
}
