import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Folder, HardDrive, Loader2 } from 'lucide-react'
import type { DirEntry, DirListing } from '@zebby/shared'
import { ApiError, api } from '../lib/api.js'
import { Button, Modal } from './ui.js'

export interface DirectoryPickerProps {
  open: boolean
  /** 打开时优先定位到的目录（通常是当前已绑定目录） */
  initialPath?: string
  onClose: () => void
  onPick: (path: string) => void
}

/**
 * 服务器目录选择器：逐级浏览文件夹，点“选择此目录”即可绑定。
 * 网页端无法拿到用户本机绝对路径，因此由服务端列出其所在机器的目录。
 */
export function DirectoryPicker({ open, initialPath, onClose, onPick }: DirectoryPickerProps) {
  const { t } = useTranslation()
  const [listing, setListing] = useState<DirListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (target?: string) => {
      setLoading(true)
      setError(null)
      try {
        setListing(await api.listHostDirs(target))
      } catch (err) {
        if (err instanceof ApiError) {
          const first = Array.isArray(err.detail) ? err.detail[0] : undefined
          const message =
            first && typeof first === 'object' && 'message' in first
              ? (first as { message?: unknown }).message
              : undefined
          setError(typeof message === 'string' ? message : t('rooms.dirPickerFailed'))
        } else {
          setError(t('rooms.dirPickerFailed'))
        }
      } finally {
        setLoading(false)
      }
    },
    [t],
  )

  useEffect(() => {
    if (!open) return
    setListing(null)
    void load(initialPath?.trim() ?? '')
  }, [open, initialPath, load])

  const currentPath = listing?.path ?? ''
  const canPick = currentPath.length > 0

  const row = (entry: DirEntry, icon: 'drive' | 'folder') => (
    <button
      key={entry.path}
      type="button"
      onClick={() => void load(entry.path)}
      className="flex w-full items-center gap-2 rounded-button px-2 py-1.5 text-left text-xs text-secondary transition-colors hover:bg-muted"
      title={entry.path}
    >
      {icon === 'drive' ? (
        <HardDrive size={14} strokeWidth={1.5} className="shrink-0 text-tertiary" />
      ) : (
        <Folder size={14} strokeWidth={1.5} className="shrink-0 text-accent" />
      )}
      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
    </button>
  )

  return (
    <Modal
      open={open}
      title={t('rooms.dirPickerTitle')}
      onClose={onClose}
      wide
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!canPick || loading} onClick={() => onPick(currentPath)}>
            {t('rooms.dirPickerPick')}
          </Button>
        </div>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <p className="text-[11px] leading-4 text-tertiary">{t('rooms.dirPickerHint')}</p>

        <div className="flex items-center gap-1.5 rounded-button border border-line bg-surface px-1.5 py-1">
          <button
            type="button"
            disabled={!listing?.parent || loading}
            onClick={() => listing?.parent && void load(listing.parent)}
            title={t('rooms.dirPickerUp')}
            className="rounded p-1 text-tertiary hover:bg-muted hover:text-content disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUp size={13} strokeWidth={1.5} />
          </button>
          <span className="min-w-0 flex-1 truncate text-[11px] text-secondary" title={currentPath}>
            {currentPath || t('rooms.dirPickerRoots')}
          </span>
          {loading ? <Loader2 size={13} className="animate-spin text-tertiary" /> : null}
        </div>

        {error ? (
          <p className="rounded-card border border-danger/40 bg-danger/10 px-2 py-1 text-[11px] text-danger">
            {error}
          </p>
        ) : null}

        <div className="min-h-[220px] max-h-[46vh] overflow-y-auto rounded-card border border-line py-1">
          {listing && listing.path === ''
            ? listing.suggestions.map((entry) => row(entry, 'drive'))
            : (listing?.entries ?? []).map((entry) => row(entry, 'folder'))}

          {listing && listing.path !== '' && listing.entries.length === 0 && !loading ? (
            <p className="px-2 py-4 text-center text-xs text-tertiary">
              {t('rooms.dirPickerEmpty')}
            </p>
          ) : null}

          {listing?.truncated ? (
            <p className="px-2 py-1 text-[10px] text-tertiary">
              {t('rooms.dirPickerTruncated', { count: 300 })}
            </p>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
