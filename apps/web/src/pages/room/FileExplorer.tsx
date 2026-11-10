import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  File as FileIcon,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import CodeMirror from '@uiw/react-codemirror'
import {
  EXPLORER_MAX_ENTRIES,
  EXPLORER_TEXT_MAX_BYTES,
  type ExplorerEntry,
} from '@zebby/shared'
import { extensionsForFile, extOf } from '../../components/richtext/code-lang.js'
import { Markdown } from '../../components/Markdown.js'
import { ApiError, api } from '../../lib/api.js'
import { downloadUrl } from '../../lib/download.js'
import { isTauriRuntime } from '../../lib/tauri.js'
import { useIsDarkMode } from '../../lib/theme.js'
import { Button, ConfirmDialog, Modal } from '../../components/ui.js'

/** 可在线编辑的文本后缀；其余类型走下载 */
const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonc', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'py', 'html', 'htm', 'css', 'scss', 'less', 'yaml', 'yml', 'toml', 'ini', 'cfg',
  'conf', 'sh', 'bash', 'ps1', 'bat', 'cmd', 'sql', 'xml', 'svg', 'csv', 'log',
  'java', 'c', 'h', 'cpp', 'hpp', 'go', 'rs', 'rb', 'php', 'kt', 'swift', 'lua',
  'vue', 'svelte', 'gitignore', 'env',
])
const TEXT_MAX_BYTES = 1024 * 1024
const ROW_INDENT = 12

/** 双击预览支持的常规格式：图片、音视频、PDF 与文本；其余显示「不支持」 */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg'])
const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv', 'ogg', 'm4v', 'mov'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac'])

type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'markdown' | 'text'

function previewKindOf(name: string): PreviewKind | null {
  const ext = extOf(name)
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (ext === 'pdf') return 'pdf'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (isTextName(name)) return 'text'
  return null
}

function isTextName(name: string): boolean {
  return TEXT_EXTS.has(extOf(name))
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name
}

interface EditorState {
  path: string
  text: string
  size: number
}

type CreateState = { parent: string; type: 'file' | 'dir' } | null

interface MenuState {
  x: number
  y: number
  entry: ExplorerEntry | null
}

export interface FileExplorerProps {
  roomId: string
  /** 仅登录账号可写；访客只读 */
  canEdit: boolean
}

/**
 * 工作区文件浏览器：映射房间目录树，支持新建/重命名/复制粘贴/拖动移动/删除，
 * 文本文件点击即用 CodeMirror 编辑并直接保存回工作区。
 */
export function FileExplorer({ roomId, canEdit }: FileExplorerProps) {
  const { t } = useTranslation()
  const isDark = useIsDarkMode()
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [creating, setCreating] = useState<CreateState>(null)
  const [createDraft, setCreateDraft] = useState('')
  const [clipboard, setClipboard] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ExplorerEntry | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [editorText, setEditorText] = useState('')
  const [saving, setSaving] = useState(false)
  /** 双击预览：文本类需要先取回正文，其余走 inline 地址 */
  const [preview, setPreview] = useState<{ entry: ExplorerEntry; kind: PreviewKind | null } | null>(null)
  const [previewText, setPreviewText] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const createInputRef = useRef<HTMLInputElement>(null)

  const describeError = useCallback(
    (err: unknown): string => {
      if (err instanceof ApiError) {
        const first = Array.isArray(err.detail) ? err.detail[0] : undefined
        if (first && typeof first === 'object' && 'message' in first) {
          const message = (first as { message?: unknown }).message
          if (typeof message === 'string' && message.length > 0) return message
        }
        if (err.status === 413) return t('rooms.filesTooLarge')
        if (err.status === 409) return t('rooms.filesExists')
        if (err.status === 403) return t('rooms.filesReadOnly')
      }
      return t('rooms.filesOpFailed')
    },
    [t],
  )

  // 目录树统一走 react-query：workspace.updated 在 useRoomLive 里按 scope 失效
  const filesQuery = useQuery({
    queryKey: ['room-files', roomId],
    queryFn: () => api.listRoomFiles(roomId),
  })
  const tree = filesQuery.data ?? null
  const loadError = filesQuery.error ? describeError(filesQuery.error) : null

  // 菜单打开时点击任意位置即关闭
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('contextmenu', close)
    }
  }, [menu])

  useEffect(() => {
    if (renaming) renameInputRef.current?.focus()
  }, [renaming])

  useEffect(() => {
    if (creating) createInputRef.current?.focus()
  }, [creating])

  const entries = useMemo(() => tree?.entries ?? [], [tree])

  const visibleRows = useMemo(() => {
    const byParent = new Map<string, ExplorerEntry[]>()
    for (const entry of entries) {
      const key = parentOf(entry.path)
      const list = byParent.get(key)
      if (list) list.push(entry)
      else byParent.set(key, [entry])
    }
    const rows: { entry: ExplorerEntry; depth: number }[] = []
    const walk = (parent: string, depth: number) => {
      for (const entry of byParent.get(parent) ?? []) {
        rows.push({ entry, depth })
        if (entry.type === 'dir' && expanded.has(entry.path)) walk(entry.path, depth + 1)
      }
    }
    walk('', 0)
    return rows
  }, [entries, expanded])

  const run = async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
      await filesQuery.refetch()
    } catch (err) {
      setError(describeError(err))
    }
  }

  const toggleDir = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const openEditor = async (entry: ExplorerEntry) => {
    if (!canEdit) return
    if ((entry.size ?? 0) > TEXT_MAX_BYTES) {
      setError(t('rooms.filesTooLarge'))
      return
    }
    setError(null)
    try {
      const file = await api.readRoomFileText(roomId, entry.path)
      setEditor({ path: file.path, text: file.text, size: file.size })
      setEditorText(file.text)
    } catch (err) {
      setError(describeError(err))
    }
  }

  /** 双击文件：常规格式就地预览，不支持的只提示；下载仍走右键菜单 */
  const openPreview = async (entry: ExplorerEntry) => {
    const kind = previewKindOf(entry.name)
    setPreview({ entry, kind })
    setPreviewText(null)
    setPreviewError(null)
    if (!kind) return
    if (kind !== 'text' && kind !== 'markdown') return
    if ((entry.size ?? 0) > EXPLORER_TEXT_MAX_BYTES) {
      setPreviewError(t('rooms.filesPreviewTooLarge'))
      return
    }
    try {
      // 下载接口本身不要求账号，访客也能预览文本
      const res = await fetch(api.roomFileDownloadUrl(roomId, entry.path, true))
      if (!res.ok) throw new Error(`preview failed: ${res.status}`)
      setPreviewText(await res.text())
    } catch {
      setPreviewError(t('rooms.filesPreviewFailed'))
    }
  }

  /** 桌面端在系统文件资源管理器中选中该文件/目录；web 端不显示该入口 */
  const revealInExplorer = async (entry: ExplorerEntry) => {
    const root = tree?.rootPath
    if (!root) return
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('reveal_in_explorer', { path: `${root}/${entry.path}` })
    } catch (err) {
      console.error('[files] reveal failed', err)
      setError(t('rooms.filesRevealFailed'))
    }
  }

  const download = async (path: string) => {
    const url = api.roomFileDownloadUrl(roomId, path)
    if (!isTauriRuntime()) {
      window.open(url, '_blank', 'noopener')
      return
    }
    try {
      await downloadUrl(url, baseName(path))
    } catch {
      setError(t('rooms.filesDownloadFailed'))
    }
  }

  const submitCreate = async () => {
    if (!creating) return
    const name = createDraft.trim()
    if (!name) {
      setCreating(null)
      return
    }
    const path = joinPath(creating.parent, name)
    const type = creating.type
    setCreating(null)
    setCreateDraft('')
    await run(async () => {
      if (type === 'dir') await api.createRoomFileDir(roomId, { path, type: 'dir' })
      else await api.createRoomFile(roomId, { path, type: 'file' })
      setExpanded((prev) => new Set(prev).add(creating.parent))
      if (type === 'file') await openEditorByPath(path)
    })
  }

  const openEditorByPath = async (path: string) => {
    const file = await api.readRoomFileText(roomId, path)
    setEditor({ path: file.path, text: file.text, size: file.size })
    setEditorText(file.text)
  }

  const submitRename = async () => {
    const from = renaming
    if (!from) return
    const name = renameDraft.trim()
    setRenaming(null)
    if (!name || name === baseName(from)) return
    const to = joinPath(parentOf(from), name)
    await run(async () => {
      await api.renameRoomFile(roomId, { from, to })
      setSelected(to)
    })
  }

  const pasteInto = async (dir: string) => {
    if (!clipboard) return
    const name = await uniqueName(dir, baseName(clipboard))
    await run(async () => {
      await api.copyRoomFile(roomId, { from: clipboard, to: joinPath(dir, name) })
      setExpanded((prev) => new Set(prev).add(dir))
    })
  }

  const uniqueName = async (dir: string, name: string): Promise<string> => {
    const used = new Set(
      (tree?.entries ?? [])
        .filter((entry) => parentOf(entry.path) === dir)
        .map((entry) => entry.name.toLowerCase()),
    )
    if (!used.has(name.toLowerCase())) return name
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    for (let index = 1; index < 200; index += 1) {
      const candidate = `${stem} (${index})${ext}`
      if (!used.has(candidate.toLowerCase())) return candidate
    }
    return `${stem}-${Date.now()}${ext}`
  }

  const remove = (entry: ExplorerEntry) => {
    setDeleteError(null)
    setPendingDelete(entry)
  }

  const confirmRemove = async () => {
    const entry = pendingDelete
    if (!entry) return
    setDeleteError(null)
    try {
      await api.deleteRoomFile(roomId, entry.path)
      if (selected === entry.path) setSelected(null)
      setPendingDelete(null)
      await filesQuery.refetch()
    } catch (err) {
      setDeleteError(describeError(err))
    }
  }

  const moveTo = async (from: string, dir: string) => {
    if (parentOf(from) === dir) return
    await run(async () => {
      await api.moveRoomFile(roomId, { from, to: joinPath(dir, baseName(from)) })
      setExpanded((prev) => new Set(prev).add(dir))
      setSelected(joinPath(dir, baseName(from)))
    })
  }

  const saveEditor = async () => {
    if (!editor) return
    setSaving(true)
    setError(null)
    try {
      await api.writeRoomFileText(roomId, editor.path, editorText)
      setEditor({ ...editor, text: editorText })
      await filesQuery.refetch()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const dirty = editor !== null && editorText !== editor.text
  const rootLabel = tree?.rootLabel || t('rooms.filesRootManaged')
  const currentMenuEntry = menu?.entry ?? null

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] leading-4 text-tertiary">{t('rooms.filesHint')}</p>

      <div className="flex items-center justify-between gap-1 rounded-card border border-line bg-surface px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-secondary" title={rootLabel}>
          {rootLabel}
        </span>
        <div className="flex items-center gap-0.5">
          {canEdit ? (
            <>
              <IconButton title={t('rooms.filesNewFile')} onClick={() => startCreate(selected, 'file')}>
                <FilePlus size={13} strokeWidth={1.5} />
              </IconButton>
              <IconButton title={t('rooms.filesNewFolder')} onClick={() => startCreate(selected, 'dir')}>
                <FolderPlus size={13} strokeWidth={1.5} />
              </IconButton>
              <IconButton
                title={t('rooms.filesPaste')}
                disabled={!clipboard || clipboard === selected}
                onClick={() => void pasteInto(pasteTarget())}
              >
                <Copy size={13} strokeWidth={1.5} />
              </IconButton>
            </>
          ) : null}
          <IconButton title={t('rooms.filesRefresh')} onClick={() => void filesQuery.refetch()}>
            <RefreshCw
              size={13}
              strokeWidth={1.5}
              className={filesQuery.isFetching ? 'animate-spin' : undefined}
            />
          </IconButton>
        </div>
      </div>

      {error ?? loadError ? (
        <button
          type="button"
          onClick={() => setError(null)}
          className="rounded-card border border-danger/40 bg-danger/10 px-2 py-1 text-left text-[11px] leading-4 text-danger"
        >
          {error ?? loadError}
        </button>
      ) : null}

      <div
        className="flex max-h-[46vh] flex-col overflow-y-auto rounded-card border border-line bg-surface py-1"
        onContextMenu={(event) => {
          if (!canEdit) return
          event.preventDefault()
          setMenu({ x: event.clientX, y: event.clientY, entry: null })
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('text/zebby-path')) event.preventDefault()
        }}
        onDrop={(event) => {
          const from = event.dataTransfer.getData('text/zebby-path')
          if (!from || !canEdit) return
          event.preventDefault()
          void moveTo(from, '')
        }}
      >
        {creating ? (
          <div className="flex flex-col gap-1 px-2 py-1">
            {creating.parent ? (
              <span className="text-[10px] text-tertiary">{creating.parent}/</span>
            ) : null}
            <input
              ref={createInputRef}
              value={createDraft}
              onChange={(event) => setCreateDraft(event.target.value)}
              onBlur={() => void submitCreate()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitCreate()
                if (event.key === 'Escape') {
                  setCreating(null)
                  setCreateDraft('')
                }
              }}
              maxLength={120}
              placeholder={
                creating.type === 'dir' ? t('rooms.filesFolderName') : t('rooms.filesFileName')
              }
              className="rounded-card border border-accent bg-surface px-2 py-1 text-xs text-content focus:outline-none"
            />
          </div>
        ) : null}

        {visibleRows.length === 0 && !creating ? (
          <p className="px-2 py-4 text-center text-xs text-tertiary">{t('rooms.filesEmpty')}</p>
        ) : null}

        {visibleRows.map(({ entry, depth }) => {
          const isDir = entry.type === 'dir'
          const isOpen = expanded.has(entry.path)
          const isSelected = selected === entry.path
          return (
            <div
              key={entry.path}
              draggable={canEdit}
              onDragStart={(event) => {
                event.dataTransfer.setData('text/zebby-path', entry.path)
                event.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(event) => {
                if (!canEdit || !isDir) return
                if (event.dataTransfer.types.includes('text/zebby-path')) {
                  event.preventDefault()
                  event.stopPropagation()
                }
              }}
              onDrop={(event) => {
                if (!isDir) return
                const from = event.dataTransfer.getData('text/zebby-path')
                if (!from) return
                event.preventDefault()
                event.stopPropagation()
                void moveTo(from, entry.path)
              }}
              onClick={() => setSelected(entry.path)}
              onDoubleClick={() => (isDir ? toggleDir(entry.path) : void openPreview(entry))}
              onContextMenu={(event) => {
                if (!canEdit) return
                event.preventDefault()
                event.stopPropagation()
                setSelected(entry.path)
                setMenu({ x: event.clientX, y: event.clientY, entry })
              }}
              className={`group flex cursor-pointer items-center gap-1 py-0.5 pr-1 text-xs ${
                isSelected ? 'bg-muted text-content' : 'text-secondary hover:bg-muted/60'
              }`}
              style={{ paddingLeft: 6 + depth * ROW_INDENT }}
            >
              {isDir ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    toggleDir(entry.path)
                  }}
                  className="flex shrink-0 items-center"
                  aria-label={isOpen ? t('rooms.filesCollapse') : t('rooms.filesExpand')}
                >
                  {isOpen ? (
                    <ChevronDown size={12} strokeWidth={1.5} />
                  ) : (
                    <ChevronRight size={12} strokeWidth={1.5} />
                  )}
                </button>
              ) : (
                <span className="w-3 shrink-0" />
              )}
              {isDir ? (
                isOpen ? (
                  <FolderOpen size={13} strokeWidth={1.5} className="shrink-0 text-accent" />
                ) : (
                  <Folder size={13} strokeWidth={1.5} className="shrink-0 text-tertiary" />
                )
              ) : (
                <FileIcon size={13} strokeWidth={1.5} className="shrink-0 text-tertiary" />
              )}

              {renaming === entry.path ? (
                <input
                  ref={renameInputRef}
                  value={renameDraft}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onBlur={() => void submitRename()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void submitRename()
                    if (event.key === 'Escape') setRenaming(null)
                  }}
                  maxLength={120}
                  className="min-w-0 flex-1 rounded-card border border-accent bg-surface px-1 py-0.5 text-xs text-content focus:outline-none"
                />
              ) : (
                <span
                  className={`min-w-0 flex-1 truncate ${isDir ? 'font-medium' : ''}`}
                  title={entry.path}
                >
                  {entry.name}
                </span>
              )}

              {!isDir && entry.size !== undefined ? (
                <span className="shrink-0 text-[10px] text-tertiary group-hover:hidden">
                  {formatBytes(entry.size)}
                </span>
              ) : null}
              {canEdit ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                    setMenu({ x: rect.right, y: rect.bottom, entry })
                  }}
                  className="hidden shrink-0 rounded p-0.5 text-tertiary hover:text-content group-hover:block"
                  title={t('rooms.filesMore')}
                >
                  <MoreHorizontal size={12} strokeWidth={1.5} />
                </button>
              ) : null}
            </div>
          )
        })}

        {tree?.truncated ? (
          <p className="px-2 py-1 text-[10px] text-tertiary">
            {t('rooms.filesTruncated', { count: EXPLORER_MAX_ENTRIES })}
          </p>
        ) : null}
      </div>

      {menu ? (
        <div
          className="fixed z-50 min-w-[140px] rounded-card border border-line bg-surface py-1 shadow-lg"
          style={{ left: menu.x, top: menu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          {currentMenuEntry ? (
            <>
              {currentMenuEntry.type === 'dir' ? (
                <>
                  <MenuItem
                    onClick={() => startCreate(currentMenuEntry.path, 'file')}
                    icon={<FilePlus size={13} strokeWidth={1.5} />}
                  >
                    {t('rooms.filesNewFile')}
                  </MenuItem>
                  <MenuItem
                    onClick={() => startCreate(currentMenuEntry.path, 'dir')}
                    icon={<FolderPlus size={13} strokeWidth={1.5} />}
                  >
                    {t('rooms.filesNewFolder')}
                  </MenuItem>
                </>
              ) : null}
              {currentMenuEntry.type === 'file' && isTextName(currentMenuEntry.name) ? (
                <MenuItem
                  onClick={() => {
                    setMenu(null)
                    void openEditor(currentMenuEntry)
                  }}
                  icon={<Pencil size={13} strokeWidth={1.5} />}
                >
                  {t('rooms.filesEdit')}
                </MenuItem>
              ) : null}
              <MenuItem
                onClick={() => {
                  setRenaming(currentMenuEntry.path)
                  setRenameDraft(currentMenuEntry.name)
                  setMenu(null)
                }}
                icon={<Pencil size={13} strokeWidth={1.5} />}
              >
                {t('rooms.filesRename')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setClipboard(currentMenuEntry.path)
                  setMenu(null)
                }}
                icon={<Copy size={13} strokeWidth={1.5} />}
              >
                {t('rooms.filesCopy')}
              </MenuItem>
              {clipboard &&
              clipboard !== currentMenuEntry.path &&
              !currentMenuEntry.path.startsWith(`${clipboard}/`) ? (
                <MenuItem
                  onClick={() => {
                    void pasteInto(
                      currentMenuEntry.type === 'dir'
                        ? currentMenuEntry.path
                        : parentOf(currentMenuEntry.path),
                    )
                    setMenu(null)
                  }}
                  icon={<Copy size={13} strokeWidth={1.5} />}
                >
                  {t('rooms.filesPaste')}
                </MenuItem>
              ) : null}
              {currentMenuEntry.type === 'file' ? (
                <MenuItem
                  onClick={() => {
                    void download(currentMenuEntry.path)
                    setMenu(null)
                  }}
                  icon={<Download size={13} strokeWidth={1.5} />}
                >
                  {t('rooms.filesDownload')}
                </MenuItem>
              ) : null}
              {isTauriRuntime() && tree?.rootPath ? (
                <MenuItem
                  onClick={() => {
                    void revealInExplorer(currentMenuEntry)
                    setMenu(null)
                  }}
                  icon={<FolderOpen size={13} strokeWidth={1.5} />}
                >
                  {t('rooms.filesReveal')}
                </MenuItem>
              ) : null}
              <MenuItem
                onClick={() => {
                  void remove(currentMenuEntry)
                  setMenu(null)
                }}
                icon={<Trash2 size={13} strokeWidth={1.5} />}
                danger
              >
                {t('rooms.filesDelete')}
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem
                onClick={() => startCreate('', 'file')}
                icon={<FilePlus size={13} strokeWidth={1.5} />}
              >
                {t('rooms.filesNewFile')}
              </MenuItem>
              <MenuItem
                onClick={() => startCreate('', 'dir')}
                icon={<FolderPlus size={13} strokeWidth={1.5} />}
              >
                {t('rooms.filesNewFolder')}
              </MenuItem>
              {clipboard ? (
                <MenuItem
                  onClick={() => {
                    void pasteInto('')
                    setMenu(null)
                  }}
                  icon={<Copy size={13} strokeWidth={1.5} />}
                >
                  {t('rooms.filesPaste')}
                </MenuItem>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {editor ? (
        <Modal
          open
          wide
          title={t('rooms.filesEditTitle', { name: baseName(editor.path) })}
          onClose={() => setEditor(null)}
        >
          <div className="flex flex-col gap-2">
            <span className="text-[11px] text-tertiary">
              {editor.path}
              {dirty ? ` · ${t('rooms.filesUnsaved')}` : ''}
            </span>
            <div className="max-h-[62vh] overflow-hidden rounded-card border border-line">
              <CodeMirror
                value={editorText}
                height="62vh"
                theme={isDark ? 'dark' : 'light'}
                extensions={extensionsForFile(editor.path)}
                basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
                onChange={(value) => setEditorText(value)}
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" className="!px-2 py-1 text-xs" onClick={() => setEditor(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                className="!px-2 py-1 text-xs"
                disabled={saving || !dirty}
                onClick={() => void saveEditor()}
              >
                {saving ? t('rooms.filesSaving') : t('rooms.filesSave')}
              </Button>
            </div>
          </div>
        </Modal>
      ) : null}

      {preview ? (
        <Modal
          open
          wide
          title={t('rooms.filesPreviewTitle', { name: baseName(preview.entry.path) })}
          onClose={() => setPreview(null)}
        >
          {preview.kind === null ? (
            <p className="py-8 text-center text-xs text-tertiary">
              {t('rooms.filesPreviewUnsupported')}
            </p>
          ) : previewError ? (
            <p className="py-8 text-center text-xs text-tertiary">{previewError}</p>
          ) : preview.kind === 'image' ? (
            <img
              src={api.roomFileDownloadUrl(roomId, preview.entry.path, true)}
              alt={preview.entry.name}
              className="mx-auto max-h-[70vh] max-w-full object-contain"
            />
          ) : preview.kind === 'video' ? (
            <video
              src={api.roomFileDownloadUrl(roomId, preview.entry.path, true)}
              controls
              className="mx-auto max-h-[70vh] max-w-full rounded-card bg-black"
            />
          ) : preview.kind === 'audio' ? (
            <audio
              src={api.roomFileDownloadUrl(roomId, preview.entry.path, true)}
              controls
              className="w-full"
            />
          ) : preview.kind === 'pdf' ? (
            <iframe
              src={api.roomFileDownloadUrl(roomId, preview.entry.path, true)}
              title={preview.entry.name}
              className="h-[70vh] w-full rounded-card border border-line bg-white"
            />
          ) : previewText === null ? (
            <p className="py-8 text-center text-xs text-tertiary">{t('common.loading')}</p>
          ) : preview.kind === 'markdown' ? (
            <div className="max-h-[70vh] overflow-y-auto pr-1">
              <Markdown text={previewText} />
            </div>
          ) : (
            <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-content">
              {previewText}
            </pre>
          )}
        </Modal>
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t('rooms.filesDeleteTitle')}
        description={
          <>
            <span>{t('rooms.filesDeleteBody', { name: pendingDelete?.name ?? '' })}</span>
            <span className="text-secondary">{t('rooms.filesDeleteImpact')}</span>
            <span className="font-medium text-danger">{t('rooms.filesDeleteIrreversible')}</span>
          </>
        }
        confirmLabel={t('rooms.filesDeleteSubmit')}
        error={deleteError}
        onConfirm={() => void confirmRemove()}
        onClose={() => {
          setPendingDelete(null)
          setDeleteError(null)
        }}
      />
    </div>
  )

  function startCreate(anchor: string | null, type: 'file' | 'dir') {
    if (!canEdit) return
    const parent = anchor
      ? entries.find((entry) => entry.path === anchor)?.type === 'dir'
        ? anchor
        : parentOf(anchor)
      : ''
    setMenu(null)
    setSelected(parent || null)
    setCreateDraft('')
    setCreating({ parent, type })
    if (parent) setExpanded((prev) => new Set(prev).add(parent))
  }

  function pasteTarget(): string {
    if (!selected) return ''
    return entries.find((entry) => entry.path === selected)?.type === 'dir'
      ? selected
      : parentOf(selected)
  }
}

function IconButton({
  title,
  onClick,
  disabled,
  children,
}: {
  title: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className="rounded p-1 text-tertiary transition-colors hover:bg-muted hover:text-content disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  )
}

function MenuItem({
  children,
  icon,
  onClick,
  danger,
}: {
  children: ReactNode
  icon: ReactNode
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-muted ${
        danger ? 'text-danger' : 'text-content'
      }`}
    >
      {icon}
      {children}
    </button>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
