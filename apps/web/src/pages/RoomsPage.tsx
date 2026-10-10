import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { MessagesSquare, Plus } from 'lucide-react'
import { api, ApiError } from '../lib/api.js'
import { PageHeader } from '../App.js'
import { Badge, Button, EmptyState, Field, Input, Modal } from '../components/ui.js'
import { cn } from '../components/ui.js'
import type { SeatRole } from '@zebby/shared'

type RoomMode = 'free' | 'meeting'
type SeatAssign = Partial<Record<SeatRole, string>>
/** 会议房客观收尾条件；留空字段不下发 */
interface RoomLimits {
  maxRounds?: number
  budgetTokens?: number
  maxDurationMinutes?: number
}
const SEAT_KEYS: SeatRole[] = ['facilitator', 'clerk', 'draftsperson']

export function RoomsPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)

  const roomsQuery = useQuery({ queryKey: ['rooms'], queryFn: api.listRooms })
  const personasQuery = useQuery({ queryKey: ['personas'], queryFn: api.listPersonas })

  const createMutation = useMutation({
    mutationFn: (input: {
      title: string
      mode: RoomMode
      personaIds: string[]
      seatRoles?: SeatAssign
      limits?: RoomLimits
    }) =>
      api.createRoom({
        title: input.title,
        mode: input.mode,
        personaIds: input.personaIds,
        ...(input.mode === 'meeting' ? { seatRoles: input.seatRoles } : {}),
        ...(input.mode === 'meeting' && input.limits?.maxRounds
          ? { maxRounds: input.limits.maxRounds }
          : {}),
        ...(input.mode === 'meeting' && input.limits?.budgetTokens
          ? { budgetTokens: input.limits.budgetTokens }
          : {}),
        ...(input.mode === 'meeting' && input.limits?.maxDurationMinutes
          ? { settings: { maxDurationMinutes: input.limits.maxDurationMinutes } }
          : {}),
      }),
    onSuccess: (detail) => {
      void queryClient.invalidateQueries({ queryKey: ['rooms'] })
      setCreating(false)
      navigate(`/rooms/${detail.room.id}`)
    },
  })

  return (
    <>
      <PageHeader
        title={t('rooms.title')}
        subtitle={t('rooms.subtitle')}
        action={
          <Button onClick={() => setCreating(true)}>
            <Plus size={16} strokeWidth={1.5} />
            {t('rooms.new')}
          </Button>
        }
      />

      {roomsQuery.isLoading ? (
        <p className="text-sm text-secondary">{t('common.loading')}</p>
      ) : roomsQuery.data && roomsQuery.data.rooms.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {roomsQuery.data.rooms.map((room) => (
            <button
              key={room.id}
              type="button"
              onClick={() => navigate(`/rooms/${room.id}`)}
              className="zb-card flex flex-col gap-2 p-4 text-left transition-transform duration-[180ms] ease-[var(--ease)] hover:-translate-y-0.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[15px] font-medium">{room.title}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {room.mode === 'meeting' ? (
                    <Badge tone="accent">{t('rooms.modeMeeting')}</Badge>
                  ) : (
                    <Badge>{t('rooms.modeFree')}</Badge>
                  )}
                  {room.status === 'open' ? (
                    <Badge tone="success">{t('rooms.statusOpen')}</Badge>
                  ) : (
                    <Badge>{t('rooms.statusClosed')}</Badge>
                  )}
                </span>
              </div>
              <span className="text-xs text-tertiary">
                {new Date(room.createdAt).toLocaleString()}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<MessagesSquare size={32} strokeWidth={1.25} />}
          text={t('rooms.empty')}
          action={
            <Button onClick={() => setCreating(true)}>
              <Plus size={16} strokeWidth={1.5} />
              {t('rooms.new')}
            </Button>
          }
        />
      )}

      <NewRoomModal
        open={creating}
        busy={createMutation.isPending}
        personas={personasQuery.data ?? []}
        onClose={() => setCreating(false)}
        onSubmit={(title, mode, personaIds, seatRoles, limits) =>
          createMutation.mutate({ title, mode, personaIds, seatRoles, limits })
        }
        errorKey={
          createMutation.error instanceof ApiError ? createMutation.error.messageKey : null
        }
      />
    </>
  )
}

function NewRoomModal({
  open,
  busy,
  personas,
  onClose,
  onSubmit,
  errorKey,
}: {
  open: boolean
  busy: boolean
  personas: Awaited<ReturnType<typeof api.listPersonas>>
  onClose: () => void
  onSubmit: (
    title: string,
    mode: RoomMode,
    personaIds: string[],
    seatRoles?: SeatAssign,
    limits?: RoomLimits,
  ) => void
  errorKey: string | null
}) {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<RoomMode>('free')
  const [selected, setSelected] = useState<string[]>([])
  const [seats, setSeats] = useState<SeatAssign>({})
  const [maxRounds, setMaxRounds] = useState('')
  const [budgetTokens, setBudgetTokens] = useState('')
  const [maxDurationMinutes, setMaxDurationMinutes] = useState('')

  /** 空串=不限；仅接受正整数，其他输入视为非法（阻止提交） */
  const parsePositiveInt = (raw: string): number | null | undefined => {
    const v = raw.trim()
    if (v === '') return undefined
    if (!/^\d+$/.test(v)) return null
    const n = Number(v)
    return Number.isSafeInteger(n) && n > 0 ? n : null
  }
  const limitsValues = {
    maxRounds: parsePositiveInt(maxRounds),
    budgetTokens: parsePositiveInt(budgetTokens),
    maxDurationMinutes: parsePositiveInt(maxDurationMinutes),
  }
  const limitsValid = Object.values(limitsValues).every((v) => v !== null)

  const valid = title.trim().length > 0 && limitsValid
  const submit = () => {
    if (!valid || busy) return
    // 仅提交已选分身且仍在选中列表里的席位
    const seatRoles: SeatAssign = {}
    if (mode === 'meeting') {
      for (const key of SEAT_KEYS) {
        const pid = seats[key]
        if (pid && selected.includes(pid)) seatRoles[key] = pid
      }
    }
    const limits: RoomLimits = {}
    if (limitsValues.maxRounds) limits.maxRounds = limitsValues.maxRounds
    if (limitsValues.budgetTokens) limits.budgetTokens = limitsValues.budgetTokens
    if (limitsValues.maxDurationMinutes) limits.maxDurationMinutes = limitsValues.maxDurationMinutes
    onSubmit(title.trim(), mode, selected, seatRoles, limits)
  }

  const togglePersona = (id: string) =>
    setSelected((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      if (prev.includes(id)) {
        setSeats((cur) => {
          const copy: SeatAssign = { ...cur }
          for (const key of SEAT_KEYS) if (copy[key] === id) delete copy[key]
          return copy
        })
      }
      return next
    })

  const modeOptions: Array<{ value: RoomMode; label: string; hint: string }> = [
    { value: 'free', label: t('rooms.modeFree'), hint: t('rooms.modeFreeHint') },
    { value: 'meeting', label: t('rooms.modeMeeting'), hint: t('rooms.modeMeetingHint') },
  ]

  return (
    <Modal
      open={open}
      title={t('rooms.newTitle')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!valid || busy} onClick={submit}>
            {busy ? t('common.saving') : t('rooms.create')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t('rooms.titleField')} required>
          <Input
            value={title}
            maxLength={80}
            autoFocus
            placeholder={t('rooms.titlePlaceholder')}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
            }}
          />
        </Field>
        <Field label={t('rooms.modeLabel')}>
          <div className="grid grid-cols-2 gap-2">
            {modeOptions.map((opt) => {
              const active = mode === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMode(opt.value)}
                  className={cn(
                    'flex flex-col gap-1 rounded-card border px-3 py-2.5 text-left transition-colors duration-[180ms]',
                    active ? 'border-accent bg-accent-soft' : 'border-line hover:bg-muted',
                  )}
                >
                  <span
                    className={cn(
                      'text-[13px] font-medium',
                      active ? 'text-accent' : 'text-content',
                    )}
                  >
                    {opt.label}
                  </span>
                  <span className="text-[11px] leading-snug text-tertiary">{opt.hint}</span>
                </button>
              )
            })}
          </div>
        </Field>
        <Field label={t('rooms.selectPersonas')} hint={t('rooms.selectHint')}>
          {personas.length === 0 ? (
            <p className="text-xs text-tertiary">{t('rooms.noPersona')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {personas.map((p) => {
                const active = selected.includes(p.id)
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePersona(p.id)}
                    className={cn(
                      'rounded-pill border px-3 py-1.5 text-[13px] transition-colors duration-[180ms]',
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line text-secondary hover:bg-muted',
                    )}
                  >
                    {p.name}
                  </button>
                )
              })}
            </div>
          )}
        </Field>
        {mode === 'meeting' && selected.length > 0 ? (
          <Field label={t('rooms.seatAssignLabel')} hint={t('rooms.seatAssignHint')}>
            <div className="flex flex-col gap-2">
              {SEAT_KEYS.map((role) => (
                <label key={role} className="flex items-center gap-2 text-[13px]">
                  <span className="w-16 shrink-0 text-secondary">
                    {t(`rooms.seat${role[0]!.toUpperCase()}${role.slice(1)}`)}
                  </span>
                  <select
                    value={seats[role] ?? ''}
                    onChange={(e) =>
                      setSeats((prev) => {
                        const copy: SeatAssign = { ...prev }
                        // 同一分身不能占两个席位：从其他席位清掉
                        for (const key of SEAT_KEYS) {
                          if (key !== role && copy[key] === e.target.value) delete copy[key]
                        }
                        if (e.target.value) copy[role] = e.target.value
                        else delete copy[role]
                        return copy
                      })
                    }
                    className="min-w-0 flex-1 rounded-tag border border-line bg-surface px-2 py-1.5 text-[13px] text-content outline-none focus:border-accent"
                  >
                    <option value="">{t('rooms.seatUnassigned')}</option>
                    {personas
                      .filter((p) => selected.includes(p.id))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
          </Field>
        ) : null}
        {mode === 'meeting' ? (
          <Field label={t('rooms.limitsLabel')} hint={t('rooms.limitsHint')}>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-[11px] text-tertiary">
                {t('rooms.maxRoundsField')}
                <Input
                  value={maxRounds}
                  inputMode="numeric"
                  min={1}
                  placeholder={t('rooms.limitsUnset')}
                  aria-invalid={limitsValues.maxRounds === null}
                  onChange={(e) => setMaxRounds(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-tertiary">
                {t('rooms.budgetTokensField')}
                <Input
                  value={budgetTokens}
                  inputMode="numeric"
                  min={1}
                  placeholder={t('rooms.limitsUnset')}
                  aria-invalid={limitsValues.budgetTokens === null}
                  onChange={(e) => setBudgetTokens(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-tertiary">
                {t('rooms.maxDurationField')}
                <Input
                  value={maxDurationMinutes}
                  inputMode="numeric"
                  min={1}
                  placeholder={t('rooms.limitsUnset')}
                  aria-invalid={limitsValues.maxDurationMinutes === null}
                  onChange={(e) => setMaxDurationMinutes(e.target.value)}
                />
              </label>
            </div>
          </Field>
        ) : null}
        {errorKey ? <p className="text-xs text-danger">{t(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}
