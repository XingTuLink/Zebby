import { useTranslation } from 'react-i18next'
import type { RoomMemberDto } from '@zebby/shared'
import { PersonaSignals } from '../../components/PersonaSignals.js'
import type { SeatRole } from './types.js'

export interface SeatsPanelProps {
  members: RoomMemberDto[]
  isClosed: boolean
  busy: boolean
  onChange: (memberId: string, seatRole: SeatRole | null) => void
  personaTotals?: Record<string, { flowers: number; tomatoes: number }>
}

export function SeatsPanel({ members, isClosed, busy, onChange, personaTotals }: SeatsPanelProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] text-tertiary">{t('rooms.seatsHint')}</p>
      {members.length === 0 ? (
        <p className="py-4 text-center text-xs text-tertiary">{t('rooms.seatsEmpty')}</p>
      ) : (
        members.map((m) => (
          <div key={m.id} className="flex flex-col gap-1.5 rounded-card border border-line px-2.5 py-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[13px]">{m.displayName}</span>
              <select
                value={m.seatRole ?? ''}
                disabled={isClosed || busy}
                onChange={(e) => onChange(m.id, (e.target.value || null) as SeatRole | null)}
                className="rounded-tag border border-line bg-surface px-2 py-1 text-xs text-content outline-none focus:border-accent disabled:opacity-50"
              >
                <option value="">{t('rooms.seatUnassigned')}</option>
                <option value="facilitator">{t('rooms.seatFacilitator')}</option>
                <option value="clerk">{t('rooms.seatClerk')}</option>
                <option value="draftsperson">{t('rooms.seatDraftsperson')}</option>
              </select>
            </div>
            {m.personaId ? (
              <PersonaSignals
                personaId={m.personaId}
                compact
                canVote={!isClosed}
                liveTotals={personaTotals?.[m.personaId]}
              />
            ) : null}
          </div>
        ))
      )}
    </div>
  )
}
