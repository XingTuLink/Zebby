import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, File as FileIcon, FileImage, FileText, FileVideo, Loader2 } from 'lucide-react'
import { inferArtifactKind, type ArtifactRef } from '@zebby/shared'
import { Modal } from '../ui.js'
import { api } from '../../lib/api.js'
import { downloadUrl } from '../../lib/download.js'
import { openExternal } from '../../lib/external.js'
import { CodeBlock } from './CodeBlock.js'
import { extOf } from './code-lang.js'

function formatBytes(bytes: number): string {
  if (bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 产物卡：类型图标 + 文件名 + 路径/大小，点击预览，右侧可下载 */
export function ArtifactCard({ roomId, artifact }: { roomId: string; artifact: ArtifactRef }) {
  const { t } = useTranslation()
  const kind = artifact.kind ?? inferArtifactKind(artifact.name, artifact.mime)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [videoOpen, setVideoOpen] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const isVideo = artifact.mime.startsWith('video/')

  async function handleDownload() {
    try {
      await downloadUrl(api.roomFileDownloadUrl(roomId, artifact.path), artifact.name)
    } catch {
      setUnavailable(true)
    }
  }

  async function handleOpen() {
    if (busy) return
    // PDF 不做内嵌阅读器：桌面交给系统程序，浏览器新标签打开
    if (kind === 'pdf') {
      void openExternal(api.roomFileDownloadUrl(roomId, artifact.path, true))
      return
    }
    // 视频在卡内展开播放器；其余未知类型交给浏览器下载
    if (isVideo) {
      setVideoFailed(false)
      setVideoOpen((v) => !v)
      return
    }
    if (kind === 'other') {
      await handleDownload()
      return
    }
    if (kind === 'image') {
      setOpen(true)
      return
    }
    setBusy(true)
    try {
      const result = await api.readRoomFileText(roomId, artifact.path)
      setText(result.text)
      setOpen(true)
    } catch {
      setUnavailable(true)
    } finally {
      setBusy(false)
    }
  }

  const meta = [artifact.path, formatBytes(artifact.size)].filter(Boolean).join(' · ')

  return (
    <>
      <div
        className="flex min-w-0 items-center gap-2 rounded-card border border-line bg-surface px-2.5 py-2"
      >
        <span className="shrink-0 text-tertiary">
          {kind === 'image' ? (
            <FileImage size={16} strokeWidth={1.6} />
          ) : isVideo ? (
            <FileVideo size={16} strokeWidth={1.6} />
          ) : kind === 'text' ? (
            <FileText size={16} strokeWidth={1.6} />
          ) : (
            <FileIcon size={16} strokeWidth={1.6} />
          )}
        </span>
        <button
          type="button"
          onClick={() => void handleOpen()}
          className="min-w-0 flex-1 cursor-pointer text-left"
          aria-label={t('richText.preview')}
        >
          <div className="truncate text-[12.5px] text-content">{artifact.name}</div>
          <div className="truncate text-[11px] text-tertiary">
            {unavailable ? (
              <span className="text-danger">{t('richText.fileUnavailable')}</span>
            ) : (
              meta
            )}
          </div>
        </button>
        <button
          type="button"
          onClick={() => void handleDownload()}
          title={t('richText.download')}
          aria-label={t('richText.download')}
          className="shrink-0 rounded-tag p-1 text-tertiary transition-colors hover:bg-muted hover:text-accent"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
        </button>
      </div>

      {isVideo && videoOpen ? (
        videoFailed ? (
          <div className="mt-2 rounded-tag border border-line px-2.5 py-1.5 text-[11px] text-danger">
            {t('richText.videoUnavailable')}
          </div>
        ) : (
          <video
            src={api.roomFileDownloadUrl(roomId, artifact.path, true)}
            controls
            playsInline
            preload="metadata"
            aria-label={artifact.name}
            onError={() => setVideoFailed(true)}
            className="mt-2 max-h-[320px] w-full rounded-card"
          />
        )
      ) : null}

      <Modal open={open} title={artifact.name} onClose={() => setOpen(false)} wide>
        {kind === 'image' ? (
          <img
            src={api.roomFileDownloadUrl(roomId, artifact.path, true)}
            alt={artifact.name}
            className="max-h-[70vh] w-full object-contain"
          />
        ) : (
          <div className="max-h-[62vh] overflow-auto">
            <CodeBlock code={text ?? ''} language={extOf(artifact.name)} />
          </div>
        )}
      </Modal>
    </>
  )
}
