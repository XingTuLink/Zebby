import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Building2, Lock, MessagesSquare, Plus, Users } from 'lucide-react'
import { ROOM_PASSWORD_MIN } from '@zebby/shared'
import type { Department, Persona, SeatRole } from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { hasPermission, useAuthStatus } from '../lib/auth.js'
import { PageHeader } from '../App.js'
import { Badge, Button, EmptyState, Field, Input, Modal } from '../components/ui.js'
import { cn } from '../components/ui.js'

type RoomMode = 'free' | 'meeting'
type SeatAssign = Partial<Record<SeatRole, string>>
/** 会议房客观收尾条件；留空字段不下发 */
interface RoomLimits {
  maxRounds?: number
  budgetTokens?: number
  maxDurationMinutes?: number
}
/** 空串表示不归属部门（全组织可见） */
type DepartmentSelection = string
const SEAT_KEYS: SeatRole[] = ['facilitator', 'clerk', 'draftsperson']
const SEAT_ROLE_LABEL: Record<SeatRole, string> = {
  facilitator: 'rooms.seatFacilitator',
  clerk: 'rooms.seatClerk',
  draftsperson: 'rooms.seatDraftsperson',
}

export function RoomsPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  /** 一键班底失败时的错误文案键；成功清空 */
  const [crewErrorKey, setCrewErrorKey] = useState<string | null>(null)
  const authQuery = useAuthStatus()
  const canCreateRoom = hasPermission(authQuery.data, 'room.create')

  const roomsQuery = useQuery({ queryKey: ['rooms'], queryFn: api.listRooms })
  const personasQuery = useQuery({ queryKey: ['personas'], queryFn: api.listPersonas })
  const departmentsQuery = useQuery({
    queryKey: ['departments'],
    queryFn: async () => (await api.listDepartments()).departments,
  })
  const departments = departmentsQuery.data ?? []
  const departmentNameOf = (id: string | null) =>
    id ? departments.find((d) => d.id === id)?.name ?? null : null

  const crewMutation = useMutation({
    mutationFn: api.createMeetingCrew,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['personas'] })
    },
  })

  const createMutation = useMutation({
    mutationFn: (input: {
      title: string
      mode: RoomMode
      personaIds: string[]
      seatRoles?: SeatAssign
      limits?: RoomLimits
      departmentId: string | null
      password: string | null
    }) =>
      api.createRoom({
        title: input.title,
        mode: input.mode,
        personaIds: input.personaIds,
        departmentId: input.departmentId,
        password: input.password,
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
      void queryClient.invalidateQueries({ queryKey: ['personas'] })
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
          canCreateRoom ? (
            <Button onClick={() => setCreating(true)}>
              <Plus size={16} strokeWidth={1.5} />
              {t('rooms.new')}
            </Button>
          ) : undefined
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
                <span className="truncate text-[15px] font-medium">
                  {room.title || t('rooms.untitled')}
                </span>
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
                  {room.passwordSet ? (
                    <Badge>
                      <span className="flex items-center gap-1">
                        <Lock size={11} strokeWidth={1.5} />
                        {t('rooms.passwordLabel')}
                      </span>
                    </Badge>
                  ) : null}
                </span>
              </div>
              <div className="flex items-center gap-3 text-xs text-tertiary">
                <span>{new Date(room.createdAt).toLocaleString()}</span>
                <span className="flex items-center gap-1">
                  <Building2 size={12} strokeWidth={1.5} />
                  {departmentNameOf(room.departmentId) ?? t('rooms.departmentAll')}
                </span>
              </div>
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
        crewBusy={crewMutation.isPending}
        crewErrorKey={crewErrorKey}
        personas={personasQuery.data ?? []}
        departments={departments}
        onClose={() => {
          setCreating(false)
          setCrewErrorKey(null)
        }}
        onCreateCrew={async () => {
          setCrewErrorKey(null)
          try {
            const result = await crewMutation.mutateAsync()
            return result.personas
          } catch (err) {
            setCrewErrorKey(
              err instanceof ApiError ? err.messageKey : 'error.generic',
            )
            return []
          }
        }}
        onSubmit={(title, mode, personaIds, seatRoles, limits, departmentId, password) =>
          createMutation.mutate({
            title,
            mode,
            personaIds,
            seatRoles,
            limits,
            departmentId,
            password,
          })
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
  crewBusy,
  crewErrorKey,
  personas,
  departments,
  onClose,
  onCreateCrew,
  onSubmit,
  errorKey,
}: {
  open: boolean
  busy: boolean
  crewBusy: boolean
  crewErrorKey: string | null
  personas: Persona[]
  departments: Department[]
  onClose: () => void
  onCreateCrew: () => Promise<Persona[]>
  onSubmit: (
    title: string,
    mode: RoomMode,
    personaIds: string[],
    seatRoles: SeatAssign | undefined,
    limits: RoomLimits,
    departmentId: string | null,
    password: string | null,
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
  const [departmentId, setDepartmentId] = useState<DepartmentSelection>('')
  /** 房间入口口令；空串=不设密码 */
  const [password, setPassword] = useState('')

  const reset = () => {
    setTitle('')
    setMode('free')
    setSelected([])
    setSeats({})
    setMaxRounds('')
    setBudgetTokens('')
    setMaxDurationMinutes('')
    setDepartmentId('')
    setPassword('')
  }
  useEffect(() => {
    if (open) reset()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  /** 把带有默认角色的分身加入在席并在席位空缺时自动落座 */
  const seatDefaultRoles = (list: Persona[]) => {
    const owners = list.filter((p) => p.defaultSeatRole)
    if (owners.length === 0) return
    setSelected((prev) => [...new Set([...prev, ...owners.map((p) => p.id)])])
    setSeats((prev) => {
      const copy: SeatAssign = { ...prev }
      for (const p of owners) {
        const role = p.defaultSeatRole
        if (role && !copy[role]) copy[role] = p.id
      }
      return copy
    })
  }

  /** 一键补齐主持人/秘书/起草人，成功后自动选中并落座 */
  const setupCrew = async () => {
    const crew = await onCreateCrew()
    if (crew.length > 0) seatDefaultRoles(crew)
  }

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

  const passwordValid = password.length === 0 || password.length >= ROOM_PASSWORD_MIN
  // 桌名可留空：服务端会在首轮对话后按内容自动起名
  const valid = limitsValid && passwordValid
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
    onSubmit(
      title.trim(),
      mode,
      selected,
      Object.keys(seatRoles).length > 0 ? seatRoles : undefined,
      limits,
      departmentId || null,
      password.length > 0 ? password : null,
    )
  }

  const togglePersona = (id: string) => {
    const active = selected.includes(id)
    setSelected(active ? selected.filter((x) => x !== id) : [...selected, id])
    setSeats((cur) => {
      const copy: SeatAssign = { ...cur }
      if (active) {
        for (const key of SEAT_KEYS) if (copy[key] === id) delete copy[key]
        return copy
      }
      // 选中带默认角色的分身时，对应席位空缺则自动落座
      const role = personas.find((p) => p.id === id)?.defaultSeatRole
      if (role && !copy[role]) copy[role] = id
      return copy
    })
  }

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
        <Field label={t('rooms.titleField')} hint={t('rooms.titleOptionalHint')}>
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
                  onClick={() => {
                    setMode(opt.value)
                    // 切到议事时把已有默认角色的分身直接带进来
                    if (opt.value === 'meeting') seatDefaultRoles(personas)
                  }}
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
        <Field label={t('rooms.departmentLabel')} hint={t('rooms.departmentHint')}>
          <select
            value={departmentId}
            onChange={(e) => setDepartmentId(e.target.value)}
            className="w-full rounded-tag border border-line bg-surface px-2 py-1.5 text-[13px] text-content outline-none focus:border-accent"
          >
            <option value="">{t('rooms.departmentAll')}</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('rooms.passwordLabel')} hint={t('rooms.passwordCreateHint')} htmlFor="room-password-create">
          <Input
            id="room-password-create"
            type="password"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={password.length > 0 && password.length < ROOM_PASSWORD_MIN}
          />
        </Field>
        {mode === 'meeting' ? (
          <div className="flex flex-col gap-2 rounded-card border border-line bg-muted px-3 py-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13px] font-medium">{t('rooms.crewTitle')}</span>
                <span className="text-[11px] leading-snug text-tertiary">{t('rooms.crewHint')}</span>
              </div>
              <Button
                variant="ghost"
                disabled={crewBusy}
                onClick={() => void setupCrew()}
                className="shrink-0"
              >
                <Users size={14} strokeWidth={1.5} />
                {crewBusy ? t('common.saving') : t('rooms.crewCreate')}
              </Button>
            </div>
            {crewErrorKey ? <p className="text-xs text-danger">{t(crewErrorKey)}</p> : null}
          </div>
        ) : null}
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
                    {p.defaultSeatRole ? (
                      <span className="ml-1 text-[11px] opacity-75">
                        {t(SEAT_ROLE_LABEL[p.defaultSeatRole])}
                      </span>
                    ) : null}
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
                  <span className="w-16 shrink-0 text-secondary">{t(SEAT_ROLE_LABEL[role])}</span>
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
        {mode === 'meeting' && selected.length > 0 && !seats.facilitator ? (
          <p className="text-[11px] leading-snug text-tertiary">
            {t('rooms.facilitatorMissingHint')}
          </p>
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
                  placeholder={t('rooms.maxRoundsPlaceholder')}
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
