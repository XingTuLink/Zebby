import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Building2, Lock, MessagesSquare, Plus } from 'lucide-react'
import { DISCUSSION_TEMPLATES, DISCUSSION_TEMPLATE_IDS } from '@zebby/prompts'
import type { TemplateRoleSpec } from '@zebby/prompts'
import { ROOM_PASSWORD_MIN } from '@zebby/shared'
import type { Department, ModelConfig, Persona, RoomTemplate, SeatRole } from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { hasPermission, useAuthStatus } from '../lib/auth.js'
import { pickDefaultModel } from '../lib/model-default.js'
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
/** 模板角色行：复用已有分身，或用模型配置新建分身并写入角色卡 */
interface RosterEntry {
  personaName: string
  personality: string
  reusePersonaId: string | null
  modelConfigId: string
}
interface RosterRow extends RosterEntry {
  spec: TemplateRoleSpec
}
const SEAT_KEYS: SeatRole[] = ['facilitator', 'clerk', 'draftsperson']

const TEMPLATE_LABEL_KEY: Record<RoomTemplate, string> = {
  debate: 'rooms.templateDebate',
  compare: 'rooms.templateCompare',
  code_review: 'rooms.templateCodeReview',
  red_team: 'rooms.templateRedTeam',
}

export function RoomsPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const authQuery = useAuthStatus()
  const canCreateRoom = hasPermission(authQuery.data, 'room.create')

  const roomsQuery = useQuery({ queryKey: ['rooms'], queryFn: api.listRooms })
  const personasQuery = useQuery({ queryKey: ['personas'], queryFn: api.listPersonas })
  const modelsQuery = useQuery({ queryKey: ['model-configs'], queryFn: api.listModels })
  const departmentsQuery = useQuery({
    queryKey: ['departments'],
    queryFn: async () => (await api.listDepartments()).departments,
  })
  const departments = departmentsQuery.data ?? []
  const departmentNameOf = (id: string | null) =>
    id ? departments.find((d) => d.id === id)?.name ?? null : null

  const createMutation = useMutation({
    mutationFn: (input: {
      title: string
      mode: RoomMode
      personaIds: string[]
      seatRoles?: SeatAssign
      limits?: RoomLimits
      template: RoomTemplate | null
      roster: RosterEntry[]
      departmentId: string | null
      password: string | null
    }) =>
      createRoomWithRoster(input),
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
                <span className="truncate text-[15px] font-medium">{room.title}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {room.template ? (
                    <Badge tone="accent">{t(TEMPLATE_LABEL_KEY[room.template])}</Badge>
                  ) : room.mode === 'meeting' ? (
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
        personas={personasQuery.data ?? []}
        models={(modelsQuery.data ?? []).filter((m) => m.enabled !== false)}
        departments={departments}
        onClose={() => setCreating(false)}
        onSubmit={(title, mode, personaIds, seatRoles, limits, template, roster, departmentId, password) =>
          createMutation.mutate({
            title,
            mode,
            personaIds,
            seatRoles,
            limits,
            template,
            roster,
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

/** 模板角色：先串行创建新分身（或复用同名/所选分身），再带 template 建房 */
async function createRoomWithRoster(input: {
  title: string
  mode: RoomMode
  personaIds: string[]
  seatRoles?: SeatAssign
  limits?: RoomLimits
  template: RoomTemplate | null
  roster: RosterEntry[]
  departmentId: string | null
  password: string | null
}) {
  const personaIds = [...input.personaIds]
  for (const entry of input.roster) {
    if (entry.reusePersonaId) {
      if (!personaIds.includes(entry.reusePersonaId)) personaIds.push(entry.reusePersonaId)
    } else {
      const p = await api.createPersona({
        name: entry.personaName,
        modelConfigId: entry.modelConfigId,
        avatarKind: 'default',
        avatarRef: null,
        personality: entry.personality,
      })
      personaIds.push(p.id)
    }
  }
  return api.createRoom({
    title: input.title,
    mode: input.mode,
    personaIds,
    template: input.template,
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
  })
}

function NewRoomModal({
  open,
  busy,
  personas,
  models,
  departments,
  onClose,
  onSubmit,
  errorKey,
}: {
  open: boolean
  busy: boolean
  personas: Persona[]
  models: ModelConfig[]
  departments: Department[]
  onClose: () => void
  onSubmit: (
    title: string,
    mode: RoomMode,
    personaIds: string[],
    seatRoles: SeatAssign | undefined,
    limits: RoomLimits,
    template: RoomTemplate | null,
    roster: RosterEntry[],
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
  const [templateId, setTemplateId] = useState<RoomTemplate | null>(null)
  const [benben, setBenben] = useState(false)
  const [roster, setRoster] = useState<RosterRow[]>([])
  const [departmentId, setDepartmentId] = useState<DepartmentSelection>('')
  /** 房间入口口令；空串=不设密码 */
  const [password, setPassword] = useState('')
  /** 当前由模板自动选中的复用分身 id，切模板时据此回收选中态 */
  const managedIdsRef = useRef<Set<string>>(new Set())

  const reset = () => {
    setTitle('')
    setMode('free')
    setSelected([])
    setSeats({})
    setMaxRounds('')
    setBudgetTokens('')
    setMaxDurationMinutes('')
    setTemplateId(null)
    setBenben(false)
    setRoster([])
    setDepartmentId('')
    setPassword('')
    managedIdsRef.current = new Set()
  }
  useEffect(() => {
    if (open) reset()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const findByName = (name: string): string | null =>
    personas.find((p) => p.nameKey === name.trim().toLowerCase())?.id ?? null

  const buildRows = (id: RoomTemplate, withBenben: boolean): RosterRow[] => {
    const spec = DISCUSSION_TEMPLATES[id]
    const slots = [...spec.roles, ...(withBenben ? spec.optionalRoles : [])]
    return slots.map((role) => ({
      spec: role,
      personaName: role.personaName,
      personality: role.card,
      reusePersonaId: findByName(role.personaName),
      modelConfigId: pickDefaultModel(models)?.id ?? '',
    }))
  }

  const applyTemplate = (id: RoomTemplate | null) => {
    setTemplateId(id)
    setBenben(false)
    const prevManaged = managedIdsRef.current
    const rows = id ? buildRows(id, false) : []
    const nextManaged = new Set(
      rows.map((r) => r.reusePersonaId).filter((x): x is string => x !== null),
    )
    managedIdsRef.current = nextManaged
    setRoster(rows)
    setSelected((prev) => [
      ...prev.filter((x) => !prevManaged.has(x)),
      ...nextManaged,
    ])
  }

  const toggleBenben = (on: boolean) => {
    if (!templateId) return
    setBenben(on)
    const fixed = roster.filter((r) => r.spec.key !== 'benben')
    const added = on
      ? buildRows(templateId, true).filter((r) => r.spec.key === 'benben')
      : []
    const next = [...fixed, ...added]
    const nextManaged = new Set(
      next.map((r) => r.reusePersonaId).filter((x): x is string => x !== null),
    )
    const prevManaged = managedIdsRef.current
    managedIdsRef.current = nextManaged
    setSelected((s) => syncManaged(s, prevManaged, nextManaged))
    setRoster(next)
  }

  /** 按模板管理集合增删复用分身选中态 */
  const syncManaged = (
    current: string[],
    prev: Set<string>,
    next: Set<string>,
  ): string[] => [...current.filter((x) => !prev.has(x)), ...next]

  const setRowSource = (key: string, reusePersonaId: string | null) => {
    const oldId = roster.find((r) => r.spec.key === key)?.reusePersonaId ?? null
    if (oldId && managedIdsRef.current.has(oldId)) {
      managedIdsRef.current.delete(oldId)
      setSelected((s) => s.filter((x) => x !== oldId))
    }
    setRoster((prev) =>
      prev.map((r) => (r.spec.key === key ? { ...r, reusePersonaId } : r)),
    )
    if (reusePersonaId) {
      managedIdsRef.current.add(reusePersonaId)
      setSelected((s) => (s.includes(reusePersonaId) ? s : [...s, reusePersonaId]))
    }
  }

  const setRowModel = (key: string, modelConfigId: string) =>
    setRoster((prev) => prev.map((r) => (r.spec.key === key ? { ...r, modelConfigId } : r)))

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
  const rosterValid = roster.every((r) => r.reusePersonaId || r.modelConfigId)

  const passwordValid = password.length === 0 || password.length >= ROOM_PASSWORD_MIN
  const valid = title.trim().length > 0 && limitsValid && rosterValid && passwordValid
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
      templateId,
      roster.map((r) => ({
        personaName: r.personaName,
        personality: r.personality,
        reusePersonaId: r.reusePersonaId,
        modelConfigId: r.modelConfigId,
      })),
      departmentId || null,
      password.length > 0 ? password : null,
    )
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

  const templateOptions: Array<{ value: RoomTemplate | null; label: string; hint: string }> = [
    { value: null, label: t('rooms.templateNone'), hint: t('rooms.templateNoneHint') },
    ...DISCUSSION_TEMPLATE_IDS.map((id) => ({
      value: id,
      label: t(TEMPLATE_LABEL_KEY[id]),
      hint: t(`${TEMPLATE_LABEL_KEY[id]}Hint`),
    })),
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
                  onClick={() => {
                    setMode(opt.value)
                    if (opt.value === 'free') applyTemplate(null)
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
          <Field label={t('rooms.templateLabel')}>
            <div className="flex flex-col gap-2">
              <div className="grid grid-cols-2 gap-2">
                {templateOptions.map((opt) => {
                  const active = templateId === opt.value
                  return (
                    <button
                      key={opt.value ?? 'none'}
                      type="button"
                      aria-pressed={active}
                      onClick={() => applyTemplate(opt.value)}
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
              {templateId ? (
                <div className="flex flex-col gap-2">
                  <p className="text-[11px] leading-snug text-tertiary">{t('rooms.templateRosterHint')}</p>
                  {roster.map((row) => (
                    <div
                      key={row.spec.key}
                      className="flex flex-col gap-1.5 rounded-card border border-line px-3 py-2"
                    >
                      <span className="text-[13px] font-medium">
                        {row.personaName}
                        <span className="ml-1.5 font-normal text-tertiary">
                          {t(`rooms.templateRole${cap(row.spec.role)}`)}
                        </span>
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={row.reusePersonaId ?? ''}
                          onChange={(e) => setRowSource(row.spec.key, e.target.value || null)}
                          className="min-w-0 flex-1 rounded-tag border border-line bg-surface px-2 py-1.5 text-[13px] text-content outline-none focus:border-accent"
                        >
                          <option value="">{t('rooms.templateCreateNew')}</option>
                          {personas.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                        {!row.reusePersonaId ? (
                          <select
                            value={row.modelConfigId}
                            aria-invalid={!row.modelConfigId}
                            onChange={(e) => setRowModel(row.spec.key, e.target.value)}
                            className="min-w-0 flex-1 rounded-tag border border-line bg-surface px-2 py-1.5 text-[13px] text-content outline-none focus:border-accent"
                          >
                            <option value="">{t('models.name')}</option>
                            {models.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </div>
                    </div>
                  ))}
                  <label className="flex items-center gap-2 text-[13px] text-secondary">
                    <input
                      type="checkbox"
                      checked={benben}
                      onChange={(e) => toggleBenben(e.target.checked)}
                      className="accent-[var(--color-accent)]"
                    />
                    {t('rooms.templateBenbenToggle')}
                  </label>
                  {!rosterValid ? (
                    <p className="text-xs text-danger">{t('rooms.templateModelRequired')}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </Field>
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

function cap(role: TemplateRoleSpec['role']): string {
  return role[0]!.toUpperCase() + role.slice(1)
}
