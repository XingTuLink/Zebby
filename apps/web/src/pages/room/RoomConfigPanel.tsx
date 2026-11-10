import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, MessagesSquare, Search, Terminal, Wrench } from 'lucide-react'
import {
  PLAN_MAX_DURATION_MINUTES_DEFAULT,
  PLAN_TOOL_ROUNDS_DEFAULT,
  TOOL_CALLS_PER_ROUND_DEFAULT,
  TOOL_ROUNDS_DEFAULT,
  type Persona,
  type RoomShellSettings,
} from '@zebby/shared'
import { DirectoryPicker } from '../../components/DirectoryPicker.js'
import { cn } from '../../components/ui.js'
import { isTauriRuntime } from '../../lib/tauri.js'
import type { ReplyMode } from './Composer.js'

type ShellPolicy = NonNullable<RoomShellSettings['policy']>

export interface RoomConfigPanelProps {
  isMeetingRoom: boolean
  isClosed: boolean
  /** 自由模式的自动应答方式 */
  replyMode: ReplyMode
  onReplyModeChange: (mode: ReplyMode) => void
  /** 闲聊并行取人上限与收口总结分身 */
  parallelMax: number
  onParallelMaxChange: (value: number) => void
  summaryPersonaId: string | null
  onSummaryPersonaChange: (personaId: string | null) => void
  /** 会议编排策略与单轮批量点名上限 */
  meetingStrategy: 'auto' | 'debate' | 'split'
  onMeetingStrategyChange: (strategy: 'auto' | 'debate' | 'split') => void
  maxParallelCallOns: number
  onMaxParallelCallOnsChange: (value: number) => void
  /** 在席分身：总结分身选择器只列本房可用的人 */
  seatedPersonas: Persona[]
  /** 工作区资料检索（缺省开启） */
  autoRetrieval: boolean
  onToggleAutoRetrieval: () => void
  /** 外部工具总开关与单条发言额度 */
  toolsEnabled: boolean
  onToggleTools: () => void
  toolMaxRounds: number
  toolCallsPerRound: number
  onToolLimitChange: (patch: { maxRounds?: number; calls?: number }) => void
  /** 整个计划的工具轮总数与总时长：跨步骤共享 */
  planToolMaxRounds: number
  planMaxDurationMinutes: number
  onPlanBudgetChange: (patch: { toolRounds?: number; durationMinutes?: number }) => void
  /** 运行日志诊断（默认关闭，仅管理员可用） */
  diagnosticsEnabled: boolean
  onToggleDiagnostics: () => void
  /** 命令执行（shell）开关、写入边界与项目目录绑定 */
  shellEnabled: boolean
  shellPolicy: ShellPolicy
  shellWorkspacePath: string
  shellBusy: boolean
  onToggleShell: () => void
  onShellPolicyChange: (policy: ShellPolicy) => void
  onPickWorkspace: () => void
  onBindWorkspace: (path: string) => void
  onUnbindWorkspace: () => void
}

/** 右栏「这桌配置」：把应答方式、资料检索与外部工具收在一处 */
export function RoomConfigPanel({
  isMeetingRoom,
  isClosed,
  replyMode,
  onReplyModeChange,
  parallelMax,
  onParallelMaxChange,
  summaryPersonaId,
  onSummaryPersonaChange,
  meetingStrategy,
  onMeetingStrategyChange,
  maxParallelCallOns,
  onMaxParallelCallOnsChange,
  seatedPersonas,
  autoRetrieval,
  onToggleAutoRetrieval,
  toolsEnabled,
  onToggleTools,
  toolMaxRounds,
  toolCallsPerRound,
  onToolLimitChange,
  planToolMaxRounds,
  planMaxDurationMinutes,
  onPlanBudgetChange,
  diagnosticsEnabled,
  onToggleDiagnostics,
  shellEnabled,
  shellPolicy,
  shellWorkspacePath,
  shellBusy,
  onToggleShell,
  onShellPolicyChange,
  onPickWorkspace,
  onBindWorkspace,
  onUnbindWorkspace,
}: RoomConfigPanelProps) {
  const { t } = useTranslation()
  const [roundsDraft, setRoundsDraft] = useState(String(toolMaxRounds))
  const [callsDraft, setCallsDraft] = useState(String(toolCallsPerRound))
  const [planRoundsDraft, setPlanRoundsDraft] = useState(String(planToolMaxRounds))
  const [planMinutesDraft, setPlanMinutesDraft] = useState(String(planMaxDurationMinutes))
  const [parallelDraft, setParallelDraft] = useState(String(parallelMax))
  const [callOnDraft, setCallOnDraft] = useState(String(maxParallelCallOns))
  const [pickerOpen, setPickerOpen] = useState(false)
  useEffect(() => setRoundsDraft(String(toolMaxRounds)), [toolMaxRounds])
  useEffect(() => setCallsDraft(String(toolCallsPerRound)), [toolCallsPerRound])
  useEffect(() => setPlanRoundsDraft(String(planToolMaxRounds)), [planToolMaxRounds])
  useEffect(() => setPlanMinutesDraft(String(planMaxDurationMinutes)), [planMaxDurationMinutes])
  useEffect(() => setParallelDraft(String(parallelMax)), [parallelMax])
  useEffect(() => setCallOnDraft(String(maxParallelCallOns)), [maxParallelCallOns])
  const canPickDir = isTauriRuntime()

  function commitLimit(kind: 'maxRounds' | 'calls', raw: string, max: number, current: number) {
    const parsed = Number.parseInt(raw, 10)
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(1, parsed)) : current
    if (kind === 'maxRounds') setRoundsDraft(String(value))
    else setCallsDraft(String(value))
    if (value !== current) onToolLimitChange({ [kind]: value })
  }

  /** 计划级预算：工具轮总数与总时长，跨步骤共享一份 */
  function commitPlanBudget(
    kind: 'toolRounds' | 'durationMinutes',
    raw: string,
    max: number,
    current: number,
  ) {
    const parsed = Number.parseInt(raw, 10)
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(1, parsed)) : current
    if (kind === 'toolRounds') setPlanRoundsDraft(String(value))
    else setPlanMinutesDraft(String(value))
    if (value !== current) onPlanBudgetChange({ [kind]: value })
  }

  /** 并行人数类输入：失焦或回车时收敛到范围内并提交 */
  function commitCount(
    raw: string,
    max: number,
    current: number,
    setDraft: (value: string) => void,
    commit: (value: number) => void,
  ) {
    const parsed = Number.parseInt(raw, 10)
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(1, parsed)) : current
    setDraft(String(value))
    if (value !== current) commit(value)
  }

  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-[11px] text-tertiary">{t('rooms.tableConfigHint')}</p>

      {!isMeetingRoom ? (
        <section className="rounded-card border border-line p-2.5">
          <p className="text-[12px] font-medium text-primary">{t('rooms.configReplyMode')}</p>
          <p className="mt-0.5 text-[11px] text-tertiary">{t('rooms.replyModeHint')}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <TogglePill
              active={replyMode === 'round'}
              disabled={isClosed}
              onClick={() => onReplyModeChange(replyMode === 'round' ? 'off' : 'round')}
              label={t('rooms.autoReply')}
              title={t('rooms.autoReplyHint')}
            />
            <TogglePill
              active={replyMode === 'parallel'}
              disabled={isClosed}
              onClick={() => onReplyModeChange(replyMode === 'parallel' ? 'off' : 'parallel')}
              icon={<MessagesSquare size={14} strokeWidth={1.5} />}
              label={t('rooms.invokeAll')}
              title={t('rooms.invokeHint')}
            />
          </div>
          {replyMode === 'parallel' ? (
            <div className="mt-2 flex flex-col gap-2 border-t border-line pt-2">
              <label
                className="flex items-center justify-between gap-2 text-[11px] text-tertiary"
                title={t('rooms.parallelMaxHint')}
              >
                {t('rooms.parallelMax')}
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={parallelDraft}
                  disabled={isClosed}
                  onChange={(e) => setParallelDraft(e.target.value)}
                  onBlur={() =>
                    commitCount(parallelDraft, 10, parallelMax, setParallelDraft, onParallelMaxChange)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  }}
                  className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
                />
              </label>
              <label
                className="flex items-center justify-between gap-2 text-[11px] text-tertiary"
                title={t('rooms.summaryPersonaHint')}
              >
                {t('rooms.summaryPersona')}
                <select
                  value={summaryPersonaId ?? ''}
                  disabled={isClosed}
                  onChange={(e) => onSummaryPersonaChange(e.target.value || null)}
                  className="h-7 max-w-[150px] rounded-button border border-line bg-surface px-1.5 text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
                >
                  <option value="">{t('rooms.summaryPersonaNone')}</option>
                  {seatedPersonas.map((persona) => (
                    <option key={persona.id} value={persona.id}>
                      {persona.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
        </section>
      ) : null}

      {isMeetingRoom ? (
        <section className="rounded-card border border-line p-2.5">
          <p className="text-[12px] font-medium text-primary">{t('rooms.meetingOrchestration')}</p>
          <p className="mt-0.5 text-[11px] text-tertiary">{t('rooms.meetingOrchestrationHint')}</p>
          <div className="mt-2 flex flex-col gap-2">
            <label
              className="flex items-center justify-between gap-2 text-[11px] text-tertiary"
              title={t('rooms.meetingStrategyHint')}
            >
              {t('rooms.meetingStrategy')}
              <select
                value={meetingStrategy}
                disabled={isClosed}
                onChange={(e) =>
                  onMeetingStrategyChange(e.target.value as 'auto' | 'debate' | 'split')
                }
                className="h-7 rounded-button border border-line bg-surface px-1.5 text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
              >
                <option value="auto">{t('rooms.meetingStrategyAuto')}</option>
                <option value="debate">{t('rooms.meetingStrategyDebate')}</option>
                <option value="split">{t('rooms.meetingStrategySplit')}</option>
              </select>
            </label>
            <label
              className="flex items-center justify-between gap-2 text-[11px] text-tertiary"
              title={t('rooms.maxParallelCallOnsHint')}
            >
              {t('rooms.maxParallelCallOns')}
              <input
                type="number"
                min={1}
                max={5}
                value={callOnDraft}
                disabled={isClosed}
                onChange={(e) => setCallOnDraft(e.target.value)}
                onBlur={() =>
                  commitCount(
                    callOnDraft,
                    5,
                    maxParallelCallOns,
                    setCallOnDraft,
                    onMaxParallelCallOnsChange,
                  )
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
                className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
              />
            </label>
          </div>
        </section>
      ) : null}

      <section className="rounded-card border border-line p-2.5">
        <SwitchRow
          icon={<Search size={15} strokeWidth={1.5} />}
          label={t('rooms.autoRetrieval')}
          hint={t('rooms.autoRetrievalHint')}
          active={autoRetrieval}
          disabled={isClosed}
          onToggle={onToggleAutoRetrieval}
        />
      </section>

      <section className="rounded-card border border-line p-2.5">
        <SwitchRow
          icon={<Wrench size={15} strokeWidth={1.5} />}
          label={t('rooms.toolsEnabled')}
          hint={t('rooms.toolsEnabledHint')}
          active={toolsEnabled}
          disabled={isClosed}
          onToggle={onToggleTools}
        />
        {toolsEnabled ? (
          <>
            <div className="mt-2 flex items-center gap-3 border-t border-line pt-2 text-[11px] text-tertiary">
              <label
                className="flex items-center gap-1.5"
                title={t('rooms.toolRoundsHint', { rounds: TOOL_ROUNDS_DEFAULT })}
              >
                {t('rooms.toolRounds')}
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={roundsDraft}
                  disabled={isClosed}
                  onChange={(e) => setRoundsDraft(e.target.value)}
                  onBlur={() => commitLimit('maxRounds', roundsDraft, 200, toolMaxRounds)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  }}
                  className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
                />
              </label>
              <label
                className="flex items-center gap-1.5"
                title={t('rooms.toolCallsHint', { calls: TOOL_CALLS_PER_ROUND_DEFAULT })}
              >
                {t('rooms.toolCalls')}
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={callsDraft}
                  disabled={isClosed}
                  onChange={(e) => setCallsDraft(e.target.value)}
                  onBlur={() => commitLimit('calls', callsDraft, 200, toolCallsPerRound)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  }}
                  className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
                />
              </label>
            </div>
            <div className="mt-2 flex items-center gap-3 border-t border-line pt-2 text-[11px] text-tertiary">
              <label
                className="flex items-center gap-1.5"
                title={t('rooms.planToolRoundsHint', { rounds: PLAN_TOOL_ROUNDS_DEFAULT })}
              >
                {t('rooms.planToolRounds')}
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={planRoundsDraft}
                  disabled={isClosed}
                  onChange={(e) => setPlanRoundsDraft(e.target.value)}
                  onBlur={() =>
                    commitPlanBudget('toolRounds', planRoundsDraft, 200, planToolMaxRounds)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  }}
                  className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
                />
              </label>
              <label
                className="flex items-center gap-1.5"
                title={t('rooms.planMaxDurationHint', {
                  minutes: PLAN_MAX_DURATION_MINUTES_DEFAULT,
                })}
              >
                {t('rooms.planMaxDuration')}
                <input
                  type="number"
                  min={1}
                  max={600}
                  value={planMinutesDraft}
                  disabled={isClosed}
                  onChange={(e) => setPlanMinutesDraft(e.target.value)}
                  onBlur={() =>
                    commitPlanBudget(
                      'durationMinutes',
                      planMinutesDraft,
                      600,
                      planMaxDurationMinutes,
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  }}
                  className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
                />
              </label>
            </div>
          </>
        ) : null}
      </section>

      <section className="rounded-card border border-line p-2.5">
        <SwitchRow
          icon={<FileText size={15} strokeWidth={1.5} />}
          label={t('rooms.diagnosticsEnabled')}
          hint={t('rooms.diagnosticsEnabledHint')}
          active={diagnosticsEnabled}
          disabled={isClosed}
          onToggle={onToggleDiagnostics}
        />
      </section>

      <section className="rounded-card border border-line p-2.5">
        <SwitchRow
          icon={<Terminal size={15} strokeWidth={1.5} />}
          label={t('rooms.shellEnabled')}
          hint={t('rooms.shellEnabledHint')}
          active={shellEnabled}
          disabled={isClosed || shellBusy}
          onToggle={onToggleShell}
        />
        {shellEnabled ? (
          <div className="mt-2 flex flex-col gap-2 border-t border-line pt-2">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-tertiary">{t('rooms.shellWorkspace')}</span>
              <div className="flex items-center gap-1.5">
                <span
                  className="h-7 min-w-0 flex-1 truncate rounded-button border border-line bg-surface px-2 py-1 text-xs text-primary"
                  title={shellWorkspacePath || t('rooms.shellManaged')}
                >
                  {shellWorkspacePath || t('rooms.shellManaged')}
                </span>
                <SmallButton
                  disabled={isClosed || shellBusy}
                  onClick={() => (canPickDir ? onPickWorkspace() : setPickerOpen(true))}
                >
                  {t('rooms.shellPickDir')}
                </SmallButton>
                {shellWorkspacePath ? (
                  <SmallButton disabled={isClosed || shellBusy} onClick={onUnbindWorkspace}>
                    {t('rooms.shellUnbind')}
                  </SmallButton>
                ) : null}
              </div>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-tertiary">
              {t('rooms.shellPolicy')}
              <select
                value={shellPolicy}
                disabled={isClosed || shellBusy}
                onChange={(e) => onShellPolicyChange(e.target.value as ShellPolicy)}
                className="h-7 rounded-button border border-line bg-surface px-1.5 text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
              >
                <option value="workspace-write">{t('rooms.shellPolicyWorkspace')}</option>
                <option value="read-only">{t('rooms.shellPolicyReadOnly')}</option>
                <option value="danger-full-access">{t('rooms.shellPolicyFull')}</option>
              </select>
            </label>
            <p className="text-[11px] leading-snug text-tertiary">{t('rooms.shellWarning')}</p>
          </div>
        ) : null}
      </section>

      <DirectoryPicker
        open={pickerOpen}
        initialPath={shellWorkspacePath}
        onClose={() => setPickerOpen(false)}
        onPick={(path) => {
          setPickerOpen(false)
          onBindWorkspace(path)
        }}
      />
    </div>
  )
}

function TogglePill({
  active,
  disabled,
  onClick,
  icon,
  label,
  title,
}: {
  active: boolean
  disabled: boolean
  onClick: () => void
  icon?: React.ReactNode
  label: string
  title: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={title}
      className={cn(
        'flex items-center gap-1.5 rounded-button border px-2.5 py-1 text-xs transition-colors duration-[180ms] disabled:opacity-50',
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

function SmallButton({
  children,
  disabled,
  onClick,
}: {
  children: React.ReactNode
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex-none rounded-button border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
    >
      {children}
    </button>
  )
}

function SwitchRow({
  icon,
  label,
  hint,
  active,
  disabled,
  onToggle,
}: {
  icon: React.ReactNode
  label: string
  hint: string
  active: boolean
  disabled: boolean
  onToggle: () => void
}) {
  return (
    <div className="flex items-start gap-2 overflow-hidden">
      <span className="mt-0.5 flex-none text-tertiary">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-medium text-primary">{label}</p>
        <p className="mt-0.5 text-[11px] leading-snug text-tertiary">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={active}
        aria-label={label}
        disabled={disabled}
        onClick={onToggle}
        className={cn(
          'relative mt-0.5 h-5 w-9 flex-none rounded-pill transition-colors duration-[180ms] disabled:opacity-50',
          active ? 'bg-switch-on' : 'bg-switch-off',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 h-4 w-4 rounded-full bg-switch-thumb shadow-card transition-all duration-[180ms]',
            active ? 'left-[18px]' : 'left-[2px]',
          )}
        />
      </button>
    </div>
  )
}
