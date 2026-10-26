import { useState } from 'react'
import { Navigate, Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api.js'
import { AUTH_QUERY_KEY, useAuthStatus } from '../lib/auth.js'
import { AuthShell } from '../components/AuthShell.js'
import { Button, Field, Input } from '../components/ui.js'

/** 登录：账号 + 口令换取会话 cookie */
export function LoginPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data } = useAuthStatus()

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api.login({ username: username.trim(), password })
      await queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY })
      navigate('/', { replace: true })
    } catch (err) {
      setError(t(err instanceof ApiError ? err.messageKey : 'error.generic'))
    } finally {
      setBusy(false)
    }
  }

  if (data?.needsSetup) return <Navigate to="/setup" replace />
  if (data?.sessionKind) return <Navigate to="/" replace />

  return (
    <AuthShell title={t('auth.loginTitle')} subtitle={t('auth.loginSubtitle')}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t('auth.username')} required htmlFor="login-username">
          <Input
            id="login-username"
            value={username}
            autoComplete="username"
            placeholder={t('auth.usernamePlaceholder')}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field label={t('auth.password')} required htmlFor="login-password">
          <Input
            id="login-password"
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {error ? <p className="text-[13px] text-danger">{error}</p> : null}
        <Button
          type="submit"
          disabled={busy || username.trim().length === 0 || password.length === 0}
          className="mt-1"
        >
          {busy ? t('auth.loggingIn') : t('auth.loginSubmit')}
        </Button>
        {data?.selfServeRegistrationEnabled ? (
          <Link to="/register" className="text-center text-[13px] text-accent hover:underline">
            {t('auth.toRegister')}
          </Link>
        ) : null}
      </form>
    </AuthShell>
  )
}
