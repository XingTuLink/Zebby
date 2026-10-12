import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { InviteRejectReason } from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { AUTH_QUERY_KEY } from '../lib/auth.js'
import { AuthShell } from '../components/AuthShell.js'
import { Button, Field, Input } from '../components/ui.js'

const REASON_KEY: Record<InviteRejectReason, string> = {
  expired: 'invite.reasonExpired',
  revoked: 'invite.reasonRevoked',
  used: 'invite.reasonUsed',
  room_closed: 'invite.reasonRoomClosed',
}

/** 受邀进场：公开路由，预览链接可用性后自命名换取访客会话 */
export function InvitePage() {
  const { token } = useParams<{ token: string }>()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const previewQuery = useQuery({
    queryKey: ['invite-preview', token],
    queryFn: () => api.getInvitePreview(token!),
    enabled: Boolean(token),
    retry: false,
  })

  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const preview = previewQuery.data

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const displayName = name.trim()
    if (!displayName || busy || !token) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.joinInvite(token, { displayName })
      await queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY })
      navigate(`/rooms/${res.room.id}`, { replace: true })
    } catch (err) {
      setError(t(err instanceof ApiError ? err.messageKey : 'error.generic'))
    } finally {
      setBusy(false)
    }
  }

  if (previewQuery.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-page text-sm text-secondary">
        {t('common.loading')}
      </div>
    )
  }

  if (previewQuery.isError || !preview) {
    return <AuthShell title={t('invite.invalidTitle')} subtitle={t('invite.notFound')} />
  }

  if (!preview.valid) {
    return (
      <AuthShell
        title={t('invite.invalidTitle')}
        subtitle={preview.reason ? t(REASON_KEY[preview.reason]) : t('invite.notFound')}
      />
    )
  }

  return (
    <AuthShell
      title={t('invite.joinTitle', { room: preview.roomTitle })}
      subtitle={t('invite.joinSubtitle')}
    >
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t('invite.nameLabel')} hint={t('invite.guestNote')} required htmlFor="invite-name">
          <Input
            id="invite-name"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {error ? <p className="text-[13px] text-danger">{error}</p> : null}
        <Button type="submit" disabled={busy || name.trim().length === 0} className="mt-1">
          {busy ? t('invite.joining') : t('invite.joinSubmit')}
        </Button>
      </form>
    </AuthShell>
  )
}
