import { useEffect, useState } from 'react'
import { Button, Modal } from '../../components/ui.js'

/** 主持人 ask_user 等待真人决策：单选/多选框，提交后通过 WS decision.submit 继续讨论 */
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
  const [selected, setSelected] = useState<string[]>([])

  // 每次题目变化重置选择
  useEffect(() => {
    if (open) setSelected([])
  }, [open, question])

  const toggle = (opt: string) => {
    if (busy) return
    if (multi) {
      setSelected((prev) =>
        prev.includes(opt) ? prev.filter((o) => o !== opt) : [...prev, opt],
      )
    } else {
      setSelected([opt])
    }
  }

  return (
    <Modal
      open={open}
      title={`${askedBy} 请你决策`}
      onClose={() => {
        /* 必须选择才能继续讨论，不提供关闭 */
      }}
      footer={
        <Button disabled={busy || selected.length === 0} onClick={() => onSubmit(selected)}>
          {busy ? '提交中…' : multi ? `提交选择（${selected.length}）` : '提交选择'}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[15px] leading-relaxed text-content">{question}</p>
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
        {!multi ? (
          <p className="text-[12px] text-tertiary">单选：选择一项后提交</p>
        ) : (
          <p className="text-[12px] text-tertiary">多选：可选择多项后提交</p>
        )}
      </div>
    </Modal>
  )
}
