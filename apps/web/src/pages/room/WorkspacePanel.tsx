import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, Upload } from 'lucide-react'
import type { RoomDocDto, VectorIndexStatusDto } from '@zebby/shared'
import { api } from '../../lib/api.js'
import { Markdown } from '../../components/Markdown.js'
import { Badge, Button, Modal } from '../../components/ui.js'

/** 原文预览内容（由页面取回后传入） */
export interface DocPreview {
  title: string
  text: string
  mime: string
}

export interface WorkspacePanelProps {
  docs: RoomDocDto[]
  /** 仅登录账号可上传 */
  canUpload: boolean
  /** 仅房主可置顶与删除 */
  canManage: boolean
  uploading: boolean
  preview: DocPreview | null
  onUpload: (file: File) => void
  onTogglePin: (doc: RoomDocDto) => void
  onDelete: (doc: RoomDocDto) => void
  onView: (doc: RoomDocDto) => void
  onClosePreview: () => void
  /** 语义索引进度；未配置 embedding 时为 null */
  vectorIndex?: VectorIndexStatusDto | null
  onRebuildIndex?: () => void
  rebuildingIndex?: boolean
  /** 真人指令写作入口：仅会议模式且存在写作席位时传入 */
  onAiWrite?: () => void
}

/** 房间工作区面板：背景文件列表与上传/置顶/删除/看原文入口 */
export function WorkspacePanel({
  docs,
  canUpload,
  canManage,
  uploading,
  preview,
  onUpload,
  onTogglePin,
  onDelete,
  onView,
  onClosePreview,
  vectorIndex,
  onRebuildIndex,
  rebuildingIndex,
  onAiWrite,
}: WorkspacePanelProps) {
  const { t } = useTranslation()
  const fileRef = useRef<HTMLInputElement>(null)

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] leading-4 text-tertiary">{t('rooms.workspaceHint')}</p>

      {vectorIndex?.modelName ? (
        <div className="flex flex-col gap-1 rounded-card border border-line bg-surface px-3 py-2 text-[11px] leading-4 text-tertiary">
          <span className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">
              {t('rooms.vectorIndexLabel')} · {vectorIndex.modelName}
            </span>
            {canManage && onRebuildIndex ? (
              <Button
                variant="ghost"
                className="!px-2 py-0.5 text-[11px]"
                disabled={rebuildingIndex || vectorIndex.indexing}
                onClick={onRebuildIndex}
              >
                {rebuildingIndex ? t('rooms.vectorIndexRebuilding') : t('rooms.vectorIndexRebuild')}
              </Button>
            ) : null}
          </span>
          <span>
            {vectorIndex.indexing
              ? t('rooms.vectorIndexing')
              : vectorIndex.queued
                ? t('rooms.vectorIndexQueued')
                : t('rooms.vectorIndexProgress', {
                    indexed: vectorIndex.indexed,
                    pending: vectorIndex.pending,
                  })}
          </span>
          {vectorIndex.lastError ? (
            <span className="text-danger">
              {t('rooms.vectorIndexFailed', { message: vectorIndex.lastError })}
            </span>
          ) : null}
        </div>
      ) : null}

      {canUpload ? (
        <>
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,.markdown,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) onUpload(file)
            }}
          />
          <Button
            variant="secondary"
            className="py-1.5 text-xs"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            <Upload size={14} strokeWidth={1.5} />
            {uploading ? t('rooms.workspaceUploading') : t('rooms.workspaceUpload')}
          </Button>
        </>
      ) : (
        <p className="text-[11px] leading-4 text-tertiary">{t('rooms.workspaceReadOnly')}</p>
      )}

      {onAiWrite ? (
        <Button variant="secondary" className="py-1.5 text-xs" onClick={onAiWrite}>
          <FileText size={14} strokeWidth={1.5} />
          {t('workspace.aiWrite')}
        </Button>
      ) : null}

      {docs.length === 0 ? (
        <p className="py-4 text-center text-xs text-tertiary">{t('rooms.workspaceEmpty')}</p>
      ) : (
        docs.map((doc) => (
          <div
            key={doc.id}
            className="flex flex-col gap-1.5 rounded-card border border-line bg-surface px-3 py-2 text-sm"
          >
            <div className="flex items-start gap-2">
              <FileText size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-tertiary" />
              <span className="min-w-0 flex-1 break-words">{doc.title}</span>
              {doc.pinned ? <Badge tone="accent">{t('rooms.workspacePinned')}</Badge> : null}
              {doc.status === 'failed' ? (
                <Badge tone="danger">{t('rooms.workspaceFailed')}</Badge>
              ) : null}
            </div>
            <span className="text-[11px] text-tertiary">
              {doc.uploaderName} · {formatSize(doc.size)}
            </span>
            <span className="flex flex-wrap items-center gap-1">
              <Button variant="ghost" className="!px-2 py-1 text-xs" onClick={() => onView(doc)}>
                {t('rooms.workspaceView')}
              </Button>
              <a
                href={api.roomDocDownloadUrl(doc.roomId, doc.id)}
                download={doc.title}
                className="inline-flex items-center justify-center rounded-button px-2 py-1 text-xs font-medium text-secondary transition-colors hover:bg-muted hover:text-content"
              >
                {t('rooms.workspaceDownload')}
              </a>
              {canManage ? (
                <>
                  <Button
                    variant="ghost"
                    className="!px-2 py-1 text-xs"
                    onClick={() => onTogglePin(doc)}
                  >
                    {doc.pinned ? t('rooms.workspaceUnpin') : t('rooms.workspacePin')}
                  </Button>
                  <Button
                    variant="ghost"
                    className="!px-2 py-1 text-xs"
                    onClick={() => onDelete(doc)}
                  >
                    {t('rooms.workspaceDelete')}
                  </Button>
                </>
              ) : null}
            </span>
          </div>
        ))
      )}

      <Modal open={preview !== null} title={preview?.title ?? ''} onClose={onClosePreview} wide>
        {preview?.mime === 'text/markdown' ? (
          <div className="max-h-[70vh] overflow-y-auto pr-1">
            <Markdown text={preview.text} />
          </div>
        ) : (
          <pre className="max-h-[70vh] overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-content">
            {preview?.text}
          </pre>
        )}
      </Modal>
    </div>
  )
}

/** 字节数展示：不足 1KB 显示原值 */
function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
}
