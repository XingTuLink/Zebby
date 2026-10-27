import { useTranslation } from 'react-i18next'
import { Bot, UserMinus, UserRound } from 'lucide-react'
import type { RoomMemberDto } from '@zebby/shared'
import { cn } from '../../components/ui.js'
import type { PresenceMap, SeatRole } from './types.js'

const SEAT_LABEL_KEY: Record<
  SeatRole,
  'rooms.seatFacilitator' | 'rooms.seatClerk' | 'rooms.seatDraftsperson'
> = {
  facilitator: 'rooms.seatFacilitator',
  clerk: 'rooms.seatClerk',
  draftsperson: 'rooms.seatDraftsperson',
}

export interface MembersPanelProps {
  members: RoomMemberDto[]
  presence: PresenceMap
  /** 房主可移出真人与分身在席成员 */
  isHost: boolean
  /** 当前账号/访客自己的席位 id；房主本人不可被移出 */
  selfMemberId: string | null
  kickBusyId: string | null
  onKick: (member: RoomMemberDto) => void
}

/** 在线成员列表：真人按在线态展示，分身标注职能；房主可移出在席成员 */
export function MembersPanel({
  members,
  presence,
  isHost,
  selfMemberId,
  kickBusyId,
  onKick,
}: MembersPanelProps) {
  const { t } = useTranslation()
  const statusOf = (m: RoomMemberDto) => presence[m.id] ?? (m.online ? 'online' : 'offline')
  // 在线统计只算真人，分身不算（分身一直"在线"没意义）
  const humans = members.filter((m) => m.memberKind === 'human')
  const onlineCount = humans.filter((m) => {
    const status = statusOf(m)
    return status === 'online' || status === 'typing'
  }).length
  const personas = members.filter((m) => m.memberKind === 'persona')

  const renderRow = (m: RoomMemberDto) => {
    const status = statusOf(m)
    const canKick = isHost && m.id !== selfMemberId
    return (
      <div
        key={m.id}
        className="flex items-center gap-2 rounded-card border border-line px-2.5 py-2"
      >
        <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-muted text-tertiary">
          {m.memberKind === 'persona' ? (
            <Bot size={14} strokeWidth={1.5} />
          ) : (
            <UserRound size={14} strokeWidth={1.5} />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px]">{m.displayName}</span>
        {m.isTempVisitor ? (
          <span className="flex-none rounded-tag bg-muted px-1 text-[10px] text-tertiary">
            {t('rooms.memberVisitor')}
          </span>
        ) : null}
        {m.seatRole ? (
          <span className="flex-none rounded-tag bg-accent-soft px-1 text-[10px] text-accent">
            {t(SEAT_LABEL_KEY[m.seatRole])}
          </span>
        ) : null}
        <span
          className={cn(
            'h-1.5 w-1.5 flex-none rounded-full',
            status === 'typing'
              ? 'bg-accent'
              : status === 'online'
                ? 'bg-success'
                : status === 'reconnecting'
                  ? 'animate-pulse bg-accent'
                  : 'bg-tertiary',
          )}
          title={t(
            status === 'typing'
              ? 'rooms.presenceTyping'
              : status === 'online'
                ? 'rooms.presenceOnline'
                : status === 'reconnecting'
                  ? 'rooms.presenceReconnecting'
                  : 'rooms.presenceOffline',
          )}
        />
        {canKick ? (
          <button
            type="button"
            disabled={kickBusyId === m.id}
            onClick={() => onKick(m)}
            title={t('rooms.kickMember')}
            aria-label={t('rooms.kickMember')}
            className="flex-none rounded-button p-1 text-tertiary transition-colors hover:bg-muted hover:text-danger disabled:opacity-50"
          >
            <UserMinus size={14} strokeWidth={1.5} />
          </button>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-[11px] text-tertiary">
        <span>{t('rooms.membersHint')}</span>
        <span>{t('rooms.membersOnline', { online: onlineCount, total: humans.length })}</span>
      </div>
      <section className="flex flex-col gap-1.5">
        <p className="text-[11px] font-medium text-tertiary">{t('rooms.membersHumans')}</p>
        {humans.length === 0 ? (
          <p className="py-2 text-center text-xs text-tertiary">{t('rooms.membersEmpty')}</p>
        ) : (
          humans.map(renderRow)
        )}
      </section>
      {personas.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <p className="text-[11px] font-medium text-tertiary">{t('rooms.membersPersonas')}</p>
          {personas.map(renderRow)}
        </section>
      ) : null}
    </div>
  )
}
