import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Input, Modal } from '../../components/ui.js'

/** 主持人 ask_user 等待真人决策：单选/多选，另带「其他」自由输入；提交后经 WS decision.submit 继续讨论 */
export function AskUserDialog({
  open,
  question,
  options,
  multi,
  askedBy,
  busy,
  onSubmit,
}: {
  open: boolean
  question: string
  options: string[]
  multi: boolean
  askedBy: string
  busy: boolean
  onSubmit: (selected: string[]) => void
}) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<string[]>([])
  const [custom, setCustom] = useState('')

  // 每次题目变化重置选择与自由输入
  useEffect(() => {
    if (open) {
      setSelected([])
      setCustom('')
    }
  }, [open, question])

  const toggle = (opt: string) => {
    if (busy) return
    if (multi) {
      setSelected((prev) => (prev.includes(opt) ? prev.filter((o) => o !== opt) : [...prev, opt]))
    } else {
      setSelected([opt])
      setCustom('')
    }
  }

  const typeCustom = (value: string) => {
    setCustom(value)
    // 单选时「其他」与非选项互斥：一旦写入自己的想法，清掉已选选项
    if (!multi && value.trim().length > 0) setSelected([])
  }

  // 单选：自由输入优先；多选：选项与自由输入合并提交
  const customText = custom.trim()
  const answers = multi
    ? [...selected, ...(customText ? [customText] : [])]
    : customText
      ? [customText]
      : selected

  return (
    <Modal
      open={open}
      title={t('rooms.askUserTitle', { name: askedBy })}
      onClose={() => {
        /* 必须选择才能继续讨论，不提供关闭 */
      }}
      footer={
        <Button disabled={busy || answers.length === 0} onClick={() => onSubmit(answers)}>
          {busy
            ? t('rooms.askUserSubmitting')
            : multi
              ? t('rooms.askUserSubmitMulti', { count: answers.length })
              : t('rooms.askUserSubmit')}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[15px] leading-relaxed text-content">{question}</p>
        {options.length > 0 ? (
          <div className="flex flex-col gap-2">
            {options.map((opt) => {
              const checked = selected.includes(opt)
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => toggle(opt)}
                  className={[
                    'flex items-center gap-2.5 rounded-card border px-3.5 py-2.5 text-left text-[14px] transition-colors',
                    checked
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-border bg-surface text-content hover:border-accent/50',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'flex h-4 w-4 shrink-0 items-center justify-center border',
                      multi ? 'rounded-[3px]' : 'rounded-full',
                      checked ? 'border-accent bg-accent text-white' : 'border-border',
                    ].join(' ')}
                  >
                    {checked ? (multi ? '✓' : '•') : null}
                  </span>
                  <span className="break-words">{opt}</span>
                </button>
              )
            })}
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] text-tertiary" htmlFor="ask-user-custom">
            {t('rooms.askUserOtherLabel')}
          </label>
          <Input
            id="ask-user-custom"
            value={custom}
            maxLength={200}
            disabled={busy}
            placeholder={t('rooms.askUserOtherPlaceholder')}
            onChange={(e) => typeCustom(e.target.value)}
          />
        </div>
        <p className="text-[12px] text-tertiary">
          {options.length === 0
            ? t('rooms.askUserFreeOnly')
            : multi
              ? t('rooms.askUserMultiHint')
              : t('rooms.askUserSingleHint')}
        </p>
      </div>
    </Modal>
  )
}
