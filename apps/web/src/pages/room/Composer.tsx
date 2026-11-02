import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  FileText,
  FileVideo,
  Hand,
  Loader2,
  MessageSquarePlus,
  Mic,
  Paperclip,
  Quote as QuoteIcon,
  Reply as ReplyIcon,
  SendHorizontal,
  Square,
  X,
} from 'lucide-react'
import { Avatar } from '../../components/Avatar.js'
import { Button, TextArea, cn } from '../../components/ui.js'

export interface ComposerChip {
  kind: 'quote' | 'reply'
  name: string
}

/** 本条消息附带的工作区文档 */
export interface ComposerAttachment {
  docId: string
  title: string
}

/** @ 候选：在席分身或工作区文件 */
export interface Mentionable {
  id: string
  name: string
  avatarRef: string | null
  kind: 'persona' | 'doc'
}

/** 真人发言后的自动应答方式 */
export type ReplyMode = 'round' | 'parallel' | 'off'

/** 桌面宽度判定：只用于 placeholder 这类没法用 CSS 表达的差异 */
function useIsWide(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia('(min-width: 1024px)').matches,
  )
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const onChange = () => setWide(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return wide
}

export interface ComposerProps {
  isClosed: boolean
  draft: string
  onDraftChange: (value: string) => void
  myHandRaised: boolean
  onSend: (mentionIds: string[]) => void
  /** 输入态变化：开始/停止打字 */
  onTyping: (typing: boolean) => void
  onToggleHand: () => void
  /** @ 弹窗候选（在席分身 + 工作区文件） */
  mentionables: Mentionable[]
  chip: ComposerChip | null
  onCancelChip: () => void
  /** 本条消息附件（工作区文档） */
  attachments: ComposerAttachment[]
  /** @ 选中工作区文件时把它挂到本条消息附件上 */
  onAttachDoc: (doc: ComposerAttachment) => void
  /** 访客与已散房间不可添加附件 */
  canAttach: boolean
  attaching: boolean
  onAttachFiles: (files: File[]) => void
  onRemoveAttachment: (docId: string) => void
  /** 议事模式旁观批注入口 */
  canComment?: boolean
  onComment?: () => void
  /** 举手发言：议事模式专有，自由讨论房间不显示 */
  canRaiseHand?: boolean
  /** 聊天图片：已上传 assetId + 上传回调 + 移除回调 + 状态 */
  selectedImageAssetIds: string[]
  onUploadImage: (file: File) => void
  onRemoveImage: (assetId: string) => void
  imageUploading: boolean
  /** 语音录制完成：由上层负责上传并用转写稿回填输入框 */
  onVoiceCaptured?: (blob: Blob) => void
  /** 录音失败时回传 i18n key（安全上下文缺失、权限被拒等） */
  onVoiceError?: (messageKey: string) => void
  /** 上传 + 转写进行中：显示"转写中"状态，避免用户以为卡住 */
  voiceBusy?: boolean
  /** 本条消息附带的视频：上传后随消息一起提交，一条消息最多一段 */
  selectedVideoAssetId: string | null
  onUploadVideo: (file: File) => void
  onRemoveVideo: () => void
  videoUploading: boolean
}

/** 光标前正在输入的 @ 查询：@ 前须是行首/空白/标点，查询中不含空白 */
const MENTION_QUERY_RE = /(^|[\s，。、,.!?！？；;：:（(「『【])@([\p{L}\p{N}_]*)$/u

export function Composer({
  isClosed,
  draft,
  onDraftChange,
  myHandRaised,
  onSend,
  onTyping,
  onToggleHand,
  mentionables,
  chip,
  onCancelChip,
  attachments,
  onAttachDoc,
  canAttach,
  attaching,
  onAttachFiles,
  onRemoveAttachment,
  canComment = false,
  onComment,
  canRaiseHand = false,
  selectedImageAssetIds,
  onUploadImage,
  onRemoveImage,
  imageUploading,
  onVoiceCaptured,
  onVoiceError,
  voiceBusy = false,
  selectedVideoAssetId,
  onUploadVideo,
  onRemoveVideo,
  videoUploading,
}: ComposerProps) {
  const { t } = useTranslation()
  const wide = useIsWide()
  const typingSent = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  /** 两行时的初始高度：随内容增高，最高到它的三倍 */
  const baseHeightRef = useRef<number | null>(null)
  /** 语音录制：开始时申请麦克风，停止时把整段音频交给上层上传 */
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null)

  /** 输入框随正文增高：最高到两行高度的三倍，再多就在框内滚动 */
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    if (baseHeightRef.current === null && el.offsetHeight > 0) {
      baseHeightRef.current = el.offsetHeight
    }
    const maxHeight = (baseHeightRef.current ?? el.offsetHeight) * 3
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [draft])

  /** 录音计时：让用户看到秒数在走，确认没坏 */
  useEffect(() => {
    if (!recording) {
      if (tickRef.current) {
        clearInterval(tickRef.current)
        tickRef.current = null
      }
      return
    }
    setSeconds(0)
    tickRef.current = setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => {
      if (tickRef.current) {
        clearInterval(tickRef.current)
        tickRef.current = null
      }
    }
  }, [recording])

  async function toggleRecord() {
    if (recording) {
      recorderRef.current?.stop()
      return
    }
    if (!onVoiceCaptured) return
    // 浏览器只在 HTTPS 或 localhost 下开放麦克风：
    // 手机用局域网 IP 走 http 访问时这里必然失败，必须给出明确提示而不是静默返回
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      onVoiceError?.('rooms.voiceInsecure')
      return
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onVoiceError?.('rooms.voiceUnsupported')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream)
      chunksRef.current = []
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        for (const track of stream.getTracks()) track.stop()
        recorderRef.current = null
        setRecording(false)
        if (tickRef.current) {
          clearInterval(tickRef.current)
          tickRef.current = null
        }
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        if (blob.size > 0) onVoiceCaptured(blob)
      }
      recorder.start()
      recorderRef.current = recorder
      setRecording(true)
    } catch (err) {
      setRecording(false)
      const name = (err as { name?: string } | null)?.name
      onVoiceError?.(name === 'NotAllowedError' ? 'rooms.voiceDenied' : 'rooms.voiceFailed')
    }
  }
  /** 已从弹窗确认插入的 @ 项；发送时按正文是否仍含 token 过滤 */
  const pickedMentions = useRef<Map<string, string>>(new Map())
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  /** 拖拽文件进入输入区时高亮提示 */
  const [dragOver, setDragOver] = useState(false)

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return []
    const q = mentionQuery.trim().toLowerCase()
    const list = q
      ? mentionables.filter((m) => m.name.toLowerCase().includes(q))
      : mentionables
    return list.slice(0, 12)
  }, [mentionQuery, mentionables])

  function detectMention(value: string, caret: number) {
    const before = value.slice(0, caret)
    const m = MENTION_QUERY_RE.exec(before)
    if (m && mentionables.length > 0) {
      setMentionQuery(m[2] ?? '')
      setActiveIndex(0)
    } else {
      setMentionQuery(null)
    }
  }

  function insertMention(m: Mentionable) {
    const el = textareaRef.current
    const before = draft.slice(0, el?.selectionStart ?? draft.length)
    const after = draft.slice(el?.selectionEnd ?? draft.length)
    const head = before.replace(MENTION_QUERY_RE, `$1@${m.name} `)
    const next = head + after
    onDraftChange(next)
    if (m.kind === 'persona') {
      pickedMentions.current.set(m.id, m.name)
    } else {
      // 文件候选：正文留 @文件名 作为指代，同时把文件挂到本条消息附件
      onAttachDoc({ docId: m.id, title: m.name })
    }
    setMentionQuery(null)
    requestAnimationFrame(() => {
      el?.focus()
      const pos = head.length
      el?.setSelectionRange(pos, pos)
    })
  }

  function collectMentions(text: string): string[] {
    const ids: string[] = []
    for (const [id, name] of pickedMentions.current) {
      if (text.includes(`@${name}`)) ids.push(id)
    }
    return ids
  }

  function submit() {
    const ids = collectMentions(draft.trim())
    pickedMentions.current.clear()
    onSend(ids)
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionQuery !== null) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((i) => (mentionCandidates.length ? (i + 1) % mentionCandidates.length : 0))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((i) =>
          mentionCandidates.length ? (i - 1 + mentionCandidates.length) % mentionCandidates.length : 0,
        )
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && mentionCandidates[activeIndex]) {
        e.preventDefault()
        insertMention(mentionCandidates[activeIndex]!)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMentionQuery(null)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      typingSent.current = false
      onTyping(false)
      submit()
    }
  }

  const pickerOpen = mentionQuery !== null && mentionCandidates.length > 0
  // 分组展示：分身在前、文件在后；键盘序号仍按合并后的顺序连续
  const personaCandidates = mentionCandidates.filter((m) => m.kind === 'persona')
  const docCandidates = mentionCandidates.filter((m) => m.kind === 'doc')

  return (
    <>
      {/* 引用/回复目标 chip */}
      {chip ? (
        <div className="mx-auto w-full max-w-3xl px-3 pb-2 sm:px-6">
          <div className="flex items-center gap-2 rounded-tag bg-muted px-3 py-1.5 text-xs">
            {chip.kind === 'quote' ? (
              <QuoteIcon size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
            ) : (
              <ReplyIcon size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
            )}
            <span className="shrink-0 text-secondary">
              {chip.kind === 'quote'
                ? t('rooms.quoteChip', { name: chip.name })
                : t('rooms.replyChip', { name: chip.name })}
            </span>
            <button
              type="button"
              className="ml-auto shrink-0 rounded-pill p-0.5 text-tertiary transition-colors hover:text-content"
              aria-label={t('rooms.chipCancel')}
              onClick={onCancelChip}
            >
              <X size={13} strokeWidth={1.6} />
            </button>
          </div>
        </div>
      ) : null}

      {/* 输入区 */}
      <div className="border-t border-line px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
        <div
          className={cn(
            'relative mx-auto max-w-3xl',
            dragOver && 'rounded-card border-2 border-dashed border-accent/50 bg-accent/5',
          )}
          onDragOver={(e) => {
            e.preventDefault()
            if (!isClosed) setDragOver(true)
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
            setDragOver(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDragOver(false)
            if (isClosed) return
            const droppedFiles = Array.from(e.dataTransfer?.files ?? [])
            if (droppedFiles.length === 0) return
            const images = droppedFiles.filter((f) => f.type.startsWith('image/'))
            const videos = droppedFiles.filter((f) => f.type.startsWith('video/'))
            const docs = droppedFiles.filter(
              (f) => !f.type.startsWith('image/') && !f.type.startsWith('video/'),
            )
            if (docs.length > 0) onAttachFiles(docs)
            images.forEach((img) => onUploadImage(img))
            if (videos.length > 0) onUploadVideo(videos[0]!)
          }}
        >
          {pickerOpen ? (
            <div className="absolute bottom-full left-0 mb-2 w-64 overflow-hidden rounded-card border border-line bg-surface shadow-card">
              <ul className="max-h-60 overflow-y-auto py-1">
                {personaCandidates.length > 0 ? (
                  <li className="px-3 pt-1.5 pb-1 text-[11px] font-medium text-tertiary">
                    {t('rooms.mentionPersonas')}
                  </li>
                ) : null}
                {personaCandidates.map((m, i) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        insertMention(m)
                      }}
                      onMouseEnter={() => setActiveIndex(i)}
                      className={cn(
                        'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px]',
                        i === activeIndex ? 'bg-muted' : '',
                      )}
                    >
                      <Avatar avatarRef={m.avatarRef} size={22} className="rounded-full" />
                      <span className="truncate">{m.name}</span>
                    </button>
                  </li>
                ))}
                {docCandidates.length > 0 ? (
                  <li className="px-3 pt-2 pb-1 text-[11px] font-medium text-tertiary">
                    {t('rooms.mentionFiles')}
                  </li>
                ) : null}
                {docCandidates.map((m, i) => {
                  const index = personaCandidates.length + i
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault()
                          insertMention(m)
                        }}
                        onMouseEnter={() => setActiveIndex(index)}
                        className={cn(
                          'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px]',
                          index === activeIndex ? 'bg-muted' : '',
                        )}
                      >
                        <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-muted text-primary">
                          <FileText size={12} strokeWidth={1.7} />
                        </span>
                        <span className="truncate">{m.name}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}
          {attachments.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((item) => (
                <span
                  key={item.docId}
                  className="flex items-center gap-1.5 rounded-tag bg-muted px-2.5 py-1 text-xs text-secondary"
                >
                  <FileText size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
                  <span className="max-w-48 truncate">{item.title}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(item.docId)}
                    aria-label={t('rooms.removeAttachment')}
                    className="rounded-pill p-0.5 text-tertiary transition-colors hover:text-content"
                  >
                    <X size={12} strokeWidth={1.6} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.pdf,.docx,image/*,video/*"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              if (files.length === 0) return
              const images = files.filter((f) => f.type.startsWith('image/'))
              const videos = files.filter((f) => f.type.startsWith('video/'))
              const docs = files.filter(
                (f) => !f.type.startsWith('image/') && !f.type.startsWith('video/'),
              )
              if (docs.length > 0) onAttachFiles(docs)
              images.forEach((img) => onUploadImage(img))
              if (videos.length > 0) onUploadVideo(videos[0]!)
            }}
          />
          {selectedImageAssetIds.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-2">
              {selectedImageAssetIds.map((assetId) => (
                <div
                  key={assetId}
                  className="flex h-16 w-16 items-center gap-1 rounded-[12px] bg-muted p-1"
                >
                  <img
                    src={`/api/assets/${assetId}`}
                    alt=""
                    className="h-14 w-14 rounded-[10px] object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => onRemoveImage(assetId)}
                    aria-label="移除图片"
                    className="mb-auto ml-auto rounded-full p-0.5 text-tertiary transition-colors hover:bg-surface hover:text-danger"
                  >
                    <X size={14} strokeWidth={2} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {selectedVideoAssetId || videoUploading ? (
            <div className="mb-2 flex flex-wrap gap-2">
              <div className="flex items-center gap-1.5 rounded-tag bg-muted px-2.5 py-1 text-xs text-secondary">
                {videoUploading ? (
                  <>
                    <Loader2 size={13} className="animate-spin text-accent" />
                    <span>{t('rooms.videoUploading')}</span>
                  </>
                ) : (
                  <>
                    <FileVideo size={13} strokeWidth={1.6} className="shrink-0 text-accent" />
                    <span>{t('rooms.videoAttached')}</span>
                    <button
                      type="button"
                      onClick={onRemoveVideo}
                      aria-label={t('rooms.removeVideo')}
                      className="rounded-pill p-0.5 text-tertiary transition-colors hover:text-content"
                    >
                      <X size={12} strokeWidth={1.6} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : null}
          {recording || voiceBusy ? (
            <div className="mb-2 flex items-center gap-2 rounded-button bg-danger-soft px-3 py-2 text-[13px] text-danger">
              {recording ? (
                <>
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
                  </span>
                  <span className="font-medium tabular-nums">
                    {t('rooms.recordingNow')} {Math.floor(seconds / 60)}:
                    {String(seconds % 60).padStart(2, '0')}
                  </span>
                  <span className="text-danger/70">{t('rooms.recordingHint')}</span>
                </>
              ) : (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  <span>{t('rooms.transcribing')}</span>
                </>
              )}
            </div>
          ) : null}
          {/* 一整条胶囊：图标、输入框、发送都在这条里，不再各占一个方块；输入变高时工具贴底 */}
          <div className="flex items-end gap-1 rounded-[22px] border border-line bg-surface py-1.5 pl-2 pr-1.5 transition-colors duration-[180ms] focus-within:border-accent/60">
            {/* 左侧工具聚成一簇：跟输入框垂直居中，间距一致，不再各占一个方块 */}
            <div className="flex shrink-0 items-center gap-0.5">
            {canAttach && !isClosed ? (
              <Button
                variant="ghost"
                disabled={attaching || imageUploading || videoUploading}
                onClick={() => fileInputRef.current?.click()}
                title="选择文件、图片或视频"
                aria-label="选择文件、图片或视频"
                className="h-8 w-8 shrink-0 rounded-full !px-0 text-secondary transition-colors hover:bg-muted hover:text-accent"
              >
                {attaching || imageUploading || videoUploading ? (
                  <Loader2 size={16} strokeWidth={1.7} className="animate-spin" />
                ) : (
                  <Paperclip size={16} strokeWidth={1.7} />
                )}
              </Button>
            ) : null}
            {onVoiceCaptured && !isClosed ? (
              <Button
                type="button"
                variant="ghost"
                aria-label={recording ? t('rooms.voiceStop') : t('rooms.voiceStart')}
                onClick={() => void toggleRecord()}
                className={cn(
                  'h-8 w-8 shrink-0 rounded-full !px-0 transition-colors',
                  recording
                    ? 'animate-pulse bg-danger-soft text-danger'
                    : 'text-secondary hover:bg-muted hover:text-accent',
                )}
              >
                {recording ? (
                  <Square size={14} strokeWidth={1.7} />
                ) : (
                  <Mic size={16} strokeWidth={1.7} />
                )}
              </Button>
            ) : null}
            </div>
            <TextArea
              ref={textareaRef}
              value={draft}
              rows={2}
              disabled={isClosed}
              // 小屏用 16px 避免 iOS 聚焦时自动放大
              className="flex-1 resize-none border-0 bg-transparent px-2 py-1.5 text-[16px] leading-relaxed shadow-none focus:border-0 focus:shadow-none sm:text-[14px]"
              placeholder={wide ? t('rooms.composerPlaceholder') : t('rooms.composerPlaceholderMobile')}
              onChange={(e) => {
                onDraftChange(e.target.value)
                detectMention(e.target.value, e.target.selectionStart ?? e.target.value.length)
                if (!typingSent.current && e.target.value.trim()) {
                  typingSent.current = true
                  onTyping(true)
                }
              }}
              onClick={(e) =>
                detectMention(
                  (e.target as HTMLTextAreaElement).value,
                  (e.target as HTMLTextAreaElement).selectionStart,
                )
              }
              onKeyUp={(e) => {
                // 方向键与确认键只用于候选导航；这里再检测会清空查询并把高亮重置回第一项
                if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) return
                detectMention(
                  (e.target as HTMLTextAreaElement).value,
                  (e.target as HTMLTextAreaElement).selectionStart,
                )
              }}
              onBlur={() => {
                if (typingSent.current) {
                  typingSent.current = false
                  onTyping(false)
                }
              }}
              onKeyDown={onKeyDown}
              onPaste={(e) => {
                const items = e.clipboardData?.items
                if (!items || items.length === 0) return
                const files: File[] = []
                for (const item of Array.from(items)) {
                  if (item.kind === 'file') {
                    const f = item.getAsFile()
                    if (f) files.push(f)
                  }
                }
                if (files.length > 0) {
                  e.preventDefault()
                  const images = files.filter((f) => f.type.startsWith('image/'))
                  const videos = files.filter((f) => f.type.startsWith('video/'))
                  const docs = files.filter(
                    (f) => !f.type.startsWith('image/') && !f.type.startsWith('video/'),
                  )
                  if (docs.length > 0) onAttachFiles(docs)
                  images.forEach((img) => onUploadImage(img))
                  if (videos.length > 0) onUploadVideo(videos[0]!)
                }
              }}
            />
            {/* 批注与举手是桌面动作：窄屏直接不渲染，别指望 hidden 盖住 Button 的 inline-flex */}
            {wide && canComment && onComment ? (
              <Button
                variant="ghost"
                onClick={onComment}
                title={t('rooms.addComment')}
                aria-label={t('rooms.addComment')}
                className="h-8 w-8 shrink-0 rounded-full !px-0 text-secondary transition-colors hover:bg-muted hover:text-accent"
              >
                <MessageSquarePlus size={17} strokeWidth={1.6} />
              </Button>
            ) : null}
            {wide && !isClosed && canRaiseHand ? (
              <Button
                variant={myHandRaised ? 'primary' : 'ghost'}
                onClick={onToggleHand}
                aria-pressed={myHandRaised}
                title={myHandRaised ? t('rooms.lowerHand') : t('rooms.raiseHand')}
                aria-label={myHandRaised ? t('rooms.lowerHand') : t('rooms.raiseHand')}
                className="h-8 w-8 shrink-0 rounded-full !px-0"
              >
                <Hand size={17} strokeWidth={1.6} />
              </Button>
            ) : null}
            <Button
              onClick={submit}
              disabled={isClosed || draft.trim().length === 0}
              aria-label={t('rooms.send')}
              className="ml-0.5 h-9 w-9 shrink-0 rounded-full !px-0"
            >
              <SendHorizontal size={17} strokeWidth={1.5} />
            </Button>
          </div>
        </div>
      </div>
    </>
  )
}
