import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MessagesSquare, Search, UserPlus, Wrench } from 'lucide-react'
import type { Persona } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { cn } from '../../components/ui.js'
import type { ReplyMode } from './Composer.js'

export interface RoomConfigPanelProps {
  isMeetingRoom: boolean
  isClosed: boolean
  /** 自由模式的自动应答方式 */
  replyMode: ReplyMode
  onReplyModeChange: (mode: ReplyMode) => void
  /** 工作区资料检索（缺省开启） */
  autoRetrieval: boolean
  onToggleAutoRetrieval: () => void
  /** 外部工具总开关与单条发言额度 */
  toolsEnabled: boolean
  onToggleTools: () => void
  toolMaxRounds: number
  toolCallsPerRound: number
  onToolLimitChange: (patch: { maxRounds?: number; calls?: number }) => void
  /** 尚未入席的分身 */
  inviteCandidates: Persona[]
  inviteBusyId: string | null
  inviteError: string | null
  onInvite: (personaId: string) => void
}

/** 右栏「这桌配置」：把应答方式、资料检索、外部工具与邀请入席收在一处 */
export function RoomConfigPanel({
  isMeetingRoom,
  isClosed,
  replyMode,
  onReplyModeChange,
  autoRetrieval,
  onToggleAutoRetrieval,
  toolsEnabled,
  onToggleTools,
  toolMaxRounds,
  toolCallsPerRound,
  onToolLimitChange,
  inviteCandidates,
  inviteBusyId,
  inviteError,
  onInvite,
}: RoomConfigPanelProps) {
  const { t } = useTranslation()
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
          <div className="mt-2 flex items-center gap-3 border-t border-line pt-2 text-[11px] text-tertiary">
            <label className="flex items-center gap-1.5" title={t('rooms.toolRoundsHint')}>
              {t('rooms.toolRounds')}
              <input
                type="number"
                min={1}
                max={5}
                value={roundsDraft}
                disabled={isClosed}
                onChange={(e) => setRoundsDraft(e.target.value)}
                onBlur={() => commitLimit('maxRounds', roundsDraft, 5, toolMaxRounds)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
                className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
              />
            </label>
            <label className="flex items-center gap-1.5" title={t('rooms.toolCallsHint')}>
              {t('rooms.toolCalls')}
              <input
                type="number"
                min={1}
                max={8}
                value={callsDraft}
                disabled={isClosed}
                onChange={(e) => setCallsDraft(e.target.value)}
                onBlur={() => commitLimit('calls', callsDraft, 8, toolCallsPerRound)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
                className="h-6 w-14 rounded-button border border-line bg-surface px-1 text-center text-xs text-primary outline-none focus:border-accent disabled:opacity-50"
              />
            </label>
          </div>
        ) : null}
      </section>

      <section className="rounded-card border border-line p-2.5">
        <div className="flex items-center gap-1.5">
          <UserPlus size={15} strokeWidth={1.5} className="text-tertiary" />
          <p className="text-[12px] font-medium text-primary">{t('rooms.configPersonas')}</p>
        </div>
        <p className="mt-0.5 text-[11px] text-tertiary">{t('rooms.configPersonasHint')}</p>
        {inviteError ? (
          <p className="mt-1.5 rounded-tag bg-danger-soft px-2 py-1 text-[11px] text-danger">
            {inviteError}
          </p>
        ) : null}
        {inviteCandidates.length === 0 ? (
          <p className="py-3 text-center text-[11px] text-tertiary">{t('rooms.configPersonasEmpty')}</p>
        ) : (
          <div className="mt-2 flex flex-col gap-1">
            {inviteCandidates.map((persona) => (
              <div
                key={persona.id}
                className="flex items-center gap-2 rounded-tag border border-line px-2 py-1.5"
              >
                <Avatar avatarRef={persona.avatarRef} size={22} className="rounded-full" />
                <span className="min-w-0 flex-1 truncate text-[12px]">{persona.name}</span>
                <button
                  type="button"
                  disabled={isClosed || inviteBusyId !== null}
                  onClick={() => onInvite(persona.id)}
                  className="flex-none rounded-button border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
                >
                  {inviteBusyId === persona.id
                    ? t('rooms.configPersonaInviting')
                    : t('rooms.configPersonaInvite')}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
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
    <div className="flex items-start gap-2">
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
          'relative mt-0.5 h-5 w-9 flex-none rounded-pill border transition-colors duration-[180ms] disabled:opacity-50',
          active ? 'border-accent bg-accent' : 'border-line bg-muted',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow-card transition-transform duration-[180ms]',
            active ? 'translate-x-[18px]' : 'translate-x-0.5',
          )}
        />
      </button>
    </div>
  )
}
