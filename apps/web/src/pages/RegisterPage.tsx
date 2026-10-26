import { useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api.js'
import { AUTH_QUERY_KEY, useAuthStatus } from '../lib/auth.js'
import { AuthShell } from '../components/AuthShell.js'
import { Button, Field, Input } from '../components/ui.js'

/** 自助注册：仅在管理后台开启 registration.selfServeEnabled 时可用，成功后自动登入 */
export function RegisterPage() {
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
      await api.register({
        username: username.trim(),
        password,
        ...(name ? { displayName: name } : {}),
      })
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

  // 管理员未开放注册：不展示表单，只给提示与返回登录
  if (data && !data.selfServeRegistrationEnabled) {
    return (
      <AuthShell title={t('auth.registerTitle')} subtitle={t('auth.registerDisabled')}>
        <p className="text-[13px] text-secondary">{t('auth.registerDisabledHint')}</p>
        <Link to="/login" className="mt-4 text-[13px] text-accent hover:underline">
          {t('auth.toLogin')}
        </Link>
      </AuthShell>
    )
  }

  return (
    <AuthShell title={t('auth.registerTitle')}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t('auth.username')} required htmlFor="register-username">
          <Input
            id="register-username"
            value={username}
            autoComplete="username"
            placeholder={t('auth.usernamePlaceholder')}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field label={t('auth.password')} required htmlFor="register-password">
          <Input
            id="register-password"
            type="password"
            value={password}
            autoComplete="new-password"
            placeholder={t('auth.passwordPlaceholder')}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Field label={t('auth.passwordConfirm')} required htmlFor="register-password-confirm">
          <Input
            id="register-password-confirm"
            type="password"
            value={confirm}
            autoComplete="new-password"
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <Field
          label={t('auth.displayName')}
          hint={t('auth.displayNamePlaceholder')}
          htmlFor="register-display-name"
        >
          <Input
            id="register-display-name"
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
          {busy ? t('auth.registering') : t('auth.registerSubmit')}
        </Button>
        <Link to="/login" className="text-center text-[13px] text-accent hover:underline">
          {t('auth.toLogin')}
        </Link>
      </form>
    </AuthShell>
  )
}
