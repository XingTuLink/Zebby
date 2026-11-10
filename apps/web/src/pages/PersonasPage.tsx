import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Cherry, Pencil, Plus, Sparkles, Tags, Trash2, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  Persona,
  PersonaMcpBinding,
  PersonaMcpBindingsResponse,
  SeatRole,
} from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { Avatar, AvatarPicker } from '../components/Avatar.js'
import { PERSONA_TEMPLATE_IDS } from '../lib/persona-templates.js'
import { pickDefaultModel } from '../lib/model-default.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  fieldErrorsFromApi,
  focusFirstFieldError,
  Input,
  Modal,
  Select,
  Spinner,
  TextArea,
  type FieldErrors,
} from '../components/ui.js'
import { PageHeader } from '../App.js'
import { PersonaSignals } from '../components/PersonaSignals.js'

function errKeyOf(e: unknown): string {
  return e instanceof ApiError ? e.messageKey : 'error.generic'
}

/** 默认角色到界面文案 key */
const SEAT_ROLE_LABEL: Record<SeatRole, string> = {
  facilitator: 'rooms.seatFacilitator',
  clerk: 'rooms.seatClerk',
  draftsperson: 'rooms.seatDraftsperson',
}

/** 服务端字段名 → 表单里能就近展示错误的字段 */
const PERSONA_SERVER_FIELDS: Record<string, string> = {
  modelConfigId: 'modelConfigId',
  name: 'name',
}

export function PersonasPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const personasQuery = useQuery({
    queryKey: ['personas'],
    queryFn: api.listPersonas,
  })
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: () => api.listModels() })

  const [editing, setEditing] = useState<Persona | null>(null)
  const [creating, setCreating] = useState(false)
  const [pending, setPending] = useState<Persona | null>(null)
  const [pendingError, setPendingError] = useState<string | null>(null)

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['personas'] })
    void queryClient.invalidateQueries({ queryKey: ['persona-skills'] })
    // 工具绑定也要失效：否则 30s 内重开弹窗会命中旧缓存，看起来像"没保存成功"
    void queryClient.invalidateQueries({ queryKey: ['persona-mcp-tools'] })
  }
  const archive = useMutation({ mutationFn: api.archivePersona })

  async function handleArchive(p: Persona) {
    setPendingError(null)
    setPending(p)
  }

  async function confirmArchive() {
    if (!pending) return
    setPendingError(null)
    try {
      await archive.mutateAsync(pending.id)
      await invalidate()
      setPending(null)
    } catch (e) {
      setPendingError(tt(errKeyOf(e)))
    }
  }

  const modelName = (id: string) =>
    modelsQuery.data?.find((m) => m.id === id)?.name

  return (
    <>
      <PageHeader
        title={t('personas.title')}
        subtitle={t('personas.subtitle')}
        action={
          <Button onClick={() => setCreating(true)}>
            <Plus size={15} strokeWidth={1.5} />
            {t('personas.add')}
          </Button>
        }
      />

      {personasQuery.isLoading ? (
        <div className="flex justify-center py-24 text-secondary">
          <Spinner />
        </div>
      ) : personasQuery.data && personasQuery.data.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {personasQuery.data.map((p) => (
            <div key={p.id} className="zb-card flex items-center gap-4 p-4">
              <Avatar avatarRef={p.avatarRef} size={52} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium">{p.name}</span>
                  {p.defaultSeatRole ? (
                    <Badge>{tt(SEAT_ROLE_LABEL[p.defaultSeatRole])}</Badge>
                  ) : null}
                  {p.archivedAt ? (
                    <Badge tone="muted">{t('personas.archived')}</Badge>
                  ) : null}
                </div>
                <div className="mt-0.5 truncate text-xs text-tertiary">
                  {modelName(p.modelConfigId) ?? p.modelConfigId}
                </div>
                {p.personality ? (
                  <p className="mt-1 line-clamp-2 text-xs text-secondary">
                    {p.personality}
                  </p>
                ) : null}
                {!p.archivedAt ? (
                  <div className="mt-2 border-t border-line pt-2">
                    {/* 配置页仅作分身档案只读展示；贴标签/投票入口在房间对话气泡上 */}
                    <PersonaSignals personaId={p.id} canVote={false} />
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  className="px-2"
                  onClick={() => setEditing(p)}
                  aria-label={t('common.edit')}
                >
                  <Pencil size={15} strokeWidth={1.5} />
                </Button>
                <Button
                  variant="ghost"
                  className="px-2 text-danger hover:text-danger"
                  onClick={() => void handleArchive(p)}
                  aria-label={t('common.delete')}
                >
                  <Trash2 size={15} strokeWidth={1.5} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<Users size={28} strokeWidth={1.5} />}
          text={t('personas.empty')}
          action={
            <Button onClick={() => setCreating(true)}>
              <Plus size={15} strokeWidth={1.5} />
              {t('personas.add')}
            </Button>
          }
        />
      )}

      {creating ? (
        <PersonaFormModal
          title={t('personas.add')}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false)
            void invalidate()
          }}
        />
      ) : null}
      {editing ? (
        <PersonaFormModal
          title={t('personas.edit')}
          persona={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void invalidate()
          }}
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        tone="default"
        title={t('personas.archiveTitle')}
        description={
          <>
            <span>{tt('personas.archiveBody', { name: pending?.name ?? '' })}</span>
            <span className="text-secondary">{t('personas.archiveImpact')}</span>
          </>
        }
        confirmLabel={t('personas.archiveSubmit')}
        busy={archive.isPending}
        error={pendingError}
        onConfirm={() => void confirmArchive()}
        onClose={() => {
          setPending(null)
          setPendingError(null)
        }}
      />
    </>
  )
}

interface PersonaForm {
  modelConfigId: string
  name: string
  personality: string
  avatarKind: Persona['avatarKind']
  avatarRef: string | null
  defaultSeatRole: SeatRole | null
  /** TTS 音色 id；null = 跟随默认 TTS 配置 */
  voiceId: string | null
}

function PersonaFormModal({
  title,
  persona,
  onClose,
  onSaved,
}: {
  title: string
  persona?: Persona
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: () => api.listModels() })
  const personasQuery = useQuery({ queryKey: ['personas'], queryFn: api.listPersonas })
  const skillsQuery = useQuery({ queryKey: ['skills'], queryFn: () => api.listSkills() })
  const mcpQuery = useQuery({ queryKey: ['mcp-servers'], queryFn: api.listMcpServers })
  // 编辑已有分身时取回已绑定技能与工具，用于回显勾选态
  const boundQuery = useQuery({
    queryKey: ['persona-skills', persona?.id],
    queryFn: () => api.listPersonaSkills(persona!.id),
    enabled: Boolean(persona),
  })
  const mcpBoundQuery = useQuery({
    queryKey: ['persona-mcp-tools', persona?.id],
    queryFn: () => api.listPersonaMcpTools(persona!.id),
    enabled: Boolean(persona),
  })

  const [form, setForm] = useState<PersonaForm>({
    modelConfigId: persona?.modelConfigId ?? '',
    name: persona?.name ?? '',
    personality: persona?.personality ?? '',
    avatarKind: persona?.avatarKind ?? 'default',
    avatarRef: persona?.avatarRef ?? 'default:zebra-1',
    defaultSeatRole: persona?.defaultSeatRole ?? null,
    voiceId: persona?.voiceId ?? null,
  })
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  // 仅在提交校验或服务端校验失败时触发一次聚焦，避免用户改字段时焦点被抢走
  const [errorFocus, setErrorFocus] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  // 分身只能绑定对话模型：生图/语音等配置不参与候选
  const chatModels = useMemo(
    () => (modelsQuery.data ?? []).filter((m) => m.kind === 'llm'),
    [modelsQuery.data],
  )
  // 音色候选来自默认 TTS 配置；没有 TTS 配置时整个字段不显示
  const ttsVoices = useMemo(() => {
    const configs = modelsQuery.data ?? []
    const tts =
      configs.find((m) => m.kind === 'tts' && m.isDefault) ?? configs.find((m) => m.kind === 'tts')
    return tts?.capability?.voices ?? []
  }, [modelsQuery.data])
  const [skillIds, setSkillIds] = useState<string[]>([])
  const [mcpBindings, setMcpBindings] = useState<PersonaMcpBinding[]>([])
  // 保存时被后端拒绝的绑定：明确列出哪些没保存、该去改哪里
  const [bindWarning, setBindWarning] = useState<string[]>([])
  const skillsLoaded = useRef(false)
  const mcpLoaded = useRef(false)

  /** 把后端返回的 rejected 转成可读提示；返回是否仍有未保存项 */
  function applyBindRejections(result: PersonaMcpBindingsResponse): boolean {
    const rejected = result.rejected ?? []
    if (rejected.length === 0) return false
    setBindWarning(
      rejected.map((item) => {
        const server =
          mcpQuery.data?.servers.find((server) => server.id === item.serverId)?.name ??
          item.serverId
        return `${server} / ${item.toolName}：${tt(`mcp.denied.${item.reason}`)}`
      }),
    )
    return true
  }

  // 绑定关系只在首次到达时回填，避免覆盖用户已做的勾选
  useEffect(() => {
    if (skillsLoaded.current || !boundQuery.data) return
    skillsLoaded.current = true
    setSkillIds(boundQuery.data.skills.map((s) => s.id))
  }, [boundQuery.data])

  useEffect(() => {
    if (mcpLoaded.current || !mcpBoundQuery.data) return
    mcpLoaded.current = true
    setMcpBindings(mcpBoundQuery.data.bindings)
  }, [mcpBoundQuery.data])

  useEffect(() => {
    if (!persona && !form.modelConfigId) {
      const preferred = pickDefaultModel(chatModels)
      if (preferred) setForm((f) => ({ ...f, modelConfigId: preferred.id }))
    }
    // 仅在模型列表首次到达时补默认值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatModels])

  const set = <K extends keyof PersonaForm>(key: K, value: PersonaForm[K]) => {
    setForm((f) => ({ ...f, [key]: value }))
    // 用户改动后即清掉该字段的旧错误，避免提示停留在已修正的字段上
    setFieldErrors((prev) => {
      const field = String(key)
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  useEffect(() => {
    if (errorFocus > 0) focusFirstFieldError(bodyRef.current)
  }, [errorFocus])

  /** 提交前逐字段校验：一次标出全部不合格字段 */
  function validate(): FieldErrors {
    const errors: FieldErrors = {}
    if (!form.modelConfigId) errors.modelConfigId = tt('personas.modelRequired')
    if (!form.name.trim()) errors.name = tt('personas.nameRequired')
    return errors
  }

  function submit() {
    setErrorKey(null)
    const errors = validate()
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      setErrorFocus((n) => n + 1)
      return
    }
    save.mutate()
  }

  const save = useMutation({
    mutationFn: async (): Promise<'saved' | 'rejected'> => {
      setBindWarning([])
      if (persona) {
        await api.patchPersona(persona.id, {
          modelConfigId: form.modelConfigId,
          name: form.name,
          personality: form.personality,
          avatarKind: form.avatarKind,
          avatarRef: form.avatarRef,
          defaultSeatRole: form.defaultSeatRole,
          voiceId: form.voiceId,
        })
        await api.bindPersonaSkills(persona.id, skillIds)
        const result = await api.bindPersonaMcpTools(persona.id, mcpBindings)
        return applyBindRejections(result) ? 'rejected' : 'saved'
      }
      const created = await api.createPersona({
        modelConfigId: form.modelConfigId,
        name: form.name,
        personality: form.personality,
        avatarKind: form.avatarKind,
        avatarRef: form.avatarRef,
        defaultSeatRole: form.defaultSeatRole,
        voiceId: form.voiceId,
      })
      if (skillIds.length > 0) await api.bindPersonaSkills(created.id, skillIds)
      if (mcpBindings.length === 0) return 'saved'
      const result = await api.bindPersonaMcpTools(created.id, mcpBindings)
      return applyBindRejections(result) ? 'rejected' : 'saved'
    },
    // 有未保存的绑定就留在弹窗里，让提示可见
    onSuccess: (status) => {
      if (status !== 'rejected') onSaved()
    },
    onError: (e) => {
      const mapped = fieldErrorsFromApi(
        e instanceof ApiError ? e.detail : undefined,
        PERSONA_SERVER_FIELDS,
        tt('validation.invalidField'),
      )
      setFieldErrors(mapped.fields)
      if (Object.keys(mapped.fields).length > 0) setErrorFocus((n) => n + 1)
      setErrorKey(mapped.hasUnmapped ? errKeyOf(e) : null)
    },
  })

  const [refining, setRefining] = useState(false)
  const [previewing, setPreviewing] = useState(false)

  /** 试听当前音色：用默认 TTS 配置合成一句样例，objectURL 播放，不落库 */
  async function previewVoice(voice: string) {
    if (!voice || previewing) return
    setPreviewing(true)
    try {
      const blob = await api.previewVoice(voice)
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      const done = () => {
        URL.revokeObjectURL(url)
        setPreviewing(false)
      }
      audio.onended = done
      audio.onerror = done
      await audio.play()
    } catch (e) {
      setPreviewing(false)
      setErrorKey(errKeyOf(e))
    }
  }

  async function handleRefine() {
    if (!form.modelConfigId || refining) return
    if (!form.name.trim() && !form.personality.trim()) {
      setErrorKey('personas.refineNeedInput')
      return
    }
    setRefining(true)
    setErrorKey(null)
    try {
      const res = await api.refinePersonality({
        modelConfigId: form.modelConfigId,
        name: form.name,
        personality: form.personality,
      })
      set('personality', res.personality)
    } catch (e) {
      setErrorKey(errKeyOf(e))
    } finally {
      setRefining(false)
    }
  }

  function applyTemplate(id: string) {
    setForm((f) => ({
      ...f,
      name: tt(`personas.tpl.${id}.name`),
      personality: tt(`personas.tpl.${id}.personality`),
    }))
  }

  const modelLabel = chatModels.find((m) => m.id === form.modelConfigId)?.name ?? ''

  return (
    <Modal
      open
      wide
      title={title}
      onClose={onClose}
      bodyRef={bodyRef}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={save.isPending}>
            {save.isPending ? <Spinner /> : null}
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_220px]">
        <div className="flex min-w-0 flex-col gap-4">
          {!persona ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-secondary">
                {t('personas.templates')}
              </span>
              <div className="flex flex-wrap gap-2">
                {PERSONA_TEMPLATE_IDS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => applyTemplate(id)}
                    className="rounded-pill border border-line px-2.5 py-1 text-xs text-secondary transition-colors duration-[180ms] hover:border-accent hover:text-accent"
                  >
                    {tt(`personas.tpl.${id}.name`)}
                  </button>
                ))}
              </div>
              <span className="text-xs text-tertiary">{t('personas.templatesHint')}</span>
            </div>
          ) : null}

          <Field
            label={t('personas.model')}
            required
            htmlFor="p-model"
            error={fieldErrors.modelConfigId}
          >
            <Select
              id="p-model"
              value={form.modelConfigId}
              invalid={Boolean(fieldErrors.modelConfigId)}
              onChange={(e) => set('modelConfigId', e.target.value)}
            >
              <option value="" disabled>
                {t('personas.modelRequired')}
              </option>
              {chatModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label={t('personas.name')} required htmlFor="p-name" error={fieldErrors.name}>
            <Input
              id="p-name"
              value={form.name}
              maxLength={40}
              invalid={Boolean(fieldErrors.name)}
              placeholder={t('personas.namePlaceholder')}
              onChange={(e) => set('name', e.target.value)}
            />
          </Field>

          <Field
            label={t('personas.defaultRole')}
            hint={t('personas.defaultRoleHint')}
            htmlFor="p-seat-role"
          >
            <Select
              id="p-seat-role"
              value={form.defaultSeatRole ?? ''}
              onChange={(e) =>
                set('defaultSeatRole', (e.target.value || null) as SeatRole | null)
              }
            >
              <option value="">{t('personas.defaultRoleNone')}</option>
              {(['facilitator', 'clerk', 'draftsperson'] as const).map((role) => {
                const holder = personasQuery.data?.find(
                  (p) => p.id !== persona?.id && !p.archivedAt && p.defaultSeatRole === role,
                )
                return (
                  <option key={role} value={role} disabled={Boolean(holder)}>
                    {tt(SEAT_ROLE_LABEL[role])}
                    {holder ? ` — ${t('personas.defaultRoleTaken')}` : ''}
                  </option>
                )
              })}
            </Select>
          </Field>

          {ttsVoices.length > 0 ? (
            <Field label={t('personas.voice')} hint={t('personas.voiceHint')}>
              <div className="flex items-center gap-2">
                <Select
                  id="p-voice"
                  className="flex-1"
                  value={form.voiceId ?? ''}
                  onChange={(e) => set('voiceId', e.target.value || null)}
                >
                  <option value="">{t('personas.voiceDefault')}</option>
                  {ttsVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label ?? v.id}
                      {v.lang ? ` · ${v.lang}` : ''}
                    </option>
                  ))}
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={previewing}
                  onClick={() => void previewVoice(form.voiceId || ttsVoices[0]?.id || '')}
                >
                  {previewing ? t('personas.previewing') : t('personas.previewVoice')}
                </Button>
              </div>
            </Field>
          ) : null}

          <Field label={t('personas.avatar')}>
            <AvatarPicker
              value={form.avatarRef}
              onChange={({ kind, ref }) => {
                set('avatarKind', kind)
                set('avatarRef', ref)
              }}
              onError={setErrorKey}
            />
          </Field>

          <Field
            htmlFor="p-personality"
            label={
              <span className="flex w-full items-center justify-between gap-2">
                <span>{t('personas.personality')}</span>
                <button
                  type="button"
                  onClick={() => void handleRefine()}
                  disabled={refining || !form.modelConfigId}
                  title={
                    form.modelConfigId
                      ? t('personas.refineHint')
                      : t('personas.refineNeedModel')
                  }
                  className="inline-flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-xs font-normal text-accent transition-colors duration-[180ms] hover:border-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {refining ? <Spinner /> : <Sparkles size={12} strokeWidth={1.6} />}
                  {t('personas.refine')}
                </button>
              </span>
            }
          >
            <TextArea
              id="p-personality"
              rows={5}
              maxLength={4000}
              value={form.personality}
              placeholder={t('personas.personalityPlaceholder')}
              onChange={(e) => set('personality', e.target.value)}
            />
          </Field>

          <Field label={t('personas.skills')} hint={t('personas.skillsHint')}>
            {skillsQuery.data && skillsQuery.data.skills.length > 0 ? (
              <div className="flex max-h-40 min-w-0 flex-col gap-0.5 overflow-y-auto rounded-card border border-line p-1.5">
                {skillsQuery.data.skills.map((s) => {
                  const checked = skillIds.includes(s.id)
                  return (
                    <label
                      key={s.id}
                      className="flex min-w-0 items-start gap-2 rounded-button px-1.5 py-1.5 transition-colors hover:bg-muted"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSkillIds((prev) =>
                            checked ? prev.filter((id) => id !== s.id) : [...prev, s.id],
                          )
                        }
                        className="mt-0.5 accent-[var(--color-accent)]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5 text-[13px]">
                          {s.name}
                          {!s.enabled ? (
                            <Badge tone="muted">{t('common.disabled')}</Badge>
                          ) : null}
                        </span>
                        {s.description ? (
                          <span className="block truncate text-xs text-tertiary">
                            {s.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  )
                })}
              </div>
            ) : (
              <div className="rounded-card border border-dashed border-line px-3 py-3 text-xs text-tertiary">
                {t('personas.noSkills')}{' '}
                <Link to="/settings/skills" className="text-accent hover:underline">
                  {t('personas.manageSkills')}
                </Link>
              </div>
            )}
          </Field>

          <Field label={t('personas.tools')} hint={t('personas.toolsHint')}>
            {mcpQuery.data && mcpQuery.data.servers.some((s) => s.enabled && s.tools.length > 0) ? (
              <div className="flex max-h-48 min-w-0 flex-col gap-2 overflow-y-auto rounded-card border border-line p-2">
                {mcpQuery.data.servers
                  .filter((server) => server.enabled && server.tools.length > 0)
                  .map((server) => {
                    const allChecked = server.tools.every((tool) =>
                      mcpBindings.some(
                        (binding) =>
                          binding.serverId === server.id && binding.toolName === tool.name,
                      ),
                    )
                    // 按连接器整组勾选/取消：先清掉该服务器的旧选择再整体写入，避免重复
                    const toggleServer = () =>
                      setMcpBindings((prev) =>
                        allChecked
                          ? prev.filter((binding) => binding.serverId !== server.id)
                          : [
                              ...prev.filter((binding) => binding.serverId !== server.id),
                              ...server.tools.map((tool) => ({
                                serverId: server.id,
                                toolName: tool.name,
                              })),
                            ],
                      )
                    return (
                      <div key={server.id} className="min-w-0">
                        <div className="flex items-center justify-between gap-2 px-1 pb-1">
                          <div className="min-w-0 break-all text-xs font-medium text-tertiary">
                            {server.name}
                          </div>
                          <button
                            type="button"
                            onClick={toggleServer}
                            className="shrink-0 rounded-button px-1.5 py-0.5 text-xs text-accent transition-colors hover:bg-muted"
                          >
                            {allChecked ? t('personas.toolsClearAll') : t('personas.toolsSelectAll')}
                          </button>
                        </div>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          {server.tools.map((tool) => {
                            const checked = mcpBindings.some(
                              (binding) =>
                                binding.serverId === server.id && binding.toolName === tool.name,
                            )
                            return (
                              <label
                                key={tool.name}
                                className="flex min-w-0 items-start gap-2 rounded-button px-1.5 py-1 transition-colors hover:bg-muted"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setMcpBindings((prev) =>
                                      checked
                                        ? prev.filter(
                                            (binding) =>
                                              !(
                                                binding.serverId === server.id &&
                                                binding.toolName === tool.name
                                              ),
                                          )
                                        : [
                                            ...prev,
                                            { serverId: server.id, toolName: tool.name },
                                          ],
                                    )
                                  }
                                  className="mt-0.5 accent-[var(--color-accent)]"
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block break-all text-[13px]">{tool.name}</span>
                                  {tool.description ? (
                                    <span className="block truncate text-xs text-tertiary">
                                      {tool.description}
                                    </span>
                                  ) : null}
                                </span>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
              </div>
            ) : (
              <div className="rounded-card border border-dashed border-line px-3 py-3 text-xs text-tertiary">
                {t('personas.noTools')}{' '}
                <Link to="/settings/mcp" className="text-accent hover:underline">
                  {t('personas.manageTools')}
                </Link>
              </div>
            )}
          </Field>

          {bindWarning.length > 0 ? (
            <div className="rounded-card border border-line bg-muted px-3 py-2 text-[13px] text-danger">
              <div className="font-medium">{t('personas.bindRejectedTitle')}</div>
              <ul className="mt-1 list-disc pl-4">
                {bindWarning.map((line) => (
                  <li key={line} className="break-all">
                    {line}
                  </li>
                ))}
              </ul>
              <div className="mt-1 text-xs text-tertiary">
                {t('personas.bindRejectedHint')}
              </div>
            </div>
          ) : null}

          {errorKey ? (
            <span className="text-[13px] text-danger">{tt(errorKey)}</span>
          ) : null}
        </div>

        <PersonaCardPreview
          name={form.name}
          modelLabel={modelLabel}
          avatarRef={form.avatarRef}
          personality={form.personality}
        />
      </div>
    </Modal>
  )
}

/** 分身名片：花茄计数位 + 标签位（评审数据接入前为空位） */
function PersonaCardPreview({
  name,
  modelLabel,
  avatarRef,
  personality,
}: {
  name: string
  modelLabel: string
  avatarRef: string | null
  personality: string
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col md:sticky md:top-0 md:self-start">
      <div className="mb-2 text-xs font-medium text-tertiary">
        {t('personas.cardPreview')}
      </div>
      <div className="zb-card flex flex-col items-center gap-3 p-5 text-center">
        <Avatar avatarRef={avatarRef} size={64} />
        <div className="text-[15px] font-semibold">
          {name || '—'}
        </div>
        {modelLabel ? <Badge tone="accent">{modelLabel}</Badge> : null}
        {personality ? (
          <p className="w-full break-words text-xs text-secondary">{personality}</p>
        ) : null}

        <div className="mt-auto flex w-full items-center justify-between border-t border-line pt-3 text-xs text-tertiary">
          <span className="inline-flex items-center gap-1">
            <Cherry size={13} strokeWidth={1.5} />
            {t('personas.cardEggplants')} · 0
          </span>
          <span className="inline-flex items-center gap-1">
            <Tags size={13} strokeWidth={1.5} />
            {t('personas.cardTags')}
          </span>
        </div>
        <div className="flex w-full flex-wrap justify-center gap-1.5">
          <span className="rounded-tag border border-dashed border-line px-2 py-0.5 text-[11px] text-tertiary">
            {t('personas.cardTagsHint')}
          </span>
        </div>
      </div>
    </div>
  )
}
