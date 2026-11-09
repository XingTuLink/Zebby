import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, FolderTree, Upload } from 'lucide-react'
import { PPTX_MIME, XLSX_MIME, type RoomDocDto, type RoomDocSheetPreview, type VectorIndexStatusDto } from '@zebby/shared'
import { api } from '../../lib/api.js'
import { downloadUrl } from '../../lib/download.js'
import { isTauriRuntime } from '../../lib/tauri.js'
import { Markdown } from '../../components/Markdown.js'
import { Badge, Button, Modal } from '../../components/ui.js'
import { FileExplorer } from './FileExplorer.js'

/** 原文预览内容（由页面取回后传入） */
export interface DocPreview {
  title: string
  text: string
  mime: string
  /** XLSX 预览：服务端解析后的受限行列 */
  sheets?: RoomDocSheetPreview['sheets']
  sheetsTruncated?: boolean
}

export interface WorkspacePanelProps {
  roomId: string
  docs: RoomDocDto[]
  /** 仅登录账号可上传 */
  canUpload: boolean
  /** 目录树写入权限：仅登录账号 */
  canEditFiles: boolean
  /** 仅房主可置顶与删除 */
  canManage: boolean
  uploading: boolean
  preview: DocPreview | null
  onUpload: (file: File) => void
  onTogglePin: (doc: RoomDocDto) => void
  onDelete: (doc: RoomDocDto) => void
  onView: (doc: RoomDocDto) => void
  onClosePreview: () => void
  /** 下载等页面级错误交给房间统一提示 */
  onError?: (key: string) => void
  /** 语义索引进度；未配置 embedding 时为 null */
  vectorIndex?: VectorIndexStatusDto | null
  onRebuildIndex?: () => void
  rebuildingIndex?: boolean
  /** 真人指令写作入口：仅会议模式且存在写作席位时传入 */
  onAiWrite?: () => void
  /** 手写文本补充：提交给后端存为 text/plain 工作区文档 */
  onSubmitText?: (title: string, text: string) => Promise<void>
  textBusy?: boolean
}

/** 文档类型 → 扩展名：列表与下载都带后缀，下载后不会变成无类型文件 */
const DOC_EXT: Record<string, string> = {
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/html': 'html',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  [XLSX_MIME]: 'xlsx',
  [PPTX_MIME]: 'pptx',
}

/** 工作区展示文件名：标题缺扩展名时按 mime 补上 */
export function roomDocFileName(doc: Pick<RoomDocDto, 'title' | 'mime'>): string {
  const ext = DOC_EXT[doc.mime]
  if (!ext || new RegExp(`\\.${ext}$`, 'i').test(doc.title)) return doc.title
  return `${doc.title}.${ext}`
}

/** 房间工作区面板：背景文件列表与上传/置顶/删除/看原文入口 */
export function WorkspacePanel({
  roomId,
  docs,
  canUpload,
  canEditFiles,
  canManage,
  uploading,
  preview,
  onUpload,
  onTogglePin,
  onDelete,
  onView,
  onClosePreview,
  onError,
  vectorIndex,
  onRebuildIndex,
  rebuildingIndex,
  onAiWrite,
  onSubmitText,
  textBusy,
}: WorkspacePanelProps) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<'docs' | 'files'>('docs')
  const fileRef = useRef<HTMLInputElement>(null)
  const [textTitle, setTextTitle] = useState('')
  const [textContent, setTextContent] = useState('')

  const resetText = () => {
    setTextTitle('')
    setTextContent('')
  }
  const submitText = async () => {
    if (!onSubmitText || !textTitle.trim() || !textContent.trim()) return
    await onSubmitText(textTitle.trim(), textContent.trim())
    resetText()
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3 border-b border-line pb-1.5">
        <TabButton active={tab === 'docs'} onClick={() => setTab('docs')}>
          <FileText size={13} strokeWidth={1.5} />
          {t('rooms.workspaceTabDocs')}
        </TabButton>
        <TabButton active={tab === 'files'} onClick={() => setTab('files')}>
          <FolderTree size={13} strokeWidth={1.5} />
          {t('rooms.workspaceTabFiles')}
        </TabButton>
      </div>

      {tab === 'files' ? (
        <FileExplorer roomId={roomId} canEdit={canEditFiles} />
      ) : (
        <>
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
          {/* 手写文本补充 —— 直接内联在上传按钮上方 */}
          {onSubmitText ? (
            <div className="flex flex-col gap-1.5 rounded-card border border-line bg-surface px-3 py-2">
              <input
                type="text"
                value={textTitle}
                onChange={(e) => setTextTitle(e.target.value)}
                maxLength={200}
                placeholder={t('rooms.textTitlePlaceholder')}
                className="rounded-card border border-line bg-surface px-2 py-1 text-xs text-content placeholder:text-tertiary focus:border-accent focus:outline-none"
              />
              <textarea
                value={textContent}
                onChange={(e) => setTextContent(e.target.value)}
                maxLength={50_000}
                rows={4}
                placeholder={t('rooms.textContentPlaceholder')}
                className="resize-none rounded-card border border-line bg-surface px-2 py-1 text-xs text-content placeholder:text-tertiary focus:border-accent focus:outline-none"
              />
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-tertiary">
                  {textContent.length} / 50000
                </span>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    className="!px-2 py-0.5 text-[11px]"
                    onClick={resetText}
                    disabled={textBusy || (!textTitle && !textContent)}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    className="!px-2 py-0.5 text-[11px]"
                    onClick={() => void submitText()}
                    disabled={textBusy || !textTitle.trim() || !textContent.trim()}
                  >
                    {textBusy ? t('common.saving') : t('common.save')}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,.markdown,.csv,.pdf,.docx,.xlsx,text/plain,text/markdown,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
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
          {t('rooms.aiWrite')}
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
              <span className="min-w-0 flex-1 break-words">{roomDocFileName(doc)}</span>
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
                download={roomDocFileName(doc)}
                onClick={async (e) => {
                  if (!isTauriRuntime()) return
                  e.preventDefault()
                  try {
                    await downloadUrl(api.roomDocDownloadUrl(doc.roomId, doc.id), roomDocFileName(doc))
                  } catch (err) {
                    console.error('[workspace] download failed', err)
                    onError?.('rooms.workspaceDownloadFailed')
                  }
                }}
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
        {preview?.mime === XLSX_MIME ? (
          <SheetPreview
            sheets={preview.sheets ?? []}
            truncated={preview.sheetsTruncated ?? false}
          />
        ) : preview?.mime === 'text/html' ? (
          <iframe
            // 生成内容不可信：只授予脚本权限、不授予同源，脚本无法触碰应用存储与接口
            sandbox="allow-scripts"
            srcDoc={withPreviewCsp(preview.text)}
            title={preview.title}
            className="h-[70vh] w-full rounded-card border border-line bg-white"
          />
        ) : preview?.mime === 'text/markdown' ? (
          <div className="max-h-[70vh] overflow-y-auto pr-1">
            <Markdown text={preview.text} />
          </div>
        ) : preview?.mime === 'text/csv' ? (
          <CsvTable text={preview.text} />
        ) : (
          <pre className="max-h-[70vh] overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-content">
            {preview?.text}
          </pre>
        )}
      </Modal>
        </>
      )}
    </div>
  )
}

/** 面板内页签：资料（文档）与文件（目录树） */
function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1 border-b-2 pb-1 text-[11px] transition-colors ${
        active
          ? 'border-accent font-medium text-content'
          : 'border-transparent text-tertiary hover:text-content'
      }`}
    >
      {children}
    </button>
  )
}

/** 预览 HTML 时禁止一切外部请求，只允许内联样式与脚本：与自包含产物约定一致 */
const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:"

/** 把预览 CSP 插到文档最前面，避免脚本先于策略执行 */
function withPreviewCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`
  const head = /<head[^>]*>/i.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return `${html.slice(0, at)}${meta}${html.slice(at)}`
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (tag) => `${tag}<head>${meta}</head>`)
  }
  return `${meta}${html}`
}

/** XLSX 预览：按工作表分节渲染，行列已由服务端限制 */
function SheetPreview({
  sheets,
  truncated,
}: {
  sheets: RoomDocSheetPreview['sheets']
  truncated: boolean
}) {
  const { t } = useTranslation()
  if (sheets.length === 0) {
    return <p className="py-4 text-center text-xs text-tertiary">{t('rooms.workspaceSheetEmpty')}</p>
  }
  return (
    <div className="flex max-h-[70vh] flex-col gap-3 overflow-auto pr-1">
      {sheets.map((sheet) => (
        <section key={sheet.name} className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium text-secondary">{sheet.name}</h4>
          {sheet.rows.length === 0 ? (
            <p className="px-2 py-2 text-xs text-tertiary">{t('rooms.workspaceSheetEmpty')}</p>
          ) : (
            <div className="overflow-auto rounded-card border border-line">
              <table className="w-full border-collapse text-xs">
                <tbody>
                  {sheet.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.map((cell, colIndex) => (
                        <td
                          key={colIndex}
                          className="whitespace-nowrap border-b border-line px-2 py-1 align-top text-content"
                        >
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
      {truncated ? (
        <p className="text-[11px] text-tertiary">{t('rooms.workspaceSheetTruncated')}</p>
      ) : null}
    </div>
  )
}

/** CSV 预览：首行当表头，最多渲染 500 行，超出部分仍可下载查看 */
const CSV_PREVIEW_ROWS = 500

function CsvTable({ text }: { text: string }) {
  const rows = parseCsv(text).slice(0, CSV_PREVIEW_ROWS)
  const [header, ...body] = rows
  if (!header) {
    return <p className="py-4 text-center text-xs text-tertiary">{text.trim()}</p>
  }
  return (
    <div className="max-h-[70vh] overflow-auto rounded-card border border-line">
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 bg-muted">
          <tr>
            {header.map((cell, index) => (
              <th
                key={index}
                className="border-b border-line px-2 py-1.5 text-left font-medium text-secondary"
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {header.map((_, colIndex) => (
                <td
                  key={colIndex}
                  className="border-b border-line px-2 py-1.5 align-top text-content"
                >
                  {row[colIndex] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** 极简 CSV 解析：支持引号包裹、双引号转义与 CRLF；忽略纯空行 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!
    if (quoted) {
      if (char !== '"') {
        cell += char
      } else if (text[i + 1] === '"') {
        cell += '"'
        i += 1
      } else {
        quoted = false
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (char !== '\r') {
      cell += char
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((line) => line.some((item) => item.trim().length > 0))
}

/** 字节数展示：不足 1KB 显示原值 */
function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
}
