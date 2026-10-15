import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api.js'
import { Button, Field, Input, Modal, Spinner } from './ui.js'

/** 账号菜单内修改密码：校验当前口令，新口令至少 8 位且不能与旧口令相同 */
export function ChangePasswordModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (open) {
      setCurrentPassword('')
      setNewPassword('')
      setConfirm('')
      setBusy(false)
      setErrorKey(null)
      setDone(false)
    }
  }, [open])

  const sameAsOld = newPassword.length > 0 && newPassword === currentPassword
  const mismatch = confirm.length > 0 && newPassword !== confirm
  const canSubmit =
    currentPassword.length > 0 &&
    newPassword.length >= 8 &&
    newPassword === confirm &&
    !sameAsOld &&
    !busy

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setBusy(true)
    setErrorKey(null)
    try {
      await api.changePassword({ currentPassword, newPassword })
      setDone(true)
    } catch (err) {
      setErrorKey(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} title={t('auth.changePassword')} onClose={onClose}>
      {done ? (
        <div className="flex flex-col gap-4 px-5 py-5">
          <p className="text-[13px] text-secondary">{t('auth.passwordChanged')}</p>
          <div className="flex justify-end">
            <Button onClick={onClose}>{t('common.close')}</Button>
          </div>
        </div>
      ) : (
        <form className="flex flex-col gap-4 px-5 py-5" onSubmit={submit}>
          <Field
            label={t('auth.currentPassword')}
            required
            htmlFor="cp-current"
          >
            <Input
              id="cp-current"
              type="password"
              value={currentPassword}
              autoComplete="current-password"
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </Field>
          <Field
            label={t('auth.newPassword')}
            required
            htmlFor="cp-new"
            hint={t('auth.newPasswordHint')}
            error={sameAsOld ? t('auth.passwordSame') : null}
          >
            <Input
              id="cp-new"
              type="password"
              value={newPassword}
              autoComplete="new-password"
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </Field>
          <Field
            label={t('auth.passwordConfirm')}
            required
            htmlFor="cp-confirm"
            error={mismatch ? t('auth.passwordMismatch') : null}
          >
            <Input
              id="cp-confirm"
              type="password"
              value={confirm}
              autoComplete="new-password"
              onChange={(e) => setConfirm(e.target.value)}
            />
          </Field>
          {errorKey ? (
            <p className="text-[13px] text-danger">{tt(errorKey)}</p>
          ) : null}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {busy ? <Spinner /> : null}
              {t('auth.confirmChangePassword')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
