import { useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { api } from '../lib/api.js'
import { cropAvatar } from '../lib/image.js'
import { useTranslation } from 'react-i18next'
import { cn } from './ui.js'
import zebra1 from '../assets/avatars/zebra-1.webp'
import zebra2 from '../assets/avatars/zebra-2.webp'
import zebra3 from '../assets/avatars/zebra-3.webp'
import zebra4 from '../assets/avatars/zebra-4.webp'
import zebra5 from '../assets/avatars/zebra-5.webp'
import zebra6 from '../assets/avatars/zebra-6.webp'
import zebra7 from '../assets/avatars/zebra-7.webp'
import zebra8 from '../assets/avatars/zebra-8.webp'
import zebra9 from '../assets/avatars/zebra-9.webp'
import zebra10 from '../assets/avatars/zebra-10.webp'
import zebra11 from '../assets/avatars/zebra-11.webp'
import zebra12 from '../assets/avatars/zebra-12.webp'
import zebra13 from '../assets/avatars/zebra-13.webp'
import zebra14 from '../assets/avatars/zebra-14.webp'
import zebra15 from '../assets/avatars/zebra-15.webp'
import zebra16 from '../assets/avatars/zebra-16.webp'
import zebra17 from '../assets/avatars/zebra-17.webp'
import zebra18 from '../assets/avatars/zebra-18.webp'

/* ----------------------- 默认头像集 ----------------------- */

/** key → 资源地址；avatarRef 约定 default:<key> */
const DEFAULT_AVATARS: Record<string, string> = {
  'zebra-1': zebra1,
  'zebra-2': zebra2,
  'zebra-3': zebra3,
  'zebra-4': zebra4,
  'zebra-5': zebra5,
  'zebra-6': zebra6,
  'zebra-7': zebra7,
  'zebra-8': zebra8,
  'zebra-9': zebra9,
  'zebra-10': zebra10,
  'zebra-11': zebra11,
  'zebra-12': zebra12,
  'zebra-13': zebra13,
  'zebra-14': zebra14,
  'zebra-15': zebra15,
  'zebra-16': zebra16,
  'zebra-17': zebra17,
  'zebra-18': zebra18,
}

export const DEFAULT_AVATAR_KEYS = Object.keys(DEFAULT_AVATARS)

/** 统一头像渲染：default:<key> 走内置默认集，asset:<id> 走资源接口 */
export function Avatar({
  avatarRef,
  size = 40,
  className,
}: {
  avatarRef: string | null | undefined
  size?: number
  className?: string
}) {
  const assetId = avatarRef?.startsWith('asset:')
    ? avatarRef.slice('asset:'.length)
    : null
  const defaultKey = avatarRef?.startsWith('default:')
    ? avatarRef.slice('default:'.length)
    : null
  const src = assetId
    ? `/api/assets/${assetId}`
    : DEFAULT_AVATARS[defaultKey ?? ''] ?? zebra1

  return (
    <div
      className={cn('overflow-hidden rounded-card bg-muted', className)}
      style={{ width: size, height: size }}
    >
      <img
        src={src}
        width={size}
        height={size}
        alt=""
        className="h-full w-full object-cover"
        loading="lazy"
      />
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
                'h-14 w-14 overflow-hidden rounded-card p-0.5 transition-shadow duration-[180ms]',
                selected
                  ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface'
                  : 'ring-1 ring-line hover:ring-tertiary',
              )}
            >
              <img
                src={DEFAULT_AVATARS[key]}
                alt=""
                className="h-full w-full rounded-[7px] object-cover"
              />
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
