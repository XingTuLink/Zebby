import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Plus } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import type { InviteLink, InviteLinkKind } from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { copyText } from '../lib/clipboard.js'
import { Badge, Button, Field, Input, Modal, Select } from './ui.js'

const STATUS_TONE: Record<InviteLink['status'], 'success' | 'muted' | 'danger'> = {
  active: 'success',
  used: 'muted',
  expired: 'muted',
  revoked: 'danger',
}

const STATUS_KEY: Record<InviteLink['status'], string> = {
  active: 'invite.statusActive',
  used: 'invite.statusUsed',
  expired: 'invite.statusExpired',
  revoked: 'invite.statusRevoked',
}

/** 房主视角的邀请链接管理：创建（明文只显示一次）、列出、复制、作废 */
export function InviteLinksDialog({
  roomId,
  open,
  onClose,
}: {
  roomId: string
  open: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const [kind, setKind] = useState<InviteLinkKind>('ttl')
  const [ttl, setTtl] = useState('1440')
  const [createdUrl, setCreatedUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const linksQuery = useQuery({
    queryKey: ['invite-links', roomId],
    queryFn: () => api.listInviteLinks(roomId),
    enabled: open,
  })

  useEffect(() => {
    if (!open) {
      setCreatedUrl(null)
      setCopied(false)
      setError(null)
    }
  }, [open])

  const createMutation = useMutation({
    mutationFn: () => {
      const minutes = Math.round(Number(ttl))
      return api.createInviteLink(
        roomId,
        kind === 'ttl' && Number.isFinite(minutes) && minutes > 0
          ? { kind, ttlMinutes: minutes }
          : { kind },
      )
    },
    onSuccess: (link) => {
      setError(null)
      setCopied(false)
      // 明文 token 仅创建响应出现一次，拼成可直接分享的地址
      setCreatedUrl(link.token ? `${window.location.origin}/invite/${link.token}` : null)
      void queryClient.invalidateQueries({ queryKey: ['invite-links', roomId] })
    },
    onError: (err) =>
      setError(t(err instanceof ApiError ? err.messageKey : 'error.generic')),
  })

  const revokeMutation = useMutation({
    mutationFn: (linkId: string) => api.revokeInviteLink(roomId, linkId),
    onSuccess: () => {
      setError(null)
      setCreatedUrl(null)
      void queryClient.invalidateQueries({ queryKey: ['invite-links', roomId] })
    },
    onError: (err) =>
      setError(t(err instanceof ApiError ? err.messageKey : 'error.generic')),
  })

  async function copyLink() {
    if (!createdUrl) return
    if (await copyText(createdUrl)) {
      setError(null)
      setCopied(true)
    } else {
      setError(t('invite.copyFailed'))
    }
  }

  function revoke(linkId: string) {
    if (!window.confirm(t('invite.revokeConfirm'))) return
    revokeMutation.mutate(linkId)
  }

  const links = linksQuery.data?.links ?? []

  return (
    <Modal
      open={open}
      title={t('invite.title')}
      onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}
    >
      <p className="text-[13px] text-secondary">{t('invite.subtitle')}</p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[180px] flex-1">
          <Field label={t('invite.kindLabel')} htmlFor="invite-kind">
            <Select
              id="invite-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as InviteLinkKind)}
            >
              <option value="ttl">{t('invite.kindTtl')}</option>
              <option value="one_time">{t('invite.kindOneTime')}</option>
            </Select>
          </Field>
        </div>
        {kind === 'ttl' ? (
          <div className="w-28">
            <Field label={t('invite.ttlLabel')} htmlFor="invite-ttl">
              <Input
                id="invite-ttl"
                type="number"
                min={5}
                max={10080}
                value={ttl}
                onChange={(e) => setTtl(e.target.value)}
              />
            </Field>
          </div>
        ) : null}
        <Button
          onClick={() => createMutation.mutate()}
          disabled={createMutation.isPending}
          className="mb-[1px]"
        >
          <Plus size={15} strokeWidth={1.5} />
          {t('invite.create')}
        </Button>
      </div>
      {kind === 'ttl' ? (
        <p className="mt-1.5 text-[11px] text-tertiary">{t('invite.ttlHint')}</p>
      ) : null}

      {createdUrl ? (
        <div className="mt-4 rounded-card border border-line bg-accent-soft p-3">
          <div className="text-xs font-medium text-accent">{t('invite.createdNote')}</div>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center">
            {/* 二维码：与明文链接等价，扫码即进场；留白静区保证可扫 */}
            <div className="flex shrink-0 flex-col items-center gap-1.5 self-center sm:self-auto">
              <QRCodeSVG
                value={createdUrl}
                size={132}
                level="M"
                marginSize={4}
                title={t('invite.scanToJoin')}
              />
              <span className="text-[11px] text-tertiary">{t('invite.scanToJoin')}</span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 select-all break-all rounded-tag bg-surface px-2 py-1.5 text-[12px] text-content">
                  {createdUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void copyLink()}
                  title={t('invite.copy')}
                  aria-label={t('invite.copy')}
                  className="shrink-0 rounded-button p-2 text-accent transition-colors hover:bg-muted"
                >
                  {copied ? <Check size={15} strokeWidth={1.8} /> : <Copy size={15} strokeWidth={1.6} />}
                </button>
              </div>
              {copied ? <div className="mt-1 text-xs text-success">{t('invite.copied')}</div> : null}
            </div>
          </div>
        </div>
      ) : null}

      {error ? <p className="mt-3 text-[13px] text-danger">{error}</p> : null}

      <div className="mt-5">
        {linksQuery.isLoading ? (
          <p className="text-sm text-secondary">{t('common.loading')}</p>
        ) : links.length === 0 ? (
          <p className="text-sm text-tertiary">{t('invite.empty')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line rounded-card border border-line">
            {links.map((link) => (
              <li key={link.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[13px]">
                    {link.kind === 'ttl' ? t('invite.kindTtl') : t('invite.kindOneTime')}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-tertiary">
                    {link.expiresAt
                      ? t('invite.expiresAt', {
                          time: new Date(link.expiresAt).toLocaleString(),
                        })
                      : link.usedBy
                        ? t('invite.usedBy', { id: link.usedBy })
                        : new Date(link.createdAt).toLocaleString()}
                  </span>
                </span>
                <Badge tone={STATUS_TONE[link.status]}>{t(STATUS_KEY[link.status])}</Badge>
                {link.status === 'active' ? (
                  <Button
                    variant="ghost"
                    className="py-1 text-xs"
                    disabled={revokeMutation.isPending}
                    onClick={() => revoke(link.id)}
                  >
                    {t('invite.revoke')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
