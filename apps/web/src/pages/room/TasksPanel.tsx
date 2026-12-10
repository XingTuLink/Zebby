import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  CalendarClock,
  ChevronDown,
  Clock,
  Loader2,
  Play,
  Plus,
  UserRound,
} from 'lucide-react'
import type { TaskCreateInput, TaskDto, TaskOutputSpec } from '@zebby/shared'
import { Button, Field, Input, Modal, Select, TextArea, cn } from '../../components/ui.js'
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
  /** 无权修改时只读：隐藏新建、启停与手动运行 */
  canManage: boolean
}

/** 任务面板：列表、下次运行、新建、启停与手动运行，点开可看运行历史 */
export function TasksPanel({ roomId, personas, canManage }: TasksPanelProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [createOpen, setCreateOpen] = useState(false)
  const { data, isLoading, isError } = useQuery({
    queryKey: ['room-tasks', roomId],
    queryFn: () => api.listRoomTasks(roomId),
  })
  const tasks = data?.tasks ?? []
  const personaName = (id: string | null) =>
    (id ? personas.find((p) => p.id === id)?.name : null) ?? null
  const invalidate = () =>
    void queryClient.invalidateQueries({ queryKey: ['room-tasks', roomId] })

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-tertiary">
          {isLoading ? t('common.loading') : t('task.panel.count', { count: tasks.length })}
        </span>
        {canManage ? (
          <Button
            variant="secondary"
            className="flex items-center gap-1 rounded-pill px-2.5 py-1 text-[11px]"
            onClick={() => setCreateOpen(true)}
          >
            <Plus size={12} />
            {t('task.panel.create')}
          </Button>
        ) : null}
      </div>

      {isLoading ? (
        <div className="flex items-center gap-1.5 text-xs text-tertiary">
          <Loader2 size={13} className="animate-spin" />
          {t('common.loading')}
        </div>
      ) : isError ? (
        <p className="text-xs text-danger">{t('task.panel.loadFailed')}</p>
      ) : tasks.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-card border border-dashed border-line bg-surface px-4 py-8 text-center">
          <CalendarClock size={22} strokeWidth={1.4} className="text-tertiary" />
          <p className="text-[12px] text-tertiary">{t('task.panel.empty')}</p>
          {canManage ? (
            <Button
              variant="secondary"
              className="mt-1 flex items-center gap-1 rounded-pill px-2.5 py-1 text-[11px]"
              onClick={() => setCreateOpen(true)}
            >
              <Plus size={12} />
              {t('task.panel.create')}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              roomId={roomId}
              task={task}
              personaName={personaName}
              canManage={canManage}
              onChanged={invalidate}
            />
          ))}
        </div>
      )}

      {createOpen ? (
        <TaskCreateModal
          roomId={roomId}
          personas={personas}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false)
            invalidate()
          }}
        />
      ) : null}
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
    <div className="rounded-card border border-line bg-surface p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium text-content">{task.name}</div>
          {task.description ? (
            <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-tertiary">
              {task.description}
            </p>
          ) : null}
        </div>
        <span
          className={cn(
            'shrink-0 rounded-tag px-1.5 py-0.5 text-[10px]',
            task.enabled ? 'bg-success-soft text-success' : 'bg-muted text-tertiary',
          )}
        >
          {task.enabled ? t('task.panel.enabled') : t('task.panel.disabled')}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-tertiary">
        <span className="flex min-w-0 items-center gap-1">
          <Clock size={11} className="shrink-0" />
          <span className="truncate">{task.cronExpr}</span>
          <span className="shrink-0">{task.timezone}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1">
          <UserRound size={11} className="shrink-0" />
          <span className="truncate">{executorName ?? t('task.panel.noExecutor')}</span>
        </span>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        <span className="text-tertiary">
          {t('task.panel.nextRun')}
          <span className="ml-1 text-secondary">{nextLabel}</span>
        </span>
        {lastLabel ? (
          <span className="text-tertiary">
            {t('task.panel.lastRun')}
            <span className="ml-1 text-secondary">{lastLabel}</span>
          </span>
        ) : null}
        {task.lastRunStatus ? (
          <span className={cn('rounded-tag px-1.5 py-0.5 text-[10px]', TASK_STATUS_TONE[task.lastRunStatus])}>
            {t(`task.status.${task.lastRunStatus}`)}
          </span>
        ) : null}
      </div>

      {errorKey ? <div className="mt-1 text-[11px] text-danger">{t(errorKey)}</div> : null}

      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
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

/** 手动创建任务：配置项与草案确认保持一致，提交后直接落库 */
function TaskCreateModal({
  roomId,
  personas,
  onClose,
  onCreated,
}: {
  roomId: string
  personas: { id: string; name: string }[]
  onClose: () => void
  onCreated: () => void
}) {
  const { t } = useTranslation()
  const [state, setState] = useState(() => ({
    name: '',
    description: '',
    cronExpr: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    executorPersonaId: personas[0]?.id ?? '',
    reviewMode: 'none' as 'none' | 'persona' | 'human',
    reviewerPersonaId: '',
    catchUp: 'skip' as 'skip' | 'once',
    requireSummary: false,
    requireSources: false,
    requireDate: false,
    minItems: '',
  }))
  const [busy, setBusy] = useState(false)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const reviewerOptions = personas.filter((p) => p.id !== state.executorPersonaId)
  const canSubmit =
    state.name.trim().length > 0 &&
    state.description.trim().length > 0 &&
    state.cronExpr.trim().length > 0 &&
    state.timezone.trim().length > 0 &&
    state.executorPersonaId.length > 0 &&
    (state.reviewMode !== 'persona' || state.reviewerPersonaId.length > 0)

  async function submit() {
    if (!canSubmit || busy) return
    const outputSpec: TaskOutputSpec = {}
    if (state.requireSummary) outputSpec.requireSummary = true
    if (state.requireSources) outputSpec.requireSources = true
    if (state.requireDate) outputSpec.requireDate = true
    const minItems = Number.parseInt(state.minItems, 10)
    if (Number.isFinite(minItems) && minItems > 0) outputSpec.minItems = minItems
    const body: TaskCreateInput = {
      name: state.name.trim(),
      description: state.description.trim(),
      cronExpr: state.cronExpr.trim(),
      timezone: state.timezone.trim(),
      executorPersonaId: state.executorPersonaId,
      reviewMode: state.reviewMode,
      reviewerPersonaId: state.reviewMode === 'persona' ? state.reviewerPersonaId : null,
      catchUp: state.catchUp,
      outputSpec,
    }
    setBusy(true)
    setErrorKey(null)
    try {
      await api.createRoomTask(roomId, body)
      onCreated()
    } catch (err) {
      setErrorKey(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title={t('task.panel.createTitle')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!canSubmit || busy} onClick={() => void submit()}>
            {busy ? t('common.saving') : t('common.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-secondary">{t('task.panel.createHint')}</p>

        <Field label={t('task.field.name')} required>
          <Input
            value={state.name}
            onChange={(e) => setState((s) => ({ ...s, name: e.target.value }))}
          />
        </Field>

        <Field label={t('task.field.description')} required>
          <TextArea
            rows={3}
            value={state.description}
            placeholder={t('task.panel.descriptionPlaceholder')}
            onChange={(e) => setState((s) => ({ ...s, description: e.target.value }))}
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('task.field.cronExpr')} hint={t('task.panel.cronHint')} required>
            <Input
              value={state.cronExpr}
              placeholder={t('task.panel.cronPlaceholder')}
              onChange={(e) => setState((s) => ({ ...s, cronExpr: e.target.value }))}
            />
          </Field>
          <Field label={t('task.field.timezone')} required>
            <Input
              value={state.timezone}
              onChange={(e) => setState((s) => ({ ...s, timezone: e.target.value }))}
            />
          </Field>
        </div>

        <Field label={t('task.field.executor')} required>
          <Select
            value={state.executorPersonaId}
            onChange={(e) => setState((s) => ({ ...s, executorPersonaId: e.target.value }))}
            disabled={busy}
          >
            {personas.map((persona) => (
              <option key={persona.id} value={persona.id}>
                {persona.name}
              </option>
            ))}
          </Select>
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('task.field.review')}>
            <Select
              value={state.reviewMode}
              onChange={(e) =>
                setState((s) => ({ ...s, reviewMode: e.target.value as typeof s.reviewMode }))
              }
              disabled={busy}
            >
              <option value="none">{t('task.review.none')}</option>
              <option value="persona">{t('task.review.persona')}</option>
              <option value="human">{t('task.review.human')}</option>
            </Select>
          </Field>
          <Field label={t('task.field.catchUp')}>
            <Select
              value={state.catchUp}
              onChange={(e) =>
                setState((s) => ({ ...s, catchUp: e.target.value as typeof s.catchUp }))
              }
              disabled={busy}
            >
              <option value="skip">{t('task.catchUp.skip')}</option>
              <option value="once">{t('task.catchUp.once')}</option>
            </Select>
          </Field>
        </div>

        {state.reviewMode === 'persona' ? (
          <Field label={t('task.field.reviewer')} required>
            <Select
              value={state.reviewerPersonaId}
              onChange={(e) => setState((s) => ({ ...s, reviewerPersonaId: e.target.value }))}
              disabled={busy}
            >
              <option value="">{t('task.reviewerPlaceholder')}</option>
              {reviewerOptions.map((persona) => (
                <option key={persona.id} value={persona.id}>
                  {persona.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        <Field label={t('task.field.output')}>
          <div className="flex flex-col gap-2 rounded-button border border-line bg-page px-3 py-2">
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              <label className="flex items-center gap-1.5 text-[12px] text-secondary">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5"
                  checked={state.requireSummary}
                  onChange={(e) => setState((s) => ({ ...s, requireSummary: e.target.checked }))}
                />
                {t('task.output.summary')}
              </label>
              <label className="flex items-center gap-1.5 text-[12px] text-secondary">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5"
                  checked={state.requireSources}
                  onChange={(e) => setState((s) => ({ ...s, requireSources: e.target.checked }))}
                />
                {t('task.output.sources')}
              </label>
              <label className="flex items-center gap-1.5 text-[12px] text-secondary">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5"
                  checked={state.requireDate}
                  onChange={(e) => setState((s) => ({ ...s, requireDate: e.target.checked }))}
                />
                {t('task.output.date')}
              </label>
            </div>
            <Input
              type="number"
              min={0}
              value={state.minItems}
              placeholder={t('task.panel.outputMinItems')}
              onChange={(e) => setState((s) => ({ ...s, minItems: e.target.value }))}
            />
          </div>
        </Field>

        {errorKey ? <p className="text-[13px] text-danger">{t(errorKey)}</p> : null}
      </div>
    </Modal>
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
