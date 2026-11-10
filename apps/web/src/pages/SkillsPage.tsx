import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Check, ChevronDown, Lightbulb, Pencil, Plus, RotateCcw, Trash2, Upload } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SkillDto } from '@zebby/shared'
import {
  SKILL_BODY_MAX,
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
  SKILL_PACKAGE_MAX_BYTES,
  SKILL_REQUIRES_MAX,
} from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  fieldErrorsFromApi,
  focusFirstFieldError,
  Input,
  Modal,
  Spinner,
  TextArea,
  Toggle,
  type FieldErrors,
} from '../components/ui.js'
import { PageHeader } from '../App.js'

function errKeyOf(e: unknown): string {
  return e instanceof ApiError ? e.messageKey : 'error.generic'
}

/** 服务端字段名 → 表单里能就近展示错误的字段 */
const SKILL_SERVER_FIELDS: Record<string, string> = {
  name: 'name',
  description: 'description',
  body: 'body',
}

/** 依赖输入按行或逗号分隔，去空去重并截断到上限 */
function parseRequiresInput(value: string): string[] {
  const result: string[] = []
  for (const part of value.split(/[\n,]+/)) {
    const item = part.trim()
    if (!item || result.includes(item)) continue
    result.push(item)
    if (result.length >= SKILL_REQUIRES_MAX) break
  }
  return result
}

export function SkillsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const [showArchived, setShowArchived] = useState(false)
  const skillsQuery = useQuery({
    queryKey: ['skills', showArchived],
    queryFn: () => api.listSkills(showArchived),
  })

  const [editing, setEditing] = useState<SkillDto | null>(null)
  const [creating, setCreating] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [imported, setImported] = useState<string | null>(null)
  /** 归档/永久删除确认；mode 决定文案与严重程度 */
  const [pending, setPending] = useState<{ skill: SkillDto; mode: 'archive' | 'permanent' } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  /** 导入后是否直接挂给全部分身（追加绑定，不改其它技能） */
  const [applyAll, setApplyAll] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['skills'] })
  const archive = useMutation({ mutationFn: api.archiveSkill })
  const restore = useMutation({ mutationFn: api.restoreSkill })
  const removePermanently = useMutation({ mutationFn: api.deleteSkillPermanently })
  const importSkill = useMutation({
    mutationFn: async (file: File) =>
      file.name.toLowerCase().endsWith('.zip')
        ? api.importSkillPackage(file, applyAll)
        : api.importSkill({
            fileName: file.name,
            content: await file.text(),
            applyToAllPersonas: applyAll,
          }),
    onSuccess: (skill) => {
      setImported(skill.name)
      setImportError(null)
      void invalidate()
    },
    onError: (e) => {
      setImported(null)
      // 404 通常意味着当前服务端还不支持技能包接口（老版本安装包）
      const detail =
        e instanceof ApiError && typeof e.detail === 'string' ? `（${e.detail}）` : ''
      setImportError(
        (e instanceof ApiError && e.status === 404
          ? tt('skills.errServerOld')
          : tt(errKeyOf(e))) + detail,
      )
    },
  })

  /** 统一入口：扩展名与体积先在前端拦一道，避免点了没反应 */
  function startImport(file: File) {
    const name = file.name.toLowerCase()
    if (!name.endsWith('.md') && !name.endsWith('.zip')) {
      setImported(null)
      setImportError(tt('skills.errFileType'))
      return
    }
    if (name.endsWith('.zip') && file.size > SKILL_PACKAGE_MAX_BYTES) {
      setImported(null)
      setImportError(tt('skills.errPackageTooLarge'))
      return
    }
    setImportError(null)
    setImported(null)
    importSkill.mutate(file)
  }

  // 拖拽落到页面其它位置时阻止浏览器直接打开文件，避免把桌面端 webview 导航走
  useEffect(() => {
    const prevent = (e: DragEvent) => e.preventDefault()
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.patchSkill(id, { enabled }),
    onSuccess: invalidate,
  })

  async function handleArchive(s: SkillDto) {
    setActionError(null)
    setPending({ skill: s, mode: 'archive' })
  }

  async function handleRestore(s: SkillDto) {
    setActionError(null)
    try {
      await restore.mutateAsync(s.id)
      await invalidate()
    } catch (e) {
      setActionError(tt(errKeyOf(e)))
    }
  }

  async function handlePermanentDelete(s: SkillDto) {
    setActionError(null)
    setPending({ skill: s, mode: 'permanent' })
  }

  async function confirmPending() {
    if (!pending) return
    setActionError(null)
    try {
      if (pending.mode === 'archive') await archive.mutateAsync(pending.skill.id)
      else await removePermanently.mutateAsync(pending.skill.id)
      await invalidate()
      setPending(null)
    } catch (e) {
      setActionError(tt(errKeyOf(e)))
    }
  }

  const skills = skillsQuery.data?.skills ?? []
  const activeSkills = skills.filter((s) => !s.archivedAt)
  const archivedSkills = skills.filter((s) => s.archivedAt)

  const renderSkillCard = (s: SkillDto) => (
    <Card key={s.id} className="p-4">
      <div className="flex items-start gap-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-card bg-accent-soft text-accent">
          <Lightbulb size={18} strokeWidth={1.5} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium">{s.name}</span>
            {s.alwaysInject ? <Badge tone="accent">{t('skills.alwaysInject')}</Badge> : null}
            {s.builtin ? <Badge tone="accent">{t('skills.builtin')}</Badge> : null}
            {s.packageMeta ? (
              <Badge tone="accent">
                {s.packageMeta.files > 1 ? t('skills.packageWithScripts') : t('skills.package')}
              </Badge>
            ) : null}
            {s.archivedAt ? <Badge tone="muted">{t('skills.archived')}</Badge> : null}
            {!s.enabled ? <Badge tone="muted">{t('common.disabled')}</Badge> : null}
          </div>
          {s.description ? (
            <div className="mt-0.5 truncate text-xs text-tertiary">{s.description}</div>
          ) : null}
          {s.packageMeta ? (
            <div className="mt-0.5 text-xs text-tertiary">
              {tt('skills.packageInfo', {
                files: s.packageMeta.files,
                size: Math.max(1, Math.round(s.packageMeta.bytes / 1024)),
              })}
            </div>
          ) : null}
          <p className="mt-1 line-clamp-2 whitespace-pre-line text-xs text-secondary">{s.body}</p>
          {s.requires.length > 0 ? (
            <div className="mt-1 truncate text-xs text-tertiary">
              {t('skills.requiresLabel')}
              {s.requires.join(' · ')}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {s.archivedAt ? (
            <>
              <Button
                variant="ghost"
                className="px-2"
                onClick={() => void handleRestore(s)}
                aria-label={t('skills.restore')}
                title={t('skills.restore')}
              >
                <RotateCcw size={15} strokeWidth={1.5} />
              </Button>
              <Button
                variant="ghost"
                className="px-2 text-danger hover:text-danger"
                onClick={() => void handlePermanentDelete(s)}
                aria-label={t('skills.permanentDelete')}
                title={t('skills.permanentDelete')}
              >
                <Trash2 size={15} strokeWidth={1.5} />
              </Button>
            </>
          ) : s.builtin ? null : (
            <>
              <Toggle
                checked={s.enabled}
                onChange={(next) => toggle.mutate({ id: s.id, enabled: next })}
                label={t('skills.enabled')}
              />
              <Button
                variant="ghost"
                className="px-2"
                onClick={() => setEditing(s)}
                aria-label={t('common.edit')}
              >
                <Pencil size={15} strokeWidth={1.5} />
              </Button>
              <Button
                variant="ghost"
                className="px-2 text-danger hover:text-danger"
                onClick={() => void handleArchive(s)}
                aria-label={t('common.delete')}
              >
                <Trash2 size={15} strokeWidth={1.5} />
              </Button>
            </>
          )}
        </div>
      </div>
    </Card>
  )

  return (
    <>
      <PageHeader
        title={t('skills.title')}
        subtitle={t('skills.subtitle')}
        action={
          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-secondary">
              <input
                type="checkbox"
                checked={applyAll}
                onChange={(e) => setApplyAll(e.target.checked)}
              />
              {t('skills.applyAll')}
            </label>
            <Button
              variant="ghost"
              aria-pressed={showArchived}
              onClick={() => setShowArchived((open) => !open)}
            >
              <Archive size={15} strokeWidth={1.5} />
              {showArchived ? t('skills.hideArchived') : t('skills.showArchived')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => fileRef.current?.click()}
              disabled={importSkill.isPending}
            >
              {importSkill.isPending ? <Spinner /> : <Upload size={15} strokeWidth={1.5} />}
              {t('skills.import')}
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus size={15} strokeWidth={1.5} />
              {t('skills.add')}
            </Button>
          </div>
        }
      />

      <input
        ref={fileRef}
        type="file"
        accept=".md,.zip,text/markdown,application/zip"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          // 允许重复选择同一文件
          e.target.value = ''
          if (file) startImport(file)
        }}
      />

      <div
        onDragOver={(e) => {
          e.preventDefault()
          if (!importSkill.isPending) setDragActive(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragActive(false)
          const file = e.dataTransfer.files?.[0]
          if (file && !importSkill.isPending) startImport(file)
        }}
      >
        {dragActive ? (
          <div className="mb-3 rounded-card border border-dashed p-6 text-center text-sm text-accent">
            {t('skills.dropHint')}
          </div>
        ) : null}
        {importSkill.isPending ? (
          <div className="mb-3 flex items-center gap-2 rounded-card border p-3 text-sm text-secondary">
            <Spinner />
            {t('skills.importing')}
          </div>
        ) : null}
        {importError ? (
          <div className="mb-3 rounded-card border p-3 text-sm text-danger">{importError}</div>
        ) : null}
        {imported ? (
          <div className="mb-3 rounded-card border p-3 text-sm text-accent">
            {tt('skills.imported', { name: imported })}
          </div>
        ) : null}
        {actionError && !pending ? (
          <div className="mb-3 rounded-card border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
            {actionError}
          </div>
        ) : null}

        {skillsQuery.isLoading ? (
          <div className="flex justify-center py-24 text-secondary">
            <Spinner />
          </div>
        ) : skills.length > 0 ? (
          <div className="flex flex-col gap-3">
            {activeSkills.map(renderSkillCard)}
            {archivedSkills.length > 0 ? (
              <div className="mt-3 flex items-center gap-2 border-t border-line pt-3 text-xs text-tertiary">
                <Archive size={13} strokeWidth={1.5} />
                {tt('skills.archivedCount', { count: archivedSkills.length })}
              </div>
            ) : null}
            {archivedSkills.map(renderSkillCard)}
          </div>
        ) : (
          <EmptyState
            icon={<Lightbulb size={28} strokeWidth={1.5} />}
            text={t('skills.empty')}
            action={
              <Button onClick={() => setCreating(true)}>
                <Plus size={15} strokeWidth={1.5} />
                {t('skills.add')}
              </Button>
            }
          />
        )}
      </div>

      {creating ? (
        <SkillFormModal
          title={t('skills.new')}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false)
            void invalidate()
          }}
        />
      ) : null}
      {editing ? (
        <SkillFormModal
          title={t('skills.edit')}
          skill={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void invalidate()
          }}
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        tone={pending?.mode === 'permanent' ? 'danger' : 'default'}
        title={t(pending?.mode === 'permanent' ? 'skills.permanentTitle' : 'skills.archiveTitle')}
        description={
          <>
            <span>
              {tt(
                pending?.mode === 'permanent' ? 'skills.permanentBody' : 'skills.archiveBody',
                { name: pending?.skill.name ?? '' },
              )}
            </span>
            <span className="text-secondary">
              {t(pending?.mode === 'permanent' ? 'skills.permanentImpact' : 'skills.archiveImpact')}
            </span>
            {pending?.mode === 'permanent' ? (
              <span className="font-medium text-danger">{t('skills.permanentIrreversible')}</span>
            ) : null}
          </>
        }
        confirmLabel={t(
          pending?.mode === 'permanent' ? 'skills.permanentSubmit' : 'skills.archiveSubmit',
        )}
        busy={archive.isPending || removePermanently.isPending}
        error={actionError}
        onConfirm={() => void confirmPending()}
        onClose={() => {
          setPending(null)
          setActionError(null)
        }}
      />
    </>
  )
}

function SkillFormModal({
  title,
  skill,
  onClose,
  onSaved,
}: {
  title: string
  skill?: SkillDto
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const [name, setName] = useState(skill?.name ?? '')
  const [description, setDescription] = useState(skill?.description ?? '')
  const [body, setBody] = useState(skill?.body ?? '')
  const [enabled, setEnabled] = useState(skill?.enabled ?? true)
  const [alwaysInject, setAlwaysInject] = useState(skill?.alwaysInject ?? false)
  const [requiresText, setRequiresText] = useState((skill?.requires ?? []).join('\n'))
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  // 仅在提交校验或服务端校验失败时触发一次聚焦，避免用户改字段时焦点被抢走
  const [errorFocus, setErrorFocus] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const serversQuery = useQuery({
    queryKey: ['mcp-servers'],
    queryFn: api.listMcpServers,
    enabled: pickerOpen,
  })
  const selectedRequires = parseRequiresInput(requiresText)
  const toolOptions = (serversQuery.data?.servers ?? []).flatMap((server) =>
    server.enabled
      ? server.tools.map((tool) => ({ value: `${server.name}/${tool.name}` }))
      : [],
  )

  const toggleRequire = (value: string) => {
    const current = parseRequiresInput(requiresText)
    if (current.includes(value)) {
      setRequiresText(current.filter((item) => item !== value).join('\n'))
      return
    }
    if (current.length >= SKILL_REQUIRES_MAX) return
    setRequiresText([...current, value].join('\n'))
  }

  useEffect(() => {
    if (errorFocus > 0) focusFirstFieldError(bodyRef.current)
  }, [errorFocus])

  const clearError = (key: string) =>
    setFieldErrors((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })

  /** 提交前逐字段校验：一次标出全部不合格字段 */
  function validate(): FieldErrors {
    const errors: FieldErrors = {}
    if (!name.trim()) errors.name = tt('validation.required')
    if (!body.trim()) errors.body = tt('validation.required')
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
    mutationFn: async () => {
      const requires = parseRequiresInput(requiresText)
      if (skill) {
        await api.patchSkill(skill.id, {
          name,
          description,
          body,
          enabled,
          alwaysInject,
          requires,
        })
      } else {
        await api.createSkill({ name, description, body, enabled, alwaysInject, requires })
      }
    },
    onSuccess: onSaved,
    onError: (e) => {
      const mapped = fieldErrorsFromApi(
        e instanceof ApiError ? e.detail : undefined,
        SKILL_SERVER_FIELDS,
        tt('validation.invalidField'),
      )
      setFieldErrors(mapped.fields)
      if (Object.keys(mapped.fields).length > 0) setErrorFocus((n) => n + 1)
      setErrorKey(mapped.hasUnmapped ? errKeyOf(e) : null)
    },
  })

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
      <div className="flex flex-col gap-4">
        <Field label={t('skills.name')} required htmlFor="s-name" error={fieldErrors.name}>
          <Input
            id="s-name"
            value={name}
            maxLength={SKILL_NAME_MAX}
            invalid={Boolean(fieldErrors.name)}
            placeholder={t('skills.namePlaceholder')}
            onChange={(e) => {
              setName(e.target.value)
              clearError('name')
            }}
          />
        </Field>

        <Field
          label={t('skills.description')}
          htmlFor="s-desc"
          hint={t('skills.descriptionHint')}
          error={fieldErrors.description}
        >
          <Input
            id="s-desc"
            value={description}
            maxLength={SKILL_DESCRIPTION_MAX}
            invalid={Boolean(fieldErrors.description)}
            placeholder={t('skills.descriptionPlaceholder')}
            onChange={(e) => {
              setDescription(e.target.value)
              clearError('description')
            }}
          />
        </Field>

        <Field
          label={t('skills.body')}
          required
          htmlFor="s-body"
          hint={t('skills.bodyHint')}
          error={fieldErrors.body}
        >
          <TextArea
            id="s-body"
            rows={10}
            maxLength={SKILL_BODY_MAX}
            value={body}
            invalid={Boolean(fieldErrors.body)}
            placeholder={t('skills.bodyPlaceholder')}
            onChange={(e) => {
              setBody(e.target.value)
              clearError('body')
            }}
          />
          <span className="self-end text-xs text-tertiary">
            {body.length} / {SKILL_BODY_MAX}
          </span>
        </Field>

        <Field
          label={t('skills.requires')}
          htmlFor="s-requires"
          hint={t('skills.requiresHint')}
        >
          <TextArea
            id="s-requires"
            rows={3}
            value={requiresText}
            placeholder={t('skills.requiresPlaceholder')}
            onChange={(e) => setRequiresText(e.target.value)}
          />
          <div className="mt-2 overflow-hidden rounded-card border border-line bg-surface">
            <button
              type="button"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((open) => !open)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-tertiary hover:bg-muted"
            >
              <span>{t('skills.pickTools')}</span>
              <ChevronDown
                size={14}
                className={`transition-transform ${pickerOpen ? 'rotate-180' : ''}`}
              />
            </button>
            {pickerOpen ? (
              <div className="border-t border-line">
                {serversQuery.isPending ? (
                  <div className="flex justify-center px-3 py-3">
                    <Spinner />
                  </div>
                ) : toolOptions.length === 0 ? (
                  <p className="px-3 py-3 text-xs text-tertiary">{t('skills.pickToolsEmpty')}</p>
                ) : (
                  <div className="max-h-44 overflow-y-auto py-1">
                    {toolOptions.map((option) => {
                      const active = selectedRequires.includes(option.value)
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleRequire(option.value)}
                          className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[13px] ${
                            active ? 'bg-accent-soft text-accent' : 'text-secondary hover:bg-muted'
                          }`}
                        >
                          <span className="truncate">{option.value}</span>
                          {active ? <Check size={14} /> : null}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </Field>

        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium text-secondary">{t('skills.enabled')}</span>
          <Toggle checked={enabled} onChange={setEnabled} label={t('skills.enabled')} />
        </div>

        <div>
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-secondary">
              {t('skills.alwaysInject')}
            </span>
            <Toggle
              checked={alwaysInject}
              onChange={setAlwaysInject}
              label={t('skills.alwaysInject')}
            />
          </div>
          <p className="mt-1 text-xs text-tertiary">{t('skills.alwaysInjectHint')}</p>
        </div>

        {errorKey ? <span className="text-[13px] text-danger">{tt(errorKey)}</span> : null}
      </div>
    </Modal>
  )
}
