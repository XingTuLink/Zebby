import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WriteProposalDto } from '@zebby/shared'
import { Button, Modal, TextArea } from '../../components/ui.js'

/** 真人指令写作：输入要整理的文档要求，由写作席位生成后直接落盘 */
export function AiWriteDialog({
  open,
  busy,
  errorKey,
  onClose,
  onSubmit,
}: {
  open: boolean
  busy: boolean
  errorKey: string | null
  onClose: () => void
  onSubmit: (instruction: string) => void
}) {
  const { t } = useTranslation()
  const [instruction, setInstruction] = useState('')

  const close = () => {
    if (busy) return
    setInstruction('')
    onClose()
  }

  return (
    <Modal
      open={open}
      title={t('workspace.aiWriteTitle')}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>
            {t('workspace.writeCancel')}
          </Button>
          <Button
            disabled={busy || instruction.trim().length === 0}
            onClick={() => onSubmit(instruction.trim())}
          >
            {busy ? t('workspace.aiWriteRunning') : t('workspace.aiWriteSubmit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <TextArea
          autoFocus
          rows={5}
          value={instruction}
          placeholder={t('workspace.aiWritePlaceholder')}
          onChange={(e) => setInstruction(e.target.value)}
        />
        {errorKey ? <p className="text-[13px] text-danger">{t(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}

/** 分身自判写作：只有房主点确定后才真正写入工作区 */
export function WriteProposalDialog({
  proposal,
  busy,
  errorKey,
  onClose,
  onConfirm,
  onCancel,
}: {
  proposal: WriteProposalDto | null
  busy: boolean
  errorKey: string | null
  onClose: () => void
  onConfirm: (proposal: WriteProposalDto) => void
  onCancel: (proposal: WriteProposalDto) => void
}) {
  const { t } = useTranslation()
  if (!proposal) return null

  return (
    <Modal
      open
      title={t('workspace.writeProposalTitle')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onCancel(proposal)}
          >
            {t('workspace.writeCancel')}
          </Button>
          <Button disabled={busy} onClick={() => onConfirm(proposal)}>
            {t('workspace.writeConfirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-secondary">{t('workspace.writeProposalHint')}</p>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-tertiary">{t('workspace.writeTarget')}</span>
          <span className="break-all rounded-button border border-line bg-page px-2 py-1 text-[13px] text-primary">
            {proposal.dirName}/{proposal.fileName}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-tertiary">{t('workspace.writePreview')}</span>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-button border border-line bg-page px-2 py-1 text-[12px] leading-5 text-primary">
            {proposal.content}
          </pre>
        </div>
        {errorKey ? <p className="text-[13px] text-danger">{t(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}
