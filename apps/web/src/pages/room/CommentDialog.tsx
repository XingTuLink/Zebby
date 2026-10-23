import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { COMMENT_TEXT_MAX } from '@zebby/shared'
import { Button, Modal, Spinner, TextArea } from '../../components/ui.js'

/** 新建旁观批注的弹窗：只收正文，提交后由 WS 广播进右栏列表 */
export function CommentDialog({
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
  onSubmit: (text: string) => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const [text, setText] = useState('')

  // 每次打开都从空白开始，避免把上次未发出的草稿带进来
  useEffect(() => {
    if (open) setText('')
  }, [open])

  const trimmed = text.trim()
  const canSubmit = trimmed.length > 0 && trimmed.length <= COMMENT_TEXT_MAX && !busy

  return (
    <Modal
      open={open}
      title={t('rooms.addComment')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!canSubmit} onClick={() => onSubmit(trimmed)}>
            {busy ? <Spinner /> : null}
            {t('common.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <p className="text-[13px] leading-snug text-secondary">{t('rooms.commentsHint')}</p>
        <TextArea
          autoFocus
          rows={6}
          value={text}
          maxLength={COMMENT_TEXT_MAX}
          placeholder={t('rooms.commentPlaceholder')}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex items-center justify-between text-[11px] text-tertiary">
          <span>{t('rooms.commentsNoReplyHint')}</span>
          <span>
            {text.length} / {COMMENT_TEXT_MAX}
          </span>
        </div>
        {errorKey ? <p className="text-[13px] text-danger">{tt(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}
