import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Lock } from 'lucide-react'
import { Button, Field, Input, Spinner } from '../../components/ui.js'

/**
 * 房间入口口令拦截页：房间详情返回口令错误时整页替换为口令表单，
 * 提交通过后由外层重取详情进入房间。
 */
export function RoomPasswordGate({
  busy,
  errorKey,
  onSubmit,
}: {
  busy: boolean
  errorKey: string | null
  onSubmit: (password: string) => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const [password, setPassword] = useState('')
  const canSubmit = password.length > 0 && !busy

  return (
    <div className="flex h-screen items-center justify-center bg-page px-4">
      <form
        className="zb-card flex w-full max-w-sm flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (canSubmit) onSubmit(password)
        }}
      >
        <div className="flex items-center gap-2">
          <Lock size={16} strokeWidth={1.5} className="text-accent" />
          <span className="text-[15px] font-medium">{t('rooms.passwordGateTitle')}</span>
        </div>
        <p className="text-[13px] leading-snug text-secondary">{t('rooms.passwordGateHint')}</p>
        <Field label={t('rooms.passwordLabel')} required htmlFor="room-password">
          <Input
            id="room-password"
            type="password"
            autoFocus
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {errorKey ? <p className="text-[13px] text-danger">{tt(errorKey)}</p> : null}
        <div className="flex justify-end gap-2">
          <Link to="/">
            <Button type="button" variant="secondary">
              {t('rooms.backToList')}
            </Button>
          </Link>
          <Button type="submit" disabled={!canSubmit}>
            {busy ? <Spinner /> : null}
            {t('rooms.passwordEnter')}
          </Button>
        </div>
      </form>
    </div>
  )
}
