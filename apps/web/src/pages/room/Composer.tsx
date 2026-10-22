import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Bot,
  Hand,
  MessagesSquare,
  Quote as QuoteIcon,
  Reply as ReplyIcon,
  Search,
  SendHorizontal,
  Wrench,
  X,
} from 'lucide-react'
import { Avatar } from '../../components/Avatar.js'
import { Button, TextArea, cn } from '../../components/ui.js'

export interface ComposerChip {
  kind: 'quote' | 'reply'
  name: string
}

/** @ 候选分身 */
export interface Mentionable {
  id: string
  name: string
  avatarRef: string | null
}

/** 真人发言后的自动应答方式 */
export type ReplyMode = 'round' | 'parallel' | 'off'

export interface ComposerProps {
  isClosed: boolean
  draft: string
  onDraftChange: (value: string) => void
  myHandRaised: boolean
  onSend: (mentionIds: string[]) => void
  /** 输入态变化：开始/停止打字 */
  onTyping: (typing: boolean) => void
  onToggleHand: () => void
  /** 自由模式且房主可切换应答方式时展示 */
  showModeSwitch: boolean
  replyMode: ReplyMode
  onReplyModeChange: (mode: ReplyMode) => void
  /** 工作区自动检索开关（房主可切换，缺省开启） */
  autoRetrieval: boolean
  onAutoRetrievalChange: () => void
  /** 外部工具总开关（房主可切换，缺省开启） */
  showToolsSwitch: boolean
  toolsEnabled: boolean
  onToolsEnabledChange: () => void
  /** 单条发言的工具轮数上限与每轮调用数上限（房间设置） */
  toolMaxRounds: number
  toolCallsPerRound: number
  onToolLimitChange: (patch: { maxRounds?: number; calls?: number }) => void
  /** @ 弹窗候选（在席分身） */
  mentionables: Mentionable[]
  chip: ComposerChip | null
  onCancelChip: () => void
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
  showModeSwitch,
  replyMode,
  onReplyModeChange,
  autoRetrieval,
  onAutoRetrievalChange,
  showToolsSwitch,
  toolsEnabled,
  onToolsEnabledChange,
  toolMaxRounds,
  toolCallsPerRound,
  onToolLimitChange,
  mentionables,
  chip,
  onCancelChip,
}: ComposerProps) {
  const { t } = useTranslation()
  const typingSent = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  /** 已从弹窗确认插入的 @ 项；发送时按正文是否仍含 token 过滤 */
  const pickedMentions = useRef<Map<string, string>>(new Map())
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  // 工具额度就地编辑：失焦时提交，避免每敲一个数字都发一次 PATCH
  const [roundsDraft, setRoundsDraft] = useState(String(toolMaxRounds))
  const [callsDraft, setCallsDraft] = useState(String(toolCallsPerRound))
  useEffect(() => setRoundsDraft(String(toolMaxRounds)), [toolMaxRounds])
  useEffect(() => setCallsDraft(String(toolCallsPerRound)), [toolCallsPerRound])

  function commitLimit(kind: 'maxRounds' | 'calls', raw: string, max: number, current: number) {
    const parsed = Number.parseInt(raw, 10)
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(1, parsed)) : current
    if (kind === 'maxRounds') setRoundsDraft(String(value))
    else setCallsDraft(String(value))
    if (value !== current) onToolLimitChange({ [kind]: value })
  }

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return []
    const q = mentionQuery.trim().toLowerCase()
    const list = q
      ? mentionables.filter((m) => m.name.toLowerCase().includes(q))
      : mentionables
    return list.slice(0, 8)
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
    pickedMentions.current.set(m.id, m.name)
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

  return (
    <>
      {/* 引用/回复目标 chip */}
      {chip ? (
        <div className="mx-auto w-full max-w-3xl px-6 pb-2">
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
      <div className="border-t border-line px-6 py-4">
        <div className="relative mx-auto max-w-3xl">
          {pickerOpen ? (
            <div className="absolute bottom-full left-0 mb-2 w-64 overflow-hidden rounded-card border border-line bg-surface shadow-card">
              <ul className="max-h-60 overflow-y-auto py-1">
                {mentionCandidates.map((m, i) => (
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
              </ul>
            </div>
          ) : null}
          <div className="flex items-end gap-2">
            <TextArea
              ref={textareaRef}
              value={draft}
              rows={2}
              disabled={isClosed}
              placeholder={t('rooms.composerPlaceholder')}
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
              onKeyUp={(e) =>
                detectMention(
                  (e.target as HTMLTextAreaElement).value,
                  (e.target as HTMLTextAreaElement).selectionStart,
                )
              }
              onBlur={() => {
                if (typingSent.current) {
                  typingSent.current = false
                  onTyping(false)
                }
              }}
              onKeyDown={onKeyDown}
            />
            {!isClosed ? (
              <Button
                variant={myHandRaised ? 'primary' : 'secondary'}
                onClick={onToggleHand}
                aria-pressed={myHandRaised}
                title={myHandRaised ? t('rooms.lowerHand') : t('rooms.raiseHand')}
                aria-label={myHandRaised ? t('rooms.lowerHand') : t('rooms.raiseHand')}
                className="h-[38px] w-[38px] !px-0"
              >
                <Hand size={16} strokeWidth={1.6} />
              </Button>
            ) : null}
            <Button
              onClick={submit}
              disabled={isClosed || draft.trim().length === 0}
              aria-label={t('rooms.send')}
              className="h-[38px] w-[38px] !px-0"
            >
              <SendHorizontal size={17} strokeWidth={1.5} />
            </Button>
          </div>
        </div>
        {showModeSwitch || showToolsSwitch ? (
          <div className="mx-auto mt-2 flex max-w-3xl flex-wrap items-center gap-1.5">
            {showModeSwitch ? (
              <>
                <ModeButton
                  active={replyMode === 'round'}
                  onClick={() => onReplyModeChange(replyMode === 'round' ? 'off' : 'round')}
                  icon={<Bot size={14} strokeWidth={1.5} />}
                  label={t('rooms.autoReply')}
                  title={t('rooms.autoReplyHint')}
                />
                <ModeButton
                  active={replyMode === 'parallel'}
                  onClick={() => onReplyModeChange(replyMode === 'parallel' ? 'off' : 'parallel')}
                  icon={<MessagesSquare size={14} strokeWidth={1.5} />}
                  label={t('rooms.invokeAll')}
                  title={t('rooms.replyModeHint')}
                />
                <span className="text-xs text-tertiary">{t('rooms.replyModeHint')}</span>
                <ModeButton
                  active={autoRetrieval}
                  onClick={onAutoRetrievalChange}
                  icon={<Search size={14} strokeWidth={1.5} />}
                  label={t('rooms.autoRetrieval')}
                  title={t('rooms.autoRetrievalHint')}
                />
              </>
            ) : null}
            {showToolsSwitch ? (
              <>
                <ModeButton
                  active={toolsEnabled}
                  onClick={onToolsEnabledChange}
                  icon={<Wrench size={14} strokeWidth={1.5} />}
                  label={t('rooms.toolsEnabled')}
                  title={t('rooms.toolsEnabledHint')}
                />
                {toolsEnabled ? (
                  <div className="flex items-center gap-1 pl-1 text-xs text-tertiary">
                    <label className="flex items-center gap-1" title={t('rooms.toolRoundsHint')}>
                      {t('rooms.toolRounds')}
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={roundsDraft}
                        onChange={(e) => setRoundsDraft(e.target.value)}
                        onBlur={() => commitLimit('maxRounds', roundsDraft, 5, toolMaxRounds)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        }}
                        className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent"
                      />
                    </label>
                    <label className="flex items-center gap-1" title={t('rooms.toolCallsHint')}>
                      {t('rooms.toolCalls')}
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={callsDraft}
                        onChange={(e) => setCallsDraft(e.target.value)}
                        onBlur={() => commitLimit('calls', callsDraft, 8, toolCallsPerRound)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        }}
                        className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent"
                      />
                    </label>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  )
}

function ModeButton({
  active,
  onClick,
  icon,
  label,
  title,
}: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
  title: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      className={cn(
        'flex items-center gap-1.5 rounded-button border px-2.5 py-1 text-xs transition-colors duration-[180ms]',
        active
          ? 'border-accent bg-accent-soft text-accent'
          : 'border-line text-tertiary hover:border-accent hover:text-accent',
      )}
    >
      {icon}
      {label}
    </button>
  )
}
