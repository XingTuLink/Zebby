import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  Clock,
  Loader2,
  ShieldOff,
  SkipForward,
  TriangleAlert,
  Wrench,
} from 'lucide-react'
import type { ToolCallRecord, ToolCallStatus } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { cn } from '../../components/ui.js'

/** 工具消息卡片：按调用逐条展示状态、参数与结果，不挂花/茄与引用操作 */
export function ToolCallCard({
  calls,
  round,
  displayName,
  personaLabel,
  avatarRef,
  embedded = false,
}: {
  calls: ToolCallRecord[]
  round: number
  displayName?: string
  personaLabel?: string
  avatarRef?: string | null
  /** 嵌入正文气泡内：不重复头像与说话人 */
  embedded?: boolean
}) {
  const body = <ToolCallBody calls={calls} round={round} embedded={embedded} />
  if (embedded) return body
  return (
    <div className="flex gap-2.5">
      <Avatar avatarRef={avatarRef ?? null} size={34} className="mt-0.5 shrink-0 self-start" />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-1.5 text-xs text-tertiary">
          <span className="font-medium text-secondary">{displayName}</span>
          {personaLabel ? (
            <span className="rounded-tag bg-accent-soft px-1.5 text-[10px] text-accent">
              {personaLabel}
            </span>
          ) : null}
        </div>
        {body}
      </div>
    </div>
  )
}

/** 卡片主体：独立气泡与嵌入正文共用 */
function ToolCallBody({
  calls,
  round,
  embedded = false,
}: {
  calls: ToolCallRecord[]
  round: number
  embedded?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div
      className={cn(
        'border border-line px-3 py-2',
        embedded ? 'rounded-tag bg-muted/40' : 'rounded-card bg-surface shadow-card',
      )}
    >
      <div className="flex items-center gap-1.5 text-xs text-secondary">
        <Wrench size={13} strokeWidth={1.6} className="text-accent" />
        <span className="font-medium">{t('tools.cardTitle')}</span>
        <span className="text-tertiary">· {t('tools.round', { round })}</span>
      </div>
      <div className="mt-1.5 flex flex-col gap-1.5">
        {calls.map((call) => (
          <ToolCallRow key={call.callId} call={call} />
        ))}
      </div>
    </div>
  )
}

/** 单次调用：状态徽标 + 参数折叠 + 结果摘要与展开 */
function ToolCallRow({ call }: { call: ToolCallRecord }) {
  const { t } = useTranslation()
  const [argsOpen, setArgsOpen] = useState(false)
  const [resultOpen, setResultOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const progressRef = useRef<HTMLPreElement | null>(null)

  // 执行中每秒刷新一次，让"已执行 Ns"持续走动
  useEffect(() => {
    if (call.status !== 'running' || !call.startedAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [call.status, call.startedAt])

  // 实时输出始终贴底，像终端一样滚到最新一行
  useEffect(() => {
    const el = progressRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [call.progressText])

  const elapsedSec =
    call.status === 'running' && call.startedAt
      ? Math.max(0, Math.floor((now - call.startedAt) / 1000))
      : null

  const hasArgs = Object.keys(call.arguments).length > 0
  // 拒绝原因优先于笼统的 toolDenied：直接告诉用户该去改哪一处
  const deniedText =
    call.status === 'denied' && call.deniedReason
      ? t(`mcp.denied.${call.deniedReason}`)
      : null
  const resultText = call.resultText ?? ''
  const summary = call.resultSummary ?? ''
  const canExpand = resultText.length > summary.length

  return (
    <div className="rounded-tag border border-line px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusIcon status={call.status} />
        <span className="font-medium text-content">{call.toolName}</span>
        <span className="text-tertiary">{call.serverName}</span>
        <span
          className={cn(
            'rounded-tag px-1.5 text-[10px]',
            STATUS_TONE[call.status],
          )}
        >
          {t(`tools.status.${call.status}`)}
        </span>
        {call.status === 'running' ? (
          <span className="ml-auto text-tertiary">
            {t('tools.runningFor', { s: elapsedSec ?? 0 })}
          </span>
        ) : call.durationMs !== undefined ? (
          <span className="ml-auto text-tertiary">{t('tools.duration', { ms: call.durationMs })}</span>
        ) : null}
      </div>

      {call.status === 'running' ? (
        <div className="mt-1.5">
          <div className="mb-1 flex items-center gap-1 text-[10px] text-tertiary">
            <span>{t('tools.liveOutput')}</span>
          </div>
          <pre
            ref={progressRef}
            className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-tag bg-muted/50 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-secondary"
          >
            {call.progressText && call.progressText.length > 0
              ? call.progressText
              : t('tools.waitingOutput')}
          </pre>
        </div>
      ) : null}

      {deniedText ? (
        <div className="mt-1 text-[11px] text-danger">{deniedText}</div>
      ) : call.errorKey ? (
        <div className="mt-1 text-[11px] text-danger">{t(call.errorKey)}</div>
      ) : null}

      {hasArgs ? (
        <div className="mt-1">
          <button
            type="button"
            onClick={() => setArgsOpen((v) => !v)}
            className="flex items-center gap-1 text-[11px] text-tertiary transition-colors hover:text-accent"
          >
            <ChevronDown
              size={11}
              strokeWidth={1.6}
              className={cn('transition-transform duration-[180ms]', argsOpen ? '' : '-rotate-90')}
            />
            {t('tools.arguments')}
          </button>
          {argsOpen ? (
            <pre className="mt-1 max-h-40 overflow-auto rounded-tag bg-muted px-2 py-1 text-[11px] leading-relaxed text-secondary">
              {JSON.stringify(call.arguments, null, 2)}
            </pre>
          ) : null}
        </div>
      ) : null}

      {call.status === 'running' ? (
        <div className="mt-1 flex items-center gap-1 text-[11px] text-tertiary">
          <Loader2 size={11} className="animate-spin text-accent" />
          {t('tools.runningHint')}
        </div>
      ) : call.status === 'ok' || call.status === 'error' || call.status === 'timeout' ? (
        <div className="mt-1">
          {resultOpen ? (
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-tag bg-muted px-2 py-1 text-[11px] leading-relaxed text-secondary">
              {resultText || summary}
            </pre>
          ) : (
            <p className="line-clamp-2 text-[11.5px] leading-relaxed text-secondary">
              {summary || resultText}
            </p>
          )}
          {canExpand ? (
            <button
              type="button"
              onClick={() => setResultOpen((v) => !v)}
              className="mt-1 text-[11px] text-tertiary transition-colors hover:text-accent"
            >
              {resultOpen ? t('tools.collapse') : t('tools.expand')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** 状态徽标配色（语义色 token） */
const STATUS_TONE: Record<ToolCallStatus, string> = {
  running: 'bg-accent-soft text-accent',
  ok: 'bg-success-soft text-success',
  error: 'bg-danger-soft text-danger',
  timeout: 'bg-danger-soft text-danger',
  denied: 'bg-danger-soft text-danger',
  aborted: 'bg-muted text-tertiary',
  skipped: 'bg-muted text-tertiary',
}

function StatusIcon({ status }: { status: ToolCallStatus }) {
  switch (status) {
    case 'running':
      return <Loader2 size={13} className="animate-spin text-accent" />
    case 'ok':
      return <CheckCircle2 size={13} className="text-success" />
    case 'error':
      return <TriangleAlert size={13} className="text-danger" />
    case 'timeout':
      return <Clock size={13} className="text-danger" />
    case 'denied':
      return <ShieldOff size={13} className="text-danger" />
    case 'aborted':
      return <Ban size={13} className="text-tertiary" />
    case 'skipped':
      return <SkipForward size={13} className="text-tertiary" />
  }
}
