import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ROOM_PASSWORD_MIN } from '@zebby/shared'
import { Button, Field, Input, Modal, Spinner } from '../../components/ui.js'

/** 房主设置 / 更换 / 清除房间入口口令的弹窗；已设密码时可一键清除 */
export function RoomPasswordModal({
  open,
  passwordSet,
  busy,
  errorKey,
  onClose,
  onSubmit,
}: {
  open: boolean
  passwordSet: boolean
  busy: boolean
  errorKey: string | null
  onClose: () => void
  onSubmit: (password: string | null) => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const [password, setPassword] = useState('')
  const canSubmit = password.length >= ROOM_PASSWORD_MIN && !busy

  return (
    <Modal
      open={open}
      title={passwordSet ? t('rooms.passwordChange') : t('rooms.passwordSet')}
      onClose={onClose}
      footer={
        <>
          {passwordSet ? (
            <Button variant="ghost" disabled={busy} onClick={() => onSubmit(null)}>
              {t('rooms.passwordClear')}
            </Button>
          ) : null}
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!canSubmit} onClick={() => onSubmit(password)}>
            {busy ? <Spinner /> : null}
            {t('common.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] leading-snug text-secondary">{t('rooms.passwordHint')}</p>
        <Field label={t('rooms.passwordLabel')} required htmlFor="room-password-new">
          <Input
            id="room-password-new"
            type="password"
            autoFocus
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {errorKey ? <p className="text-[13px] text-danger">{tt(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}
