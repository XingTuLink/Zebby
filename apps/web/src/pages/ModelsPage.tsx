import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Archive,
  ArchiveRestore,
  CheckCircle2,
  Cpu,
  Database,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  XCircle,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  PROVIDER_PRESETS,
  findProviderPreset,
  type EmbeddingConfig,
  type EmbeddingConfigPatchInput,
  type EmbeddingProbeResult,
  type ModelConfig,
  type ModelModality,
  type ModelProbeResult,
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
  Select,
  Spinner,
  Toggle,
  type FieldErrors,
} from '../components/ui.js'
import { TemplateEditor } from '../components/TemplateEditor.js'
import { ProviderIcon } from '../components/ProviderIcon.js'
import { PageHeader } from '../App.js'

interface FormState {
  name: string
  /** 能力类型：建库后不可改 */
  kind: ModelConfig['kind']
  protocol: ModelConfig['protocol']
  baseUrl: string
  modelName: string
  apiKey: string
  priceInput: string
  priceOutput: string
  numCtx: string
  contextBudget: string
  enabled: boolean
  /** TTS 音色清单（逗号分隔）与默认音色 */
  voices: string
  defaultVoice: string
  /** custom_http 的声明式模板（JSON 文本） */
  template: string
  /** 供应商预设 id（只用于表单带出地址，不参与调用） */
  providerPreset: string
  /** llm 可读入的模态 */
  inputModalities: ModelModality[]
}

const EMPTY_FORM: FormState = {
  name: '',
  kind: 'llm',
  protocol: 'openai_compatible',
  baseUrl: '',
  modelName: '',
  apiKey: '',
  // 价格默认留空，由用户按账单填写
  priceInput: '',
  priceOutput: '',
  numCtx: '',
  contextBudget: '',
  enabled: true,
  voices: '',
  defaultVoice: '',
  template: '',
  providerPreset: 'custom',
  inputModalities: ['text'],
}

/** 组装能力参数：TTS 音色 + custom_http 的声明式模板 */
function capabilityFor(form: FormState): Record<string, unknown> {
  const capability: Record<string, unknown> = {}
  if (form.kind === 'tts') {
    // 支持 id、id:名称、id:名称:语言 三种写法
    capability.voices = form.voices
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .map((raw) => {
        const [id, label, lang] = raw.split(':').map((s) => s.trim())
        return {
          id,
          ...(label ? { label } : {}),
          ...(lang ? { lang } : {}),
        }
      })
      .filter((v) => Boolean(v.id))
    const defaultVoiceId = form.defaultVoice.trim()
    if (defaultVoiceId) capability.defaultVoiceId = defaultVoiceId
  }
  if (form.protocol === 'custom_http' && form.template.trim()) {
    try {
      capability.template = JSON.parse(form.template) as unknown
    } catch {
      // 模板不是合法 JSON 时不提交，避免把坏数据写进库
    }
  }
  return capability
}

/** 常见接口前缀：选中后替换掉已有同名后缀，避免拼成 /v1/v1 */
const BASE_URL_SUFFIXES = [
  { value: '/compatible-mode/v1', label: '/compatible-mode/v1 · 百炼兼容模式' },
  { value: '/api/v1', label: '/api/v1 · 百炼原生' },
  { value: '/v1beta', label: '/v1beta · Gemini' },
  { value: '/v1', label: '/v1 · OpenAI 兼容' },
] as const

/** 去掉结尾已知后缀（长后缀先匹配，避免 /api/v1 被当成 /v1） */
function stripKnownSuffix(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '')
  for (const s of BASE_URL_SUFFIXES) {
    if (trimmed.toLowerCase().endsWith(s.value.toLowerCase())) {
      return trimmed.slice(0, trimmed.length - s.value.length)
    }
  }
  return trimmed
}

function withSuffix(url: string, suffix: string): string {
  const base = stripKnownSuffix(url)
  return suffix ? base + suffix : base
}

function suffixOf(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '').toLowerCase()
  for (const s of BASE_URL_SUFFIXES) {
    if (trimmed.endsWith(s.value.toLowerCase())) return s.value
  }
  return ''
}

function errKeyOf(e: unknown): string {
  return e instanceof ApiError ? e.messageKey : 'error.generic'
}

/** 服务端字段名 → 表单里能就近展示错误的字段 */
const MODEL_SERVER_FIELDS: Record<string, string> = {
  name: 'name',
  modelName: 'modelName',
  baseUrl: 'baseUrl',
  apiKey: 'apiKey',
  priceInputPerMtok: 'priceInput',
  priceOutputPerMtok: 'priceOutput',
  numCtx: 'numCtx',
  contextBudget: 'contextBudget',
  capability: 'template',
}

const EMBEDDING_SERVER_FIELDS: Record<string, string> = {
  name: 'name',
  modelName: 'modelName',
  baseUrl: 'baseUrl',
  apiKey: 'apiKey',
}

/** 接口地址是否可用：千问 WS 允许不带协议的域名，其余要求 http(s) */
function baseUrlInvalid(raw: string, protocol: ModelConfig['protocol']): boolean {
  const value = raw.trim()
  if (!value || /\s/.test(value)) return true
  if (protocol === 'dashscope_ws') return false
  return !/^https?:\/\/[^/\s]+/i.test(value)
}

/** 留空视为未填写；填写时必须是不小于 min 的数字 */
function optionalNumberInvalid(raw: string, integer: boolean, min: number): boolean {
  const value = raw.trim()
  if (!value) return false
  const n = Number(value)
  if (!Number.isFinite(n) || n < min) return true
  return integer && !Number.isInteger(n)
}

export function ModelsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const [showArchived, setShowArchived] = useState(false)
  const modelsQuery = useQuery({
    queryKey: ['models', showArchived],
    queryFn: () => api.listModels(showArchived),
  })

  const [editing, setEditing] = useState<ModelConfig | null>(null)
  const [creating, setCreating] = useState(false)
  const [probe, setProbe] = useState<Record<string, ModelProbeResult>>({})
  const [testingId, setTestingId] = useState<string | null>(null)
  const [pending, setPending] = useState<{ model: ModelConfig; action: 'delete' | 'restore' } | null>(null)
  const [pendingError, setPendingError] = useState<string | null>(null)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['models'] })
  const remove = useMutation({
    mutationFn: api.deleteModel,
    onSuccess: invalidate,
  })
  const restore = useMutation({
    mutationFn: api.restoreModel,
    onSuccess: invalidate,
  })
  const setDefault = useMutation({
    mutationFn: (id: string) => api.patchModel(id, { isDefault: true }),
    onSuccess: invalidate,
  })

  async function handleDelete(m: ModelConfig) {
    setPendingError(null)
    setPending({ model: m, action: 'delete' })
  }

  async function handleRestore(m: ModelConfig) {
    setPendingError(null)
    setPending({ model: m, action: 'restore' })
  }

  async function confirmModelAction() {
    if (!pending) return
    setPendingError(null)
    try {
      if (pending.action === 'delete') await remove.mutateAsync(pending.model.id)
      else await restore.mutateAsync(pending.model.id)
      setPending(null)
    } catch (e) {
      setPendingError(tt(errKeyOf(e)))
    }
  }

  async function handleTest(m: ModelConfig) {
    setTestingId(m.id)
    try {
      const result = await api.testModel(m.id)
      setProbe((p) => ({ ...p, [m.id]: result }))
    } finally {
      setTestingId(null)
    }
  }

  return (
    <>
      <PageHeader
        title={t('models.title')}
        subtitle={t('models.subtitle')}
        action={
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              aria-pressed={showArchived}
              onClick={() => setShowArchived((open) => !open)}
            >
              <Archive size={15} strokeWidth={1.5} />
              {showArchived ? t('models.hideArchived') : t('models.showArchived')}
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus size={15} strokeWidth={1.5} />
              {t('models.add')}
            </Button>
          </div>
        }
      />

      {modelsQuery.isLoading ? (
        <div className="flex justify-center py-24 text-secondary">
          <Spinner />
        </div>
      ) : modelsQuery.data && modelsQuery.data.length > 0 ? (
        <div className="flex flex-col gap-3">
          {modelsQuery.data.map((m) => {
            const result = probe[m.id]
            const testing = testingId === m.id
            const archived = Boolean(m.archivedAt)
            return (
              <Card key={m.id} className={`p-4${archived ? ' text-tertiary opacity-75' : ''}`}>
                {/* 窄屏：信息在上、操作在下；宽屏回到一行 */}
                <div className="flex flex-wrap items-start gap-3 sm:flex-nowrap sm:items-center sm:gap-4">
                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-card ${
                      archived ? 'bg-surface opacity-60' : 'bg-surface'
                    }`}
                  >
                    <ProviderIcon presetId={m.providerPreset} size={26} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{m.name}</span>
                      {archived ? <Badge tone="muted">{t('models.archived')}</Badge> : null}
                      {m.isDefault ? (
                        <Badge tone="accent">
                          <span className="flex items-center gap-1">
                            <Star size={11} strokeWidth={1.8} />
                            {t('models.defaultBadge')}
                          </span>
                        </Badge>
                      ) : null}
                      {!m.enabled ? (
                        <Badge tone="muted">{t('common.disabled')}</Badge>
                      ) : null}
                      <Badge tone="muted">
                        {m.kind === 'llm'
                          ? t('models.kindLlm')
                          : m.kind === 'image'
                            ? t('models.kindImage')
                            : m.kind === 'video'
                              ? t('models.kindVideo')
                              : m.kind === 'asr'
                                ? t('models.kindAsr')
                                : t('models.kindTts')}
                      </Badge>
                      <Badge tone="muted">
                        {m.protocol === 'ollama'
                          ? t('models.protocolOllama')
                          : t('models.protocolOpenai')}
                      </Badge>
                    </div>
                    <div className="mt-0.5 break-all text-xs text-tertiary">
                      {m.baseUrl} · {m.modelName}
                      {m.priceInputPerMtok > 0 || m.priceOutputPerMtok > 0
                        ? ` · ¥${m.priceInputPerMtok}/${m.priceOutputPerMtok}`
                        : ''}
                      {m.kind === 'llm' && m.inputModalities.length > 1
                        ? ` · ${m.inputModalities.join('/')}`
                        : ''}
                    </div>
                  </div>
                  <div className="flex w-full items-center gap-1.5 sm:w-auto sm:shrink-0">
                    {archived ? (
                      <Button
                        variant="secondary"
                        onClick={() => void handleRestore(m)}
                        disabled={restore.isPending}
                        className="whitespace-nowrap"
                      >
                        <ArchiveRestore size={14} strokeWidth={1.5} />
                        {t('models.restore')}
                      </Button>
                    ) : (
                      <>
                        {!m.isDefault ? (
                          <Button
                            variant="secondary"
                            onClick={() => setDefault.mutate(m.id)}
                            disabled={setDefault.isPending}
                            title={t('models.setDefaultHint')}
                            className="whitespace-nowrap"
                          >
                            <Star size={14} strokeWidth={1.5} />
                            {t('models.setDefault')}
                          </Button>
                        ) : null}
                        <Button
                          variant="secondary"
                          onClick={() => void handleTest(m)}
                          className="whitespace-nowrap"
                        >
                          {testing ? <Spinner /> : null}
                          {t('models.test')}
                        </Button>
                        <Button
                          variant="ghost"
                          className="ml-auto shrink-0 px-2 sm:ml-0"
                          onClick={() => setEditing(m)}
                          aria-label={t('common.edit')}
                        >
                          <Pencil size={15} strokeWidth={1.5} />
                        </Button>
                        <Button
                          variant="ghost"
                          className="shrink-0 px-2 text-danger hover:text-danger"
                          onClick={() => void handleDelete(m)}
                          aria-label={t('common.delete')}
                        >
                          <Trash2 size={15} strokeWidth={1.5} />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {result && !archived ? <ProbeResult result={result} pending={testing} /> : null}
              </Card>
            )
          })}
        </div>
      ) : (
        <EmptyState
          icon={<Cpu size={28} strokeWidth={1.5} />}
          text={t('models.empty')}
          action={
            <Button onClick={() => setCreating(true)}>
              <Plus size={15} strokeWidth={1.5} />
              {t('models.add')}
            </Button>
          }
        />
      )}

      <EmbeddingSection />

      {creating ? (
        <ModelFormModal
          title={t('models.new')}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false)
            void invalidate()
          }}
        />
      ) : null}
      {editing ? (
        <ModelFormModal
          title={t('models.edit')}
          model={editing}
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
        title={t(pending?.action === 'restore' ? 'models.restoreTitle' : 'models.deleteTitle')}
        description={
          <>
            <span>
              {tt(pending?.action === 'restore' ? 'models.restoreBody' : 'models.deleteBody', {
                name: pending?.model.name ?? '',
              })}
            </span>
            <span className="text-secondary">
              {t(pending?.action === 'restore' ? 'models.restoreImpact' : 'models.deleteImpact')}
            </span>
          </>
        }
        confirmLabel={t(
          pending?.action === 'restore' ? 'models.restoreSubmit' : 'models.deleteSubmit',
        )}
        busy={remove.isPending || restore.isPending}
        error={pendingError}
        onConfirm={() => void confirmModelAction()}
        onClose={() => {
          setPending(null)
          setPendingError(null)
        }}
      />
    </>
  )
}

function ProbeResult({
  result,
  pending,
}: {
  result: ModelProbeResult
  pending: boolean
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  if (pending) {
    return (
      <div className="mt-3 flex items-center gap-2 text-[13px] text-secondary">
        <Spinner />
        {t('models.testing')}
      </div>
    )
  }
  if (result.ok) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-tag bg-success-soft px-3 py-2 text-[13px] text-success">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <CheckCircle2 size={14} strokeWidth={1.5} />
          {t('models.testOk')}
        </span>
        <span>
          {t('models.latency')} {result.latencyMs}
          {t('models.ms')}
        </span>
        {result.tokensIn !== undefined ? (
          <span>
            {t('models.tokensIn')} {result.tokensIn}
          </span>
        ) : null}
        {result.tokensOut !== undefined ? (
          <span>
            {t('models.tokensOut')} {result.tokensOut}
          </span>
        ) : null}
        {result.estimated ? (
          <span className="text-xs opacity-80">({t('models.estimated')})</span>
        ) : null}
      </div>
    )
  }
  return (
    <div className="mt-3 flex items-center gap-1.5 rounded-tag bg-danger-soft px-3 py-2 text-[13px] text-danger">
      <XCircle size={14} strokeWidth={1.5} />
      {tt(result.errorKey ?? 'error.generic')}
    </div>
  )
}

function ModelFormModal({
  title,
  model,
  onClose,
  onSaved,
}: {
  title: string
  model?: ModelConfig
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const editing = Boolean(model)
  const [form, setForm] = useState<FormState>(
    model
      ? {
          name: model.name,
          kind: model.kind,
          protocol: model.protocol,
          baseUrl: model.baseUrl,
          modelName: model.modelName,
          apiKey: '',
          priceInput:
            model.priceInputPerMtok > 0 ? String(model.priceInputPerMtok) : '',
          priceOutput:
            model.priceOutputPerMtok > 0 ? String(model.priceOutputPerMtok) : '',
          numCtx: model.numCtx == null ? '' : String(model.numCtx),
          contextBudget: model.contextBudget == null ? '' : String(model.contextBudget),
          enabled: model.enabled,
          voices: (model.capability?.voices ?? [])
            .map((v) => [v.id, v.label, v.lang].filter(Boolean).join(':'))
            .join(', '),
          defaultVoice: model.capability?.defaultVoiceId ?? '',
          template: model.capability?.template
            ? JSON.stringify(model.capability.template, null, 2)
            : '',
          providerPreset: model.providerPreset ?? 'custom',
          inputModalities: model.inputModalities,
        }
      : EMPTY_FORM,
  )
  const [clearKey, setClearKey] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(editing)
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [modelsHint, setModelsHint] = useState<string | null>(null)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  // 仅在提交校验或服务端校验失败时触发一次聚焦，避免用户改字段时焦点被抢走
  const [errorFocus, setErrorFocus] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null)

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }))
    setFieldErrors((prev) => {
      const field = String(key)
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  const selectedPreset = findProviderPreset(form.providerPreset)

  /** 由服务端代请求供应商的模型清单，避免浏览器跨域与密钥暴露在前端请求里 */
  async function fetchModels() {
    if (modelsBusy || !form.baseUrl.trim()) return
    setModelsBusy(true)
    setModelsError(null)
    setModelsHint(null)
    setModelOptions([])
    try {
      const result = await api.probeModelList({
        id: model?.id,
        protocol: form.protocol,
        baseUrl: form.baseUrl,
        ...(form.apiKey ? { apiKey: form.apiKey } : {}),
      })
      if (!result.ok) {
        setModelsError(tt(result.errorKey ?? 'model.network_error'))
        return
      }
      setModelOptions(result.models)
      setModelsHint(
        result.models.length > 0
          ? t('models.modelsCount', { count: result.models.length })
          : t('models.modelsEmpty'),
      )
    } catch (err) {
      setModelsError(tt(errKeyOf(err)))
    } finally {
      setModelsBusy(false)
    }
  }

  useEffect(() => {
    if (errorFocus > 0) focusFirstFieldError(bodyRef.current)
  }, [errorFocus])

  /** 提交前逐字段校验：一次标出全部不合格字段 */
  function validate(): FieldErrors {
    const errors: FieldErrors = {}
    if (!form.name.trim()) errors.name = tt('validation.required')
    if (!form.modelName.trim()) errors.modelName = tt('validation.required')
    if (!form.baseUrl.trim()) errors.baseUrl = tt('validation.required')
    else if (baseUrlInvalid(form.baseUrl, form.protocol)) {
      errors.baseUrl = tt('validation.invalidUrl')
    }
    if (optionalNumberInvalid(form.priceInput, false, 0)) {
      errors.priceInput = tt('validation.invalidNonNegative')
    }
    if (optionalNumberInvalid(form.priceOutput, false, 0)) {
      errors.priceOutput = tt('validation.invalidNonNegative')
    }
    if (form.kind === 'llm' && optionalNumberInvalid(form.numCtx, true, 1)) {
      errors.numCtx = tt('validation.invalidNumber')
    }
    if (optionalNumberInvalid(form.contextBudget, true, 1)) {
      errors.contextBudget = tt('validation.invalidNumber')
    }
    if (form.protocol === 'custom_http' && form.template.trim()) {
      try {
        JSON.parse(form.template)
      } catch {
        errors.template = tt('validation.invalidJson')
      }
    }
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
      const priceInput = Number(form.priceInput) || 0
      const priceOutput = Number(form.priceOutput) || 0
      // 对话模型的窗口对所有协议都参与预算推导；Ollama 还会作为 num_ctx 下发
      const numCtx = form.kind === 'llm' && form.numCtx ? Number(form.numCtx) : null
      // 文档注入预算：留空按模型窗口推导，窗口未知时回落 16000
      const contextBudget = form.contextBudget ? Number(form.contextBudget) : null
      if (editing && model) {
        await api.patchModel(model.id, {
          name: form.name,
          protocol: form.protocol,
          ...(form.kind !== 'llm' ? { capability: capabilityFor(form) } : {}),
          baseUrl: form.baseUrl,
          modelName: form.modelName,
          providerPreset: form.providerPreset,
          ...(form.kind === 'llm' ? { inputModalities: form.inputModalities } : {}),
          priceInputPerMtok: priceInput,
          priceOutputPerMtok: priceOutput,
          numCtx,
          contextBudget,
          enabled: form.enabled,
          ...(clearKey
            ? { apiKey: null }
            : form.apiKey
              ? { apiKey: form.apiKey }
              : {}),
        })
      } else {
        await api.createModel({
          name: form.name,
          kind: form.kind,
          ...(form.kind !== 'llm' ? { capability: capabilityFor(form) } : {}),
          protocol: form.protocol,
          baseUrl: form.baseUrl,
          modelName: form.modelName,
          providerPreset: form.providerPreset,
          ...(form.kind === 'llm' ? { inputModalities: form.inputModalities } : {}),
          apiKey: form.apiKey || null,
          priceInputPerMtok: priceInput,
          priceOutputPerMtok: priceOutput,
          numCtx,
          contextBudget,
          enabled: form.enabled,
        })
      }
    },
    onSuccess: onSaved,
    onError: (e) => {
      const serverFields = { ...MODEL_SERVER_FIELDS }
      // 模板字段只在 custom_http 时渲染，避免错误映射到看不见的控件
      if (form.protocol !== 'custom_http') delete serverFields.capability
      const mapped = fieldErrorsFromApi(
        e instanceof ApiError ? e.detail : undefined,
        serverFields,
        tt('validation.invalidField'),
      )
      setFieldErrors(mapped.fields)
      if (Object.keys(mapped.fields).length > 0) setErrorFocus((n) => n + 1)
      setErrorKey(mapped.hasUnmapped ? errKeyOf(e) : null)
    },
  })

  const [draftProbe, setDraftProbe] = useState<ModelProbeResult | null>(null)
  const [draftProbing, setDraftProbing] = useState(false)

  /** 用当前表单值探测，改完地址/模型/Key 就能当场验证 */
  async function probeDraft() {
    if (draftProbing) return
    setDraftProbing(true)
    setDraftProbe(null)
    try {
      const result = await api.probeModelConfigDraft({
        ...(model ? { id: model.id } : {}),
        kind: form.kind,
        protocol: form.protocol,
        baseUrl: form.baseUrl,
        modelName: form.modelName,
        ...(form.apiKey ? { apiKey: form.apiKey } : {}),
        ...(form.kind !== 'llm' ? { capability: capabilityFor(form) } : {}),
      })
      setDraftProbe(result)
    } catch (e) {
      setErrorKey(errKeyOf(e))
    } finally {
      setDraftProbing(false)
    }
  }

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      bodyRef={bodyRef}
      size="xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => void probeDraft()} disabled={draftProbing}>
            {draftProbing ? <Spinner /> : null}
            {t('models.testDraft')}
          </Button>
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
        {draftProbe ? <ProbeResult result={draftProbe} pending={draftProbing} /> : null}
        <Field label={t('models.name')} required htmlFor="m-name" error={fieldErrors.name}>
          <Input
            id="m-name"
            value={form.name}
            maxLength={40}
            invalid={Boolean(fieldErrors.name)}
            placeholder={t('models.namePlaceholder')}
            onChange={(e) => set('name', e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('models.kind')} hint={t('models.kindHint')} htmlFor="m-kind">
            <Select
              id="m-kind"
              value={form.kind}
              disabled={Boolean(model)}
              onChange={(e) => set('kind', e.target.value as FormState['kind'])}
            >
              <option value="llm">{t('models.kindLlm')}</option>
              <option value="image">{t('models.kindImage')}</option>
              <option value="video">{t('models.kindVideo')}</option>
              <option value="asr">{t('models.kindAsr')}</option>
              <option value="tts">{t('models.kindTts')}</option>
            </Select>
          </Field>
          <Field
            label={t('models.providerPreset')}
            hint={
              selectedPreset?.hint
                ? `${t('models.providerPresetHint')} · ${selectedPreset.hint}`
                : t('models.providerPresetHint')
            }
            htmlFor="m-preset"
          >
            <Select
              id="m-preset"
              value={form.providerPreset}
              onChange={(e) => {
                const preset = findProviderPreset(e.target.value)
                setModelOptions([])
                setModelsError(null)
                setModelsHint(null)
                setForm((f) => ({
                  ...f,
                  providerPreset: e.target.value,
                  ...(preset?.baseUrl
                    ? { baseUrl: preset.baseUrl, protocol: preset.protocol }
                    : {}),
                }))
              }}
            >
              {PROVIDER_PRESETS.filter((p) => p.kinds.includes(form.kind)).map((p) => (
                <option key={p.id} value={p.id}>
                  <span className="flex items-center gap-2">
                    <ProviderIcon presetId={p.id} size={16} />
                    {p.label}
                  </span>
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {form.kind === 'llm' ? (
          <Field
            label={t('models.inputModalities')}
            hint={t('models.inputModalitiesHint')}
          >
            <div className="flex flex-wrap gap-3">
              {(
                [
                  ['text', t('models.modalityText')],
                  ['image', t('models.modalityImage')],
                  ['video', t('models.modalityVideo')],
                  ['audio', t('models.modalityAudio')],
                ] as Array<[ModelModality, string]>
              ).map(([value, label]) => (
                <label key={value} className="flex items-center gap-1.5 text-[13px] text-secondary">
                  <input
                    type="checkbox"
                    checked={form.inputModalities.includes(value)}
                    onChange={(e) =>
                      set(
                        'inputModalities',
                        e.target.checked
                          ? [...form.inputModalities, value]
                          : form.inputModalities.filter((m) => m !== value),
                      )
                    }
                    className="accent-[var(--color-accent)]"
                  />
                  {label}
                </label>
              ))}
            </div>
          </Field>
        ) : null}

        {form.kind === 'tts' ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('models.voices')} hint={t('models.voicesHint')} htmlFor="m-voices">
              <Input
                id="m-voices"
                value={form.voices}
                placeholder="longanlingxin:龙安灵心, longanlufeng:龙安鲁风"
                onChange={(e) => set('voices', e.target.value)}
              />
            </Field>
            <Field label={t('models.defaultVoice')} htmlFor="m-default-voice">
              <Input
                id="m-default-voice"
                value={form.defaultVoice}
                placeholder="alloy"
                onChange={(e) => set('defaultVoice', e.target.value)}
              />
            </Field>
          </div>
        ) : null}

        <Field label={t('models.modelName')} required htmlFor="m-model" error={fieldErrors.modelName}>
          <div className="flex items-center gap-2">
            <Input
              id="m-model"
              value={form.modelName}
              invalid={Boolean(fieldErrors.modelName)}
              placeholder={t('models.modelNamePlaceholder')}
              onChange={(e) => set('modelName', e.target.value)}
              className="flex-1"
            />
            <Button
              type="button"
              variant="secondary"
              className="shrink-0 whitespace-nowrap"
              disabled={modelsBusy || !form.baseUrl.trim()}
              onClick={() => void fetchModels()}
            >
              {modelsBusy ? <Spinner /> : <RefreshCw size={14} strokeWidth={1.5} />}
              {modelsBusy ? t('models.fetchingModels') : t('models.fetchModels')}
            </Button>
          </div>
          {modelOptions.length > 0 ? (
            <Select
              aria-label={t('models.pickModel')}
              value={modelOptions.includes(form.modelName) ? form.modelName : ''}
              onChange={(e) => {
                if (e.target.value) set('modelName', e.target.value)
              }}
            >
              <option value="">{t('models.pickModel')}</option>
              {modelOptions.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </Select>
          ) : null}
          {modelsError ? (
            <span className="text-xs text-danger">{modelsError}</span>
          ) : modelsHint ? (
            <span className="text-xs text-tertiary">{modelsHint}</span>
          ) : !form.baseUrl.trim() ? (
            <span className="text-xs text-tertiary">{t('models.fetchNeedsBaseUrl')}</span>
          ) : null}
        </Field>

        <Field
          label={t('models.apiKey')}
          htmlFor="m-key"
          error={fieldErrors.apiKey}
          hint={
            editing
              ? t('models.apiKeySetHint')
              : form.apiKey
                ? t('models.apiKeyNewHint')
                : t('models.apiKeyEmptyHint')
          }
        >
          <Input
            id="m-key"
            type="password"
            dir="ltr"
            value={clearKey ? '' : form.apiKey}
            disabled={clearKey}
            invalid={Boolean(fieldErrors.apiKey)}
            autoComplete="new-password"
            onChange={(e) => set('apiKey', e.target.value)}
          />
        </Field>
        {editing ? (
          <label className="flex items-center gap-2 text-[13px] text-secondary">
            <input
              type="checkbox"
              checked={clearKey}
              onChange={(e) => setClearKey(e.target.checked)}
              className="accent-[var(--color-accent)]"
            />
            <KeyRound size={13} strokeWidth={1.5} />
            {t('models.clearKey')}
          </label>
        ) : null}

        <details
          open={advancedOpen}
          onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
          className="rounded-card border border-line px-3 py-2"
        >
          <summary className="cursor-pointer select-none text-[13px] font-medium text-secondary">
            {t('models.advanced')}
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            <Field label={t('models.protocol')} htmlFor="m-protocol">
              <Select
                id="m-protocol"
                value={form.protocol}
                onChange={(e) => set('protocol', e.target.value as FormState['protocol'])}
              >
                <option value="openai_compatible">{t('models.protocolOpenai')}</option>
                <option value="ollama">{t('models.protocolOllama')}</option>
                <option value="dashscope_ws">{t('models.protocolDashscopeWs')}</option>
                <option value="custom_http">{t('models.protocolCustomHttp')}</option>
              </Select>
            </Field>

            {form.protocol === 'custom_http' ? (
              <Field
                label={t('models.template')}
                hint={t('models.templateHint')}
                error={fieldErrors.template}
              >
                <TemplateEditor
                  value={form.template}
                  onChange={(v) => set('template', v)}
                  kind={form.kind === 'tts' ? 'tts' : 'asr'}
                />
              </Field>
            ) : null}

            <Field
              label={t('models.baseUrl')}
              required
              htmlFor="m-url"
              hint={t('models.baseUrlSuffixHint')}
              error={fieldErrors.baseUrl}
            >
              <div className="flex items-center gap-2">
                <Input
                  id="m-url"
                  value={form.baseUrl}
                  dir="ltr"
                  invalid={Boolean(fieldErrors.baseUrl)}
                  placeholder={t('models.baseUrlPlaceholder')}
                  onChange={(e) => set('baseUrl', e.target.value)}
                  className="flex-1"
                />
                {/* 已是完整路径的协议（千问 WS）或本地 Ollama 不需要后缀选择 */}
                {form.protocol === 'openai_compatible' || form.protocol === 'custom_http' ? (
                  <Select
                    aria-label={t('models.baseUrlSuffix')}
                    value={suffixOf(form.baseUrl)}
                    onChange={(e) => set('baseUrl', withSuffix(form.baseUrl, e.target.value))}
                    className="w-52 shrink-0"
                  >
                    <option value="">{t('models.baseUrlSuffixNone')}</option>
                    {BASE_URL_SUFFIXES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                ) : null}
              </div>
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t('models.priceInput')}
                hint={t('models.priceHint')}
                htmlFor="m-pi"
                error={fieldErrors.priceInput}
              >
                <Input
                  id="m-pi"
                  type="number"
                  min="0"
                  step="0.01"
                  dir="ltr"
                  value={form.priceInput}
                  placeholder="0"
                  invalid={Boolean(fieldErrors.priceInput)}
                  onChange={(e) => set('priceInput', e.target.value)}
                />
              </Field>
              <Field
                label={t('models.priceOutput')}
                hint={t('models.priceHint')}
                htmlFor="m-po"
                error={fieldErrors.priceOutput}
              >
                <Input
                  id="m-po"
                  type="number"
                  min="0"
                  step="0.01"
                  dir="ltr"
                  value={form.priceOutput}
                  placeholder="0"
                  invalid={Boolean(fieldErrors.priceOutput)}
                  onChange={(e) => set('priceOutput', e.target.value)}
                />
              </Field>
            </div>

            {form.kind === 'llm' ? (
              <Field
                label={t('models.numCtx')}
                htmlFor="m-numctx"
                hint={t('models.numCtxHint')}
                error={fieldErrors.numCtx}
              >
                <Input
                  id="m-numctx"
                  type="number"
                  min="1"
                  step="1"
                  dir="ltr"
                  value={form.numCtx}
                  invalid={Boolean(fieldErrors.numCtx)}
                  onChange={(e) => set('numCtx', e.target.value)}
                />
              </Field>
            ) : null}

            <Field
              label={t('models.contextBudget')}
              htmlFor="m-budget"
              hint={t('models.contextBudgetHint')}
              error={fieldErrors.contextBudget}
            >
              <Input
                id="m-budget"
                type="number"
                min="1"
                step="1000"
                dir="ltr"
                value={form.contextBudget}
                placeholder="16000"
                invalid={Boolean(fieldErrors.contextBudget)}
                onChange={(e) => set('contextBudget', e.target.value)}
              />
            </Field>
          </div>
        </details>

        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium text-secondary">
            {t('models.enabled')}
          </span>
          <Toggle
            checked={form.enabled}
            onChange={(v) => set('enabled', v)}
            label={t('models.enabled')}
          />
        </div>

        {errorKey ? (
          <span className="text-[13px] text-danger">{tt(errorKey)}</span>
        ) : null}
      </div>
    </Modal>
  )
}

/* ------------------------------- 向量检索 ------------------------------- */

interface EmbeddingFormState {
  name: string
  protocol: EmbeddingConfig['protocol']
  baseUrl: string
  modelName: string
  apiKey: string
  enabled: boolean
}

const EMPTY_EMBEDDING_FORM: EmbeddingFormState = {
  name: '',
  protocol: 'openai_compatible',
  baseUrl: '',
  modelName: '',
  apiKey: '',
  enabled: true,
}

/** 工作区级向量检索配置：至多一个启用中，启用后后台补建房间文档向量 */
function EmbeddingSection() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const listQuery = useQuery({ queryKey: ['embeddings'], queryFn: api.listEmbeddings })

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<EmbeddingConfig | null>(null)
  const [probe, setProbe] = useState<Record<string, EmbeddingProbeResult>>({})
  const [testingId, setTestingId] = useState<string | null>(null)
  const [pending, setPending] = useState<EmbeddingConfig | null>(null)
  const [pendingError, setPendingError] = useState<string | null>(null)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['embeddings'] })
  const remove = useMutation({ mutationFn: api.deleteEmbedding, onSuccess: invalidate })
  const enable = useMutation({
    mutationFn: (id: string) => api.patchEmbedding(id, { enabled: true }),
    onSuccess: invalidate,
  })

  async function handleDelete(item: EmbeddingConfig) {
    setPendingError(null)
    setPending(item)
  }

  async function confirmDelete() {
    if (!pending) return
    setPendingError(null)
    try {
      await remove.mutateAsync(pending.id)
      setPending(null)
    } catch (e) {
      setPendingError(tt(errKeyOf(e)))
    }
  }

  async function handleTest(item: EmbeddingConfig) {
    setTestingId(item.id)
    try {
      const result = await api.testEmbedding(item.id)
      setProbe((p) => ({ ...p, [item.id]: result }))
    } finally {
      setTestingId(null)
    }
  }

  const items = listQuery.data ?? []

  return (
    <section className="mt-8">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Database size={15} strokeWidth={1.5} />
            {t('embedding.title')}
          </h2>
          <p className="mt-1 text-xs text-tertiary">{t('embedding.subtitle')}</p>
        </div>
        <Button variant="secondary" onClick={() => setCreating(true)} className="shrink-0 whitespace-nowrap">
          <Plus size={15} strokeWidth={1.5} />
          {t('embedding.add')}
        </Button>
      </div>

      {listQuery.isLoading ? (
        <div className="flex justify-center py-10 text-secondary">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <p className="rounded-card border border-dashed border-line px-4 py-6 text-center text-xs text-tertiary">
          {t('embedding.empty')}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => {
            const result = probe[item.id]
            const testing = testingId === item.id
            return (
              <Card key={item.id} className="p-4">
                <div className="flex flex-wrap items-start gap-3 sm:flex-nowrap sm:items-center sm:gap-4">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-card bg-accent-soft text-accent">
                    <Database size={18} strokeWidth={1.5} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{item.name}</span>
                      {item.enabled ? (
                        <Badge tone="accent">{t('embedding.enabledBadge')}</Badge>
                      ) : (
                        <Badge tone="muted">{t('common.disabled')}</Badge>
                      )}
                      <Badge tone="muted">
                        {item.protocol === 'ollama'
                          ? t('models.protocolOllama')
                          : t('models.protocolOpenai')}
                      </Badge>
                    </div>
                    <div className="mt-0.5 break-all text-xs text-tertiary">
                      {item.baseUrl} · {item.modelName}
                      {item.dims > 0 ? ` · ${t('embedding.dims')} ${item.dims}` : ''}
                    </div>
                  </div>
                  <div className="flex w-full items-center gap-1.5 sm:w-auto sm:shrink-0">
                    {!item.enabled ? (
                      <Button
                        variant="secondary"
                        onClick={() => enable.mutate(item.id)}
                        disabled={enable.isPending}
                        className="whitespace-nowrap"
                      >
                        {t('embedding.enable')}
                      </Button>
                    ) : null}
                    <Button
                      variant="secondary"
                      onClick={() => void handleTest(item)}
                      className="whitespace-nowrap"
                    >
                      {testing ? <Spinner /> : null}
                      {t('models.test')}
                    </Button>
                    <Button
                      variant="ghost"
                      className="ml-auto shrink-0 px-2 sm:ml-0"
                      onClick={() => setEditing(item)}
                      aria-label={t('common.edit')}
                    >
                      <Pencil size={15} strokeWidth={1.5} />
                    </Button>
                    <Button
                      variant="ghost"
                      className="shrink-0 px-2 text-danger hover:text-danger"
                      onClick={() => void handleDelete(item)}
                      aria-label={t('common.delete')}
                    >
                      <Trash2 size={15} strokeWidth={1.5} />
                    </Button>
                  </div>
                </div>
                {result ? <EmbeddingProbe result={result} /> : null}
              </Card>
            )
          })}
        </div>
      )}

      <p className="mt-3 text-xs text-tertiary">{t('embedding.note')}</p>

      {creating ? (
        <EmbeddingFormModal
          title={t('embedding.new')}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false)
            void invalidate()
          }}
        />
      ) : null}
      {editing ? (
        <EmbeddingFormModal
          title={t('embedding.edit')}
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void invalidate()
          }}
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        title={t('embedding.deleteTitle')}
        description={
          <>
            <span>{tt('embedding.deleteBody', { name: pending?.name ?? '' })}</span>
            <span className="text-secondary">{t('embedding.deleteImpact')}</span>
            <span className="font-medium text-danger">{t('embedding.deleteIrreversible')}</span>
          </>
        }
        confirmLabel={t('embedding.deleteSubmit')}
        busy={remove.isPending}
        error={pendingError}
        onConfirm={() => void confirmDelete()}
        onClose={() => {
          setPending(null)
          setPendingError(null)
        }}
      />
    </section>
  )
}

function EmbeddingProbe({ result }: { result: EmbeddingProbeResult }) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  if (result.ok) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-tag bg-success-soft px-3 py-2 text-[13px] text-success">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <CheckCircle2 size={14} strokeWidth={1.5} />
          {t('models.testOk')}
        </span>
        <span>
          {t('models.latency')} {result.latencyMs}
          {t('models.ms')}
        </span>
        {result.dims ? (
          <span>
            {t('embedding.dims')} {result.dims}
          </span>
        ) : null}
      </div>
    )
  }
  return (
    <div className="mt-3 flex items-center gap-1.5 rounded-tag bg-danger-soft px-3 py-2 text-[13px] text-danger">
      <XCircle size={14} strokeWidth={1.5} />
      {tt(result.errorKey ?? 'error.generic')}
    </div>
  )
}

function EmbeddingFormModal({
  title,
  item,
  onClose,
  onSaved,
}: {
  title: string
  item?: EmbeddingConfig
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const tt = t as (key: string) => string
  const editing = Boolean(item)
  const [form, setForm] = useState<EmbeddingFormState>(
    item
      ? {
          name: item.name,
          protocol: item.protocol,
          baseUrl: item.baseUrl,
          modelName: item.modelName,
          apiKey: '',
          enabled: item.enabled,
        }
      : EMPTY_EMBEDDING_FORM,
  )
  const [clearKey, setClearKey] = useState(false)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  // 仅在提交校验或服务端校验失败时触发一次聚焦，避免用户改字段时焦点被抢走
  const [errorFocus, setErrorFocus] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null)

  const set = <K extends keyof EmbeddingFormState>(key: K, value: EmbeddingFormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }))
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
    if (!form.name.trim()) errors.name = tt('validation.required')
    if (!form.modelName.trim()) errors.modelName = tt('validation.required')
    if (!form.baseUrl.trim()) errors.baseUrl = tt('validation.required')
    else if (!/^https?:\/\/[^/\s]+/i.test(form.baseUrl.trim())) {
      errors.baseUrl = tt('validation.invalidUrl')
    }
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
      if (editing && item) {
        const patch: EmbeddingConfigPatchInput = {
          name: form.name,
          protocol: form.protocol,
          baseUrl: form.baseUrl,
          modelName: form.modelName,
          enabled: form.enabled,
          ...(clearKey ? { apiKey: null } : form.apiKey ? { apiKey: form.apiKey } : {}),
        }
        await api.patchEmbedding(item.id, patch)
      } else {
        await api.createEmbedding({
          name: form.name,
          protocol: form.protocol,
          baseUrl: form.baseUrl,
          modelName: form.modelName,
          apiKey: form.apiKey || null,
          enabled: form.enabled,
        })
      }
    },
    onSuccess: onSaved,
    onError: (e) => {
      const mapped = fieldErrorsFromApi(
        e instanceof ApiError ? e.detail : undefined,
        EMBEDDING_SERVER_FIELDS,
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
        <Field label={t('models.name')} required htmlFor="e-name" error={fieldErrors.name}>
          <Input
            id="e-name"
            value={form.name}
            maxLength={40}
            invalid={Boolean(fieldErrors.name)}
            placeholder={t('embedding.namePlaceholder')}
            onChange={(e) => set('name', e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('models.protocol')} htmlFor="e-protocol">
            <Select
              id="e-protocol"
              value={form.protocol}
              onChange={(e) => set('protocol', e.target.value as EmbeddingFormState['protocol'])}
            >
              <option value="openai_compatible">{t('models.protocolOpenai')}</option>
              <option value="ollama">{t('models.protocolOllama')}</option>
            </Select>
          </Field>
          <Field label={t('models.modelName')} required htmlFor="e-model" error={fieldErrors.modelName}>
            <Input
              id="e-model"
              value={form.modelName}
              invalid={Boolean(fieldErrors.modelName)}
              placeholder={t('embedding.modelNamePlaceholder')}
              onChange={(e) => set('modelName', e.target.value)}
            />
          </Field>
        </div>

        <Field
          label={t('models.baseUrl')}
          required
          htmlFor="e-url"
          error={fieldErrors.baseUrl}
        >
          <Input
            id="e-url"
            value={form.baseUrl}
            dir="ltr"
            invalid={Boolean(fieldErrors.baseUrl)}
            placeholder={t('models.baseUrlPlaceholder')}
            onChange={(e) => set('baseUrl', e.target.value)}
          />
        </Field>

        <Field
          label={t('models.apiKey')}
          htmlFor="e-key"
          error={fieldErrors.apiKey}
          hint={
            editing
              ? t('models.apiKeySetHint')
              : form.apiKey
                ? t('models.apiKeyNewHint')
                : t('models.apiKeyEmptyHint')
          }
        >
          <Input
            id="e-key"
            type="password"
            dir="ltr"
            value={clearKey ? '' : form.apiKey}
            disabled={clearKey}
            invalid={Boolean(fieldErrors.apiKey)}
            autoComplete="new-password"
            onChange={(e) => set('apiKey', e.target.value)}
          />
        </Field>
        {editing ? (
          <label className="flex items-center gap-2 text-[13px] text-secondary">
            <input
              type="checkbox"
              checked={clearKey}
              onChange={(e) => setClearKey(e.target.checked)}
              className="accent-[var(--color-accent)]"
            />
            <KeyRound size={13} strokeWidth={1.5} />
            {t('models.clearKey')}
          </label>
        ) : null}

        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium text-secondary">
            {t('embedding.enabled')}
          </span>
          <Toggle
            checked={form.enabled}
            onChange={(v) => set('enabled', v)}
            label={t('embedding.enabled')}
          />
        </div>

        {errorKey ? <span className="text-[13px] text-danger">{tt(errorKey)}</span> : null}
      </div>
    </Modal>
  )
}
