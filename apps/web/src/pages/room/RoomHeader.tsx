import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, CircleStop, Hand, Users } from 'lucide-react'
import type { Persona, RoomMemberDto } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { Badge, Button } from '../../components/ui.js'
import { cn } from '../../components/ui.js'
import type { PresenceMap, SeatRole } from './types.js'

const SEAT_LABEL_KEY: Record<SeatRole, 'rooms.seatFacilitator' | 'rooms.seatClerk' | 'rooms.seatDraftsperson'> = {
  facilitator: 'rooms.seatFacilitator',
  clerk: 'rooms.seatClerk',
  draftsperson: 'rooms.seatDraftsperson',
}

export interface RoomHeaderProps {
  title: string
  isClosed: boolean
  connected: boolean
  personaMembers: RoomMemberDto[]
  personaById: Map<string, Persona>
  presence: PresenceMap
  streamingCount: number
  onInvokePersona: (personaId: string) => void
  onAbort: () => void
  onClose: () => void
}

export function RoomHeader({
  title,
  isClosed,
  connected,
  personaMembers,
  personaById,
  presence,
  streamingCount,
  onInvokePersona,
  onAbort,
  onClose,
}: RoomHeaderProps) {
  const { t } = useTranslation()

  return (
    <header className="flex items-center gap-3 border-b border-line px-6 py-3.5">
      <Link
        to="/"
        className="rounded-button p-1.5 text-secondary transition-colors hover:bg-muted hover:text-content"
        aria-label={t('rooms.backToList')}
      >
        <ArrowLeft size={18} strokeWidth={1.5} />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-[16px]">{title}</h1>
          {isClosed ? (
            <Badge>{t('rooms.statusClosed')}</Badge>
          ) : (
            <Badge tone="success">{t('rooms.statusOpen')}</Badge>
          )}
          {!connected ? <Badge tone="danger">{t('rooms.reconnecting')}</Badge> : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <Users size={13} strokeWidth={1.5} className="text-tertiary" />
          {personaMembers.map((m) => {
            const persona = m.personaId ? personaById.get(m.personaId) : undefined
            const state = presence[m.id]
            return (
              <button
                key={m.id}
                type="button"
                disabled={isClosed}
                onClick={() => m.personaId && onInvokePersona(m.personaId)}
                title={t('rooms.invokePersona', { name: m.displayName })}
                className={cn(
                  'flex items-center gap-1.5 rounded-pill border px-2 py-0.5 text-xs transition-colors duration-[180ms]',
                  isClosed
                    ? 'border-line text-tertiary'
                    : 'border-line text-secondary hover:border-accent hover:text-accent',
                )}
              >
                <Avatar avatarRef={persona?.avatarRef ?? null} size={18} />
                <span>{m.displayName}</span>
                {m.seatRole ? (
                  <span className="rounded-tag bg-accent-soft px-1 text-[10px] text-accent">
                    {t(SEAT_LABEL_KEY[m.seatRole as SeatRole])}
                  </span>
                ) : null}
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    state === 'typing'
                      ? 'bg-accent'
                      : state === 'online'
                        ? 'bg-success'
                        : state === 'reconnecting'
                          ? 'animate-pulse bg-accent'
                          : 'bg-tertiary',
                  )}
                />
              </button>
            )
          })}
        </div>
      </div>
      {streamingCount > 0 ? (
        <Button variant="danger" onClick={onAbort}>
          <CircleStop size={15} strokeWidth={1.5} />
          {t('rooms.abortAll')}
        </Button>
      ) : null}
      {!isClosed ? (
        <Button variant="ghost" onClick={onClose}>
          {t('rooms.closeRoom')}
        </Button>
      ) : null}
    </header>
  )
}

/** 发言/举手队列条：顺序对全员可见 */
export function QueueBar({
  speakNames,
  handEntries,
}: {
  speakNames: string[]
  handEntries: Array<{ id: string; name: string }>
}) {
  const { t } = useTranslation()
  if (speakNames.length === 0 && handEntries.length === 0) return null

  return (
    <div className="border-b border-line bg-muted/40 px-6 py-1.5">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {speakNames.length > 0 ? (
          <span className="flex items-center gap-1.5 text-secondary">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            {t('rooms.speakingNow')}
            <span className="font-medium">{speakNames.join(t('common.nameSeparator'))}</span>
          </span>
        ) : null}
        {handEntries.length > 0 ? (
          <span className="flex items-center gap-1.5 text-tertiary">
            <Hand size={12} strokeWidth={1.6} />
            {t('rooms.handsRaised')}
            <span className="font-medium">
              {handEntries.map((h) => h.name).join(t('common.nameSeparator'))}
            </span>
          </span>
        ) : null}
      </div>
    </div>
  )
}
