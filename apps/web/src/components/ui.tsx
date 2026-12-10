import type {
  ButtonHTMLAttributes,
  ChangeEvent,
  InputHTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react'
import { Children, forwardRef, isValidElement, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Check, ChevronDown, Info, X } from 'lucide-react'

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'

const buttonStyles: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-on-accent hover:bg-accent-hover active:opacity-90 disabled:opacity-50',
  secondary:
    'bg-muted text-content hover:bg-bubble active:opacity-90 disabled:opacity-50',
  danger:
    'bg-danger-soft text-danger hover:opacity-80 active:opacity-90 disabled:opacity-50',
  ghost:
    'bg-transparent text-secondary hover:bg-muted hover:text-content active:opacity-90 disabled:opacity-50',
}

export function Button({
  variant = 'primary',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-button px-3.5 py-2 text-[13px] font-medium transition-[background-color,opacity] duration-[180ms] ease-[var(--ease)] disabled:cursor-not-allowed',
        buttonStyles[variant],
        className,
      )}
      {...rest}
    />
  )
}

export function Card({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return <div className={cn('zb-card p-5', className)}>{children}</div>
}

/** 表单字段级错误：key 与表单状态字段同名 */
export type FieldErrors = Record<string, string>

/**
 * 滚动并聚焦到容器内第一个带错误的字段。
 * 依赖 Field 输出的 data-field-error 标记；下拉框的触发按钮也满足聚焦选择器。
 */
export function focusFirstFieldError(container: HTMLElement | null): boolean {
  const field = container?.querySelector<HTMLElement>('[data-field-error="true"]')
  if (!field) return false
  field.scrollIntoView({ block: 'center', behavior: 'smooth' })
  // 先找输入控件；下拉框的触发按钮其次，避免误聚焦字段标签里的辅助按钮
  const target =
    field.querySelector<HTMLElement>('input, textarea, select') ??
    field.querySelector<HTMLElement>('button, [tabindex]')
  target?.focus({ preventScroll: true })
  return true
}

/** 服务端 badRequest 的 detail 是 Zod issues 数组，path[0] 即提交体里的字段名 */
export function serverErrorFields(detail: unknown): string[] {
  if (!Array.isArray(detail)) return []
  const fields: string[] = []
  for (const issue of detail) {
    if (typeof issue !== 'object' || issue === null) continue
    const path = (issue as { path?: unknown }).path
    if (Array.isArray(path) && typeof path[0] === 'string') fields.push(path[0])
  }
  return [...new Set(fields)]
}

/**
 * 把服务端校验失败映射到表单字段：能对应上的写字段错误，
 * 对应不上的由调用方保留为表单级错误，避免信息丢失。
 */
export function fieldErrorsFromApi(
  detail: unknown,
  fieldByServerKey: Record<string, string>,
  message: string,
): { fields: FieldErrors; hasUnmapped: boolean } {
  const serverFields = serverErrorFields(detail)
  const fields: FieldErrors = {}
  for (const field of serverFields) {
    const key = fieldByServerKey[field]
    if (key) fields[key] = message
  }
  return {
    fields,
    hasUnmapped:
      serverFields.length === 0 || serverFields.some((field) => !fieldByServerKey[field]),
  }
}

export function Field({
  label,
  hint,
  error,
  required,
  children,
  htmlFor,
}: {
  label: ReactNode
  hint?: string
  error?: string | null
  required?: boolean
  children: ReactNode
  htmlFor?: string
}) {
  return (
    <div
      className="flex flex-col gap-1.5"
      data-field-error={error ? 'true' : undefined}
    >
      <label
        htmlFor={htmlFor}
        className="text-[13px] font-medium text-secondary"
      >
        {label}
        {required ? <span className="ml-0.5 text-danger">*</span> : null}
      </label>
      {children}
      {error ? (
        <span className="text-xs text-danger" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="text-xs text-tertiary">{hint}</span>
      ) : null}
    </div>
  )
}

export function Input({
  invalid,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return (
    <input
      {...props}
      aria-invalid={invalid || undefined}
      className={cn('zb-input', props.className)}
    />
  )
}

export const TextArea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }
>(function TextArea({ invalid, ...props }, ref) {
  return (
    <textarea
      {...props}
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn('zb-input resize-none', props.className)}
    />
  )
})

/** 从 <option> 子节点提取的选项 */
interface SelectItem {
  value: string
  label: ReactNode
  disabled: boolean
}

/** 浮层定位基准：触发框的视口坐标与弹出方向 */
interface SelectAnchor {
  left: number
  width: number
  top: number
  bottom: number
  up: boolean
}

/** 估算单行选项高度，仅用于判断下方是否放得下 */
const SELECT_ITEM_HEIGHT = 30

function readSelectItems(children: ReactNode): SelectItem[] {
  const items: SelectItem[] = []
  Children.forEach(children, (child) => {
    if (!isValidElement(child) || child.type !== 'option') return
    const props = child.props as { value?: unknown; disabled?: boolean; children?: ReactNode }
    items.push({
      value: String(props.value ?? ''),
      label: props.children ?? '',
      disabled: props.disabled === true,
    })
  })
  return items
}

/** 原生 select 的回调载荷：调用方沿用 e.target.value 的读法 */
function selectChangeEvent(value: string): ChangeEvent<HTMLSelectElement> {
  return { target: { value } } as unknown as ChangeEvent<HTMLSelectElement>
}

/**
 * 下拉框：原生 <option> 展开后的列表由浏览器绘制、样式表无法触及，
 * 这里改为自绘触发框与浮层列表；对外保留原生 select 的用法
 * （children 仍是 <option>，onChange 仍取 e.target.value），调用方无需改写。
 * 浮层经 portal 固定定位：空间不足时向上弹，避免被视口或容器裁掉。
 */
export function Select({
  value,
  onChange,
  children,
  className,
  id,
  disabled,
  invalid,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  const baseId = useId()
  const items = readSelectItems(children)
  const selected = String(value ?? '')
  const current = items.find((it) => it.value === selected)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [anchor, setAnchor] = useState<SelectAnchor | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  const openMenu = () => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect || items.length === 0) return
    const below = window.innerHeight - rect.bottom
    // 估算列表高度，下方放不下且上方更宽敞时向上弹
    const needed = items.length * SELECT_ITEM_HEIGHT + 12
    const up = below < needed && rect.top > below
    setAnchor({
      left: rect.left,
      width: rect.width,
      top: rect.bottom,
      bottom: window.innerHeight - rect.top,
      up,
    })
    setActive(Math.max(0, items.findIndex((it) => it.value === selected)))
    setOpen(true)
  }

  const commit = (item: SelectItem) => {
    if (item.disabled) return
    setOpen(false)
    onChange?.(selectChangeEvent(item.value))
  }

  /** 方向键落点：跳过禁用项，全禁用时原地不动 */
  const step = (from: number, dir: 1 | -1): number => {
    for (let n = 1; n <= items.length; n++) {
      const i = (from + dir * n + items.length * n) % items.length
      if (!items[i]?.disabled) return i
    }
    return from
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        openMenu()
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => step(i, 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => step(i, -1))
    } else if (e.key === 'Home') {
      e.preventDefault()
      setActive(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setActive(items.length - 1)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const item = items[active]
      if (item) commit(item)
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      setOpen(false)
    }
  }

  // 键盘移动高亮项时，把它带进可视区
  useEffect(() => {
    if (!open) return
    ;(listRef.current?.children[active] as HTMLElement | undefined)?.scrollIntoView({
      block: 'nearest',
    })
  }, [open, active])

  // 锚点随页面滚动会与浮层错位：滚动（列表自身滚动除外）或窗口尺寸变化时收口
  useEffect(() => {
    if (!open) return
    const onMove = (e: Event) => {
      const target = e.target
      if (target instanceof Node && listRef.current?.contains(target)) return
      setOpen(false)
    }
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    return () => {
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
    }
  }, [open])

  return (
    <>
      <button
        {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)}
        ref={triggerRef}
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={invalid || undefined}
        {...(open ? { 'aria-activedescendant': `${baseId}-${active}` } : {})}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKeyDown}
        className={cn('zb-input flex items-center justify-between gap-2 text-left', className)}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label ?? ''}</span>
        <ChevronDown
          size={14}
          strokeWidth={1.6}
          aria-hidden="true"
          className={cn('shrink-0 text-tertiary transition-transform', open && 'rotate-180')}
        />
      </button>

      {open && anchor
        ? createPortal(
            <>
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                onClick={() => setOpen(false)}
                className="fixed inset-0 z-40 cursor-default bg-transparent"
              />
              <div
                ref={listRef}
                role="listbox"
                aria-label={rest['aria-label']}
                style={{
                  left: anchor.left,
                  width: anchor.width,
                  ...(anchor.up ? { bottom: anchor.bottom + 4 } : { top: anchor.top + 4 }),
                }}
                className="fixed z-50 max-h-60 overflow-y-auto rounded-card border border-line bg-surface p-1 shadow-card"
              >
                {items.map((it, i) => {
                  const isSelected = it.value === selected
                  return (
                    <div
                      key={`${it.value}-${i}`}
                      id={`${baseId}-${i}`}
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={it.disabled || undefined}
                      onMouseEnter={() => {
                        if (!it.disabled) setActive(i)
                      }}
                      onClick={() => commit(it)}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-button px-2.5 py-1.5 text-[13px] transition-colors',
                        isSelected ? 'bg-accent-soft text-accent' : 'text-content',
                        it.disabled ? 'text-tertiary' : 'hover:bg-muted',
                      )}
                    >
                      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-pre">
                        {it.label}
                      </span>
                      {isSelected ? (
                        <Check size={13} strokeWidth={2} aria-hidden="true" className="shrink-0" />
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  )
}

/** iOS 风格开关 */
export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-[26px] w-[46px] shrink-0 rounded-pill transition-colors duration-[180ms] ease-[var(--ease)]',
        checked ? 'bg-switch-on' : 'bg-switch-off',
      )}
    >
      <span
        className={cn(
          'absolute top-[3px] h-5 w-5 rounded-full bg-switch-thumb shadow-sm transition-all duration-[180ms] ease-[var(--ease)]',
          checked ? 'left-[23px]' : 'left-[3px]',
        )}
      />
    </button>
  )
}

export function Badge({
  children,
  tone = 'muted',
  className,
}: {
  children: ReactNode
  tone?: 'muted' | 'accent' | 'success' | 'danger'
  className?: string
}) {
  const tones = {
    muted: 'bg-muted text-secondary',
    accent: 'bg-accent-soft text-accent',
    success: 'bg-success-soft text-success',
    danger: 'bg-danger-soft text-danger',
  } as const
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-tag px-2 py-0.5 text-xs font-medium',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  wide,
  size,
  bodyRef,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
  /** 覆盖默认宽度：md 窄、lg 常规表单、xl 复杂配置 */
  size?: 'md' | 'lg' | 'xl'
  /** 弹窗正文滚动容器：表单用它定位第一个出错字段 */
  bodyRef?: RefObject<HTMLDivElement>
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const { t } = useTranslation()

  if (!open) return null
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="absolute inset-0 bg-overlay"
        onClick={onClose}
        aria-hidden
      />
      <div
        className={cn(
          'zb-card relative flex max-h-[88dvh] w-full flex-col overflow-hidden p-0',
          size === 'xl'
            ? 'max-w-4xl'
            : size === 'lg'
              ? 'max-w-2xl'
              : size === 'md'
                ? 'max-w-md'
                : wide
                  ? 'max-w-2xl'
                  : 'max-w-md',
        )}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-base">{title}</h2>
          <button
            onClick={onClose}
            className="rounded-button p-1 text-tertiary transition-colors hover:bg-muted hover:text-content"
            aria-label={t('common.close')}
          >
            <X size={18} strokeWidth={1.5} />
          </button>
        </div>
        <div ref={bodyRef} className="overflow-x-hidden overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * 操作确认：统一说明影响与可恢复性。
 * tone=danger 用于不可恢复或有数据丢失风险的操作，默认 tone 用于可撤回的归档/作废类操作。
 * requireText 用于高破坏性操作，输入内容与 expected 完全一致才放行。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  busy,
  error,
  requireText,
  tone = 'danger',
  onConfirm,
  onClose,
}: {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel: string
  busy?: boolean
  error?: string | null
  requireText?: { label: string; hint?: string; expected: string }
  tone?: 'default' | 'danger'
  onConfirm: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [typed, setTyped] = useState('')

  useEffect(() => {
    if (open) setTyped('')
  }, [open])

  const blocked = requireText ? typed.trim() !== requireText.expected : false

  return (
    <Modal
      open={open}
      title={title}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={busy || blocked}
          >
            {busy ? t('common.processing') : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div
          className={cn(
            'flex gap-2.5 rounded-card border px-3 py-2.5',
            tone === 'danger' ? 'border-danger/30 bg-danger-soft' : 'border-line bg-muted',
          )}
        >
          {tone === 'danger' ? (
            <AlertTriangle
              size={16}
              strokeWidth={1.6}
              className="mt-0.5 shrink-0 text-danger"
            />
          ) : (
            <Info size={16} strokeWidth={1.6} className="mt-0.5 shrink-0 text-secondary" />
          )}
          <div className="flex flex-col gap-1.5 text-[13px] leading-relaxed text-content">
            {description}
          </div>
        </div>
        {requireText ? (
          <Field label={requireText.label} hint={requireText.hint} required>
            <Input
              value={typed}
              placeholder={requireText.expected}
              autoFocus
              onChange={(e) => setTyped(e.target.value)}
            />
          </Field>
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
      </div>
    </Modal>
  )
}

export function EmptyState({
  icon,
  text,
  action,
}: {
  icon: ReactNode
  text: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-card border border-dashed border-line px-6 py-12 text-center">
      <div className="text-tertiary">{icon}</div>
      <p className="max-w-sm text-sm text-secondary">{text}</p>
      {action}
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent',
        className,
      )}
      aria-hidden
    />
  )
}
