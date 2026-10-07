import { useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { api } from '../lib/api.js'
import { cropAvatar } from '../lib/image.js'
import { useTranslation } from 'react-i18next'
import { cn } from './ui.js'

/* ---------------------------- 默认斑马头像系列 ---------------------------- */

export const DEFAULT_AVATAR_KEYS = [
  'zebra-1',
  'zebra-2',
  'zebra-3',
  'zebra-4',
  'zebra-5',
  'zebra-6',
] as const

const ZEBRA_BG: Record<string, string> = {
  'zebra-1': 'var(--zebby-bg-1)',
  'zebra-2': 'var(--zebby-bg-2)',
  'zebra-3': 'var(--zebby-bg-3)',
  'zebra-4': 'var(--zebby-bg-4)',
  'zebra-5': 'var(--zebby-bg-5)',
  'zebra-6': 'var(--zebby-bg-6)',
}

function ZebraFace({ bg }: { bg: string }) {
  return (
    <svg viewBox="0 0 64 64" className="h-full w-full" aria-hidden>
      <rect width="64" height="64" rx="14" fill={bg} />
      {/* 耳朵 */}
      <path d="M17 23c-3-7-1-11 2-12 4 2 5 6 4 11z" fill="var(--zebby-ink)" />
      <path d="M47 23c3-7 1-11-2-12-4 2-5 6-4 11z" fill="var(--zebby-ink)" />
      {/* 脸 */}
      <ellipse cx="32" cy="37" rx="17" ry="19" fill="var(--zebby-paper)" />
      {/* 条纹 */}
      <path
        d="M21 24c7 3 7 9 0 13"
        fill="none"
        stroke="var(--zebby-ink)"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
      <path
        d="M43 24c-7 3-7 9 0 13"
        fill="none"
        stroke="var(--zebby-ink)"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
      <path
        d="M16 41c10 6 22 6 32 0"
        fill="none"
        stroke="var(--zebby-ink)"
        strokeWidth="3"
        strokeLinecap="round"
        opacity="0.85"
      />
      {/* 眼睛 */}
      <circle cx="25.5" cy="35" r="2.3" fill="var(--zebby-ink)" />
      <circle cx="38.5" cy="35" r="2.3" fill="var(--zebby-ink)" />
      {/* 鼻吻 */}
      <ellipse cx="32" cy="48.5" rx="6.5" ry="4.6" fill={bg} />
      <circle cx="29.6" cy="48" r="1" fill="var(--zebby-ink)" />
      <circle cx="34.4" cy="48" r="1" fill="var(--zebby-ink)" />
    </svg>
  )
}

/** 统一头像渲染：default:<key> 走内置斑马集，asset:<id> 走资源接口 */
export function Avatar({
  avatarRef,
  size = 40,
  className,
}: {
  avatarRef: string | null | undefined
  size?: number
  className?: string
}) {
  const key = avatarRef?.startsWith('default:')
    ? avatarRef.slice('default:'.length)
    : null
  const assetId = avatarRef?.startsWith('asset:')
    ? avatarRef.slice('asset:'.length)
    : null
  const bg = key ? ZEBRA_BG[key] : undefined

  return (
    <div
      className={cn(
        'overflow-hidden rounded-card bg-muted',
        className,
      )}
      style={{ width: size, height: size }}
    >
      {assetId ? (
        <img
          src={`/api/assets/${assetId}`}
          width={size}
          height={size}
          alt=""
          className="h-full w-full object-cover"
          loading="lazy"
        />
      ) : (
        <ZebraFace bg={bg ?? ZEBRA_BG['zebra-1']!} />
      )}
    </div>
  )
}

/* ------------------------------ 头像选择器 ------------------------------ */

export function AvatarPicker({
  value,
  onChange,
  onError,
}: {
  value: string | null
  onChange: (next: { kind: 'default' | 'upload'; ref: string }) => void
  onError: (messageKey: string) => void
}) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      const blob = await cropAvatar(file)
      const asset = await api.uploadAvatar(blob)
      onChange({ kind: 'upload', ref: `asset:${asset.id}` })
    } catch (err) {
      const key =
        typeof err === 'object' && err && 'messageKey' in err
          ? String((err as { messageKey: unknown }).messageKey)
          : 'error.generic'
      onError(key)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2.5">
        {DEFAULT_AVATAR_KEYS.map((key) => {
          const ref = `default:${key}`
          const selected = value === ref
          return (
            <button
              key={key}
              type="button"
              onClick={() => onChange({ kind: 'default', ref })}
              aria-pressed={selected}
              className={cn(
                'h-14 w-14 rounded-card p-0.5 transition-shadow duration-[180ms]',
                selected
                  ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface'
                  : 'ring-1 ring-line hover:ring-tertiary',
              )}
            >
              <ZebraFace bg={ZEBRA_BG[key]!} />
            </button>
          )
        })}
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="flex h-14 w-14 flex-col items-center justify-center gap-0.5 rounded-card border border-dashed border-line text-tertiary transition-colors hover:border-accent hover:text-accent disabled:opacity-60"
        >
          {busy ? (
            <span className="text-[10px]">{t('profile.uploading')}</span>
          ) : (
            <>
              <ImagePlus size={18} strokeWidth={1.5} />
              <span className="text-[10px]">{t('profile.upload')}</span>
            </>
          )}
        </button>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={handleFile}
      />
      <p className="text-xs text-tertiary">{t('profile.uploadHint')}</p>
    </div>
  )
}
