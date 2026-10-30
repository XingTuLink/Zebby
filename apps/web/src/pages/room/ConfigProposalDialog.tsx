import { useTranslation } from 'react-i18next'
import type { ConfigProposalDto } from '@zebby/shared'
import { Button, Modal } from '../../components/ui.js'

/**
 * 全局配置变更审批卡：分身只提议，管理员点确认后才真正写入。
 * 逐字段展示"当前 → 改为"，不展示任何密钥/口令。
 */
export function ConfigProposalDialog({
  proposal,
  busy,
  errorKey,
  onClose,
  onConfirm,
  onCancel,
}: {
  proposal: ConfigProposalDto | null
  busy: boolean
  errorKey: string | null
  onClose: () => void
  onConfirm: (proposal: ConfigProposalDto) => void
  onCancel: (proposal: ConfigProposalDto) => void
}) {
  const { t } = useTranslation()
  if (!proposal) return null

  return (
    <Modal
      open
      title={t('config.proposalTitle')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => onCancel(proposal)}>
            {t('config.cancel')}
          </Button>
          <Button disabled={busy} onClick={() => onConfirm(proposal)}>
            {t('config.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-secondary">{t('config.proposalHint')}</p>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-tertiary">{t('config.actionLabel')}</span>
          <span className="rounded-button border border-line bg-page px-2 py-0.5 text-[12px] text-primary">
            {t(`config.action.${proposal.action}`, { defaultValue: proposal.action })}
          </span>
        </div>
        <div className="flex flex-col gap-2">
          {proposal.changes.map((change) => (
            <div
              key={change.field}
              className="rounded-button border border-line bg-page px-3 py-2"
            >
              <div className="text-[11px] text-tertiary">
                {t(`config.field.${change.field}`, { defaultValue: change.field })}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px]">
                <span className="break-all text-secondary">
                  {change.before ?? t('config.none')}
                </span>
                <span className="text-tertiary">→</span>
                <span className="break-all text-primary">
                  {change.after ?? t('config.none')}
                </span>
              </div>
            </div>
          ))}
        </div>
        {errorKey ? <p className="text-[13px] text-danger">{t(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}
