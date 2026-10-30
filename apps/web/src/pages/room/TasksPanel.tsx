import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Loader2, Play } from 'lucide-react'
import type { TaskDto } from '@zebby/shared'
import { cn } from '../../components/ui.js'
import { api, ApiError } from '../../lib/api.js'
import { TASK_STATUS_TONE } from './TaskRunCard.js'

/** 按任务时区把时刻格式化成短日期；时区非法时退回本地时间 */
function formatAt(at: number, timezone: string): string {
  const date = new Date(at)
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date)
  } catch {
    return date.toLocaleString()
  }
}

export interface TasksPanelProps {
  roomId: string
  /** 房间在席分身：把 id 映射成展示名 */
  personas: { id: string; name: string }[]
  /** 无权修改时只读：隐藏启停与手动运行 */
  canManage: boolean
}

/** 任务面板：列表、下次运行、启停与手动运行，点开可看运行历史 */
export function TasksPanel({ roomId, personas, canManage }: TasksPanelProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['room-tasks', roomId],
    queryFn: () => api.listRoomTasks(roomId),
  })
  const tasks = data?.tasks ?? []
  const personaName = (id: string | null) =>
    (id ? personas.find((p) => p.id === id)?.name : null) ?? null

  if (isLoading) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-tertiary">
        <Loader2 size={13} className="animate-spin" />
        {t('common.loading')}
      </div>
    )
  }
  if (isError) {
    return <p className="text-xs text-danger">{t('task.panel.loadFailed')}</p>
  }
  if (tasks.length === 0) {
    return <p className="text-xs text-tertiary">{t('task.panel.empty')}</p>
  }

  return (
    <div className="flex flex-col gap-2">
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          roomId={roomId}
          task={task}
          personaName={personaName}
          canManage={canManage}
          onChanged={() => void queryClient.invalidateQueries({ queryKey: ['room-tasks', roomId] })}
        />
      ))}
    </div>
  )
}

/** 单个任务：配置摘要 + 启停/手动运行 + 可展开的运行历史 */
function TaskRow({
  roomId,
  task,
  personaName,
  canManage,
  onChanged,
}: {
  roomId: string
  task: TaskDto
  personaName: (id: string | null) => string | null
  canManage: boolean
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [busy, setBusy] = useState<'toggle' | 'run' | null>(null)
  const [errorKey, setErrorKey] = useState<string | null>(null)

  const executorName = personaName(task.executorPersonaId)
  const nextLabel = task.enabled
    ? task.nextRunAt
      ? formatAt(task.nextRunAt, task.timezone)
      : t('task.panel.pending')
    : t('task.panel.disabled')
  const lastLabel = task.lastRunAt ? formatAt(task.lastRunAt, task.timezone) : null

  async function toggleEnabled() {
    if (busy) return
    setBusy('toggle')
    setErrorKey(null)
    try {
      await api.patchRoomTask(roomId, task.id, { enabled: !task.enabled })
      onChanged()
    } catch (err) {
      setErrorKey(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setBusy(null)
    }
  }

  async function runNow() {
    if (busy) return
    setBusy('run')
    setErrorKey(null)
    try {
      await api.runRoomTask(roomId, task.id)
      onChanged()
    } catch (err) {
      setErrorKey(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="rounded-card border border-line bg-surface px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="min-w-0 truncate font-medium text-content">{task.name}</span>
        <span
          className={cn(
            'rounded-tag px-1.5 text-[10px]',
            task.enabled ? 'bg-success-soft text-success' : 'bg-muted text-tertiary',
          )}
        >
          {task.enabled ? t('task.panel.enabled') : t('task.panel.disabled')}
        </span>
        {task.lastRunStatus ? (
          <span className={cn('rounded-tag px-1.5 text-[10px]', TASK_STATUS_TONE[task.lastRunStatus])}>
            {t(`task.status.${task.lastRunStatus}`)}
          </span>
        ) : null}
      </div>

      <div className="mt-1 text-[11px] leading-relaxed text-tertiary">
        <div className="truncate">
          {task.cronExpr}
          <span className="ml-1">{task.timezone}</span>
          <span className="mx-1">·</span>
          {executorName ?? t('task.panel.noExecutor')}
        </div>
        <div>
          {t('task.panel.nextRun')}
          <span className="ml-1 text-secondary">{nextLabel}</span>
          {lastLabel ? (
            <>
              <span className="mx-1">·</span>
              {t('task.panel.lastRun')}
              <span className="ml-1 text-secondary">{lastLabel}</span>
            </>
          ) : null}
        </div>
      </div>

      {errorKey ? <div className="mt-1 text-[11px] text-danger">{t(errorKey)}</div> : null}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {canManage ? (
          <>
            <button
              type="button"
              onClick={() => void toggleEnabled()}
              disabled={busy !== null}
              className="rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:text-accent disabled:opacity-60"
            >
              {task.enabled ? t('task.panel.disable') : t('task.panel.enable')}
            </button>
            <button
              type="button"
              onClick={() => void runNow()}
              disabled={busy !== null || !task.enabled}
              className="flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:text-accent disabled:opacity-60"
            >
              {busy === 'run' ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
              {t('task.panel.runNow')}
            </button>
          </>
        ) : null}
        <button
          type="button"
          onClick={() => setHistoryOpen((v) => !v)}
          className="flex items-center gap-0.5 rounded-pill px-1 py-0.5 text-[11px] text-tertiary transition-colors hover:text-accent"
        >
          <ChevronDown
            size={11}
            strokeWidth={1.6}
            className={cn('transition-transform', historyOpen && 'rotate-180')}
          />
          {t('task.panel.history')}
        </button>
      </div>

      {historyOpen ? <RunHistory roomId={roomId} taskId={task.id} /> : null}
    </div>
  )
}

/** 最近运行记录：只取第一页，状态与时间线一致 */
function RunHistory({ roomId, taskId }: { roomId: string; taskId: string }) {
  const { t } = useTranslation()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['room-task-runs', roomId, taskId],
    queryFn: () => api.listRoomTaskRuns(roomId, taskId),
  })

  if (isLoading) {
    return (
      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-tertiary">
        <Loader2 size={11} className="animate-spin" />
        {t('common.loading')}
      </div>
    )
  }
  if (isError) {
    return <p className="mt-2 text-[11px] text-danger">{t('task.panel.loadFailed')}</p>
  }
  const runs = data?.runs ?? []
  if (runs.length === 0) {
    return <p className="mt-2 text-[11px] text-tertiary">{t('task.panel.historyEmpty')}</p>
  }

  return (
    <ul className="mt-2 flex flex-col gap-1 border-t border-line pt-2">
      {runs.map((run) => (
        <li key={run.id} className="flex min-w-0 items-center gap-1.5 text-[11px]">
          <span className={cn('shrink-0 rounded-tag px-1.5 text-[10px]', TASK_STATUS_TONE[run.status])}>
            {t(`task.status.${run.status}`)}
          </span>
          <span className="shrink-0 text-tertiary">{t(`task.trigger.${run.trigger}`)}</span>
          {run.summaryText ? (
            <span className="truncate text-secondary">{run.summaryText}</span>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
