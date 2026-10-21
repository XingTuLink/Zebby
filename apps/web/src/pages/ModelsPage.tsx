import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  Pencil,
  Plus,
  ShieldCheck,
  Star,
  Trash2,
  XCircle,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ModelConfig, ModelProbeResult } from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
  Toggle,
} from '../components/ui.js'
import { PageHeader } from '../App.js'

interface FormState {
  name: string
  protocol: ModelConfig['protocol']
  baseUrl: string
  modelName: string
  apiKey: string
  priceInput: string
  priceOutput: string
  numCtx: string
  contextBudget: string
  enabled: boolean
}

const EMPTY_FORM: FormState = {
  name: '',
  protocol: 'openai_compatible',
  baseUrl: '',
  modelName: '',
  apiKey: '',
  priceInput: '0',
  priceOutput: '0',
  numCtx: '',
  contextBudget: '',
  enabled: true,
}

function errKeyOf(e: unknown): string {
  return e instanceof ApiError ? e.messageKey : 'error.generic'
}

export function ModelsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: api.listModels })

  const [editing, setEditing] = useState<ModelConfig | null>(null)
  const [creating, setCreating] = useState(false)
  const [probe, setProbe] = useState<Record<string, ModelProbeResult>>({})
  const [testingId, setTestingId] = useState<string | null>(null)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['models'] })
  const remove = useMutation({
    mutationFn: api.deleteModel,
    onSuccess: invalidate,
  })
  const setDefault = useMutation({
    mutationFn: (id: string) => api.patchModel(id, { isDefault: true }),
    onSuccess: invalidate,
  })

  async function handleDelete(m: ModelConfig) {
    if (!window.confirm(tt('models.deleteConfirm', { name: m.name }))) return
    try {
      await remove.mutateAsync(m.id)
    } catch (e) {
      window.alert(tt(errKeyOf(e)))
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
          <Button onClick={() => setCreating(true)}>
            <Plus size={15} strokeWidth={1.5} />
            {t('models.add')}
          </Button>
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
            return (
              <Card key={m.id} className="p-4">
                <div className="flex items-center gap-4">
                  <div className="flex h-10 w-10 items-center justify-center rounded-card bg-accent-soft text-accent">
                    <Cpu size={18} strokeWidth={1.5} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{m.name}</span>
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
                        {m.protocol === 'ollama'
                          ? t('models.protocolOllama')
                          : t('models.protocolOpenai')}
                      </Badge>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-tertiary">
                      {m.baseUrl} · {m.modelName} · ¥{m.priceInputPerMtok}/
                      {m.priceOutputPerMtok}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!m.isDefault ? (
                      <Button
                        variant="secondary"
                        onClick={() => setDefault.mutate(m.id)}
                        disabled={setDefault.isPending}
                        title={t('models.setDefaultHint')}
                      >
                        <Star size={14} strokeWidth={1.5} />
                        {t('models.setDefault')}
                      </Button>
                    ) : null}
                    <Button
                      variant="secondary"
                      onClick={() => void handleTest(m)}
                    >
                      {testing ? <Spinner /> : null}
                      {t('models.test')}
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-2"
                      onClick={() => setEditing(m)}
                      aria-label={t('common.edit')}
                    >
                      <Pencil size={15} strokeWidth={1.5} />
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-2 text-danger hover:text-danger"
                      onClick={() => void handleDelete(m)}
                      aria-label={t('common.delete')}
                    >
                      <Trash2 size={15} strokeWidth={1.5} />
                    </Button>
                  </div>
                </div>
                {result ? <ProbeResult result={result} pending={testing} /> : null}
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

      <p className="mt-5 flex items-center gap-1.5 text-xs text-tertiary">
        <ShieldCheck size={13} strokeWidth={1.5} />
        {t('models.localKeyNote')}
      </p>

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
          protocol: model.protocol,
          baseUrl: model.baseUrl,
          modelName: model.modelName,
          apiKey: '',
          priceInput: String(model.priceInputPerMtok),
          priceOutput: String(model.priceOutputPerMtok),
          numCtx: model.numCtx == null ? '' : String(model.numCtx),
          contextBudget: model.contextBudget == null ? '' : String(model.contextBudget),
          enabled: model.enabled,
        }
      : EMPTY_FORM,
  )
  const [clearKey, setClearKey] = useState(false)
  const [errorKey, setErrorKey] = useState<string | null>(null)

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }))

  const save = useMutation({
    mutationFn: async () => {
      const priceInput = Number(form.priceInput) || 0
      const priceOutput = Number(form.priceOutput) || 0
      // 上下文窗口仅对 Ollama 有意义；留空/切走协议即置空，沿用 Ollama 默认
      const numCtx = form.protocol === 'ollama' && form.numCtx ? Number(form.numCtx) : null
      // 工作区注入预算：留空跟随全局默认
      const contextBudget = form.contextBudget ? Number(form.contextBudget) : null
      if (editing && model) {
        await api.patchModel(model.id, {
          name: form.name,
          protocol: form.protocol,
          baseUrl: form.baseUrl,
          modelName: form.modelName,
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
          protocol: form.protocol,
          baseUrl: form.baseUrl,
          modelName: form.modelName,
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
    onError: (e) => setErrorKey(errKeyOf(e)),
  })

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? <Spinner /> : null}
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t('models.name')} required htmlFor="m-name">
          <Input
            id="m-name"
            value={form.name}
            maxLength={40}
            placeholder={t('models.namePlaceholder')}
            onChange={(e) => set('name', e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('models.protocol')} htmlFor="m-protocol">
            <Select
              id="m-protocol"
              value={form.protocol}
              onChange={(e) =>
                set('protocol', e.target.value as FormState['protocol'])
              }
            >
              <option value="openai_compatible">
                {t('models.protocolOpenai')}
              </option>
              <option value="ollama">{t('models.protocolOllama')}</option>
            </Select>
          </Field>
          <Field label={t('models.modelName')} required htmlFor="m-model">
            <Input
              id="m-model"
              value={form.modelName}
              placeholder={t('models.modelNamePlaceholder')}
              onChange={(e) => set('modelName', e.target.value)}
            />
          </Field>
        </div>

        <Field label={t('models.baseUrl')} required htmlFor="m-url">
          <Input
            id="m-url"
            value={form.baseUrl}
            dir="ltr"
            placeholder={t('models.baseUrlPlaceholder')}
            onChange={(e) => set('baseUrl', e.target.value)}
          />
        </Field>

        <Field
          label={t('models.apiKey')}
          htmlFor="m-key"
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

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('models.priceInput')} htmlFor="m-pi">
            <Input
              id="m-pi"
              type="number"
              min="0"
              step="0.01"
              dir="ltr"
              value={form.priceInput}
              onChange={(e) => set('priceInput', e.target.value)}
            />
          </Field>
          <Field label={t('models.priceOutput')} htmlFor="m-po">
            <Input
              id="m-po"
              type="number"
              min="0"
              step="0.01"
              dir="ltr"
              value={form.priceOutput}
              onChange={(e) => set('priceOutput', e.target.value)}
            />
          </Field>
        </div>

        {form.protocol === 'ollama' ? (
          <Field
            label={t('models.numCtx')}
            htmlFor="m-numctx"
            hint={t('models.numCtxHint')}
          >
            <Input
              id="m-numctx"
              type="number"
              min="1"
              step="1"
              dir="ltr"
              value={form.numCtx}
              onChange={(e) => set('numCtx', e.target.value)}
            />
          </Field>
        ) : null}

        <Field
          label={t('models.contextBudget')}
          htmlFor="m-budget"
          hint={t('models.contextBudgetHint')}
        >
          <Input
            id="m-budget"
            type="number"
            min="1"
            step="1000"
            dir="ltr"
            value={form.contextBudget}
            placeholder="16000"
            onChange={(e) => set('contextBudget', e.target.value)}
          />
        </Field>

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
