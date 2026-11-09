import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { McpProbeResult, McpServerCreate, McpServerDto, McpServerPatchInput } from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
  TextArea,
  Toggle,
} from '../components/ui.js'
import { PageHeader } from '../App.js'

function errKeyOf(e: unknown): string {
  return e instanceof ApiError ? e.messageKey : 'error.generic'
}

/** 每行一个 "KEY=VALUE"；格式非法返回 null */
function parsePairs(text: string): Record<string, string> | null {
  const result: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const at = line.indexOf('=')
    if (at <= 0) return null
    result[line.slice(0, at).trim()] = line.slice(at + 1)
  }
  return result
}

function pairsToText(values: string[]): string {
  return values.join('\n')
}

interface FormState {
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command: string
  argsText: string
  cwd: string
  url: string
  envText: string
  headersText: string
  connectTimeoutMs: string
  callTimeoutMs: string
  enabled: boolean
}

function emptyForm(): FormState {
  return {
    name: '',
    transport: 'stdio',
    command: '',
    argsText: '',
    cwd: '',
    url: '',
    envText: '',
    headersText: '',
    connectTimeoutMs: '30000',
    callTimeoutMs: '30000',
    enabled: true,
  }
}

function formOf(server: McpServerDto): FormState {
  return {
    name: server.name,
    transport: server.transport,
    command: server.command ?? '',
    argsText: server.args.join('\n'),
    cwd: server.cwd ?? '',
    url: server.url ?? '',
    envText: '',
    headersText: '',
    connectTimeoutMs: String(server.connectTimeoutMs),
    callTimeoutMs: String(server.callTimeoutMs),
    enabled: server.enabled,
  }
}

export function McpServersPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const serversQuery = useQuery({ queryKey: ['mcp-servers'], queryFn: api.listMcpServers })

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<McpServerDto | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [clearEnv, setClearEnv] = useState(false)
  const [clearHeaders, setClearHeaders] = useState(false)
  const [probes, setProbes] = useState<Record<string, McpProbeResult>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [pending, setPending] = useState<McpServerDto | null>(null)
  const [pendingError, setPendingError] = useState<string | null>(null)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['mcp-servers'] })
  const mutationOptions = {
    onSuccess: invalidate,
  }
  const createServer = useMutation({ mutationFn: api.createMcpServer, ...mutationOptions })
  const patchServer = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: McpServerPatchInput }) =>
      api.patchMcpServer(id, patch),
    ...mutationOptions,
  })
  const archiveServer = useMutation({ mutationFn: api.archiveMcpServer, ...mutationOptions })

  const servers = serversQuery.data?.servers ?? []

  function openCreate() {
    setForm(emptyForm())
    setFormError(null)
    setClearEnv(false)
    setClearHeaders(false)
    setCreating(true)
  }

  function openEdit(server: McpServerDto) {
    setForm(formOf(server))
    setFormError(null)
    setClearEnv(false)
    setClearHeaders(false)
    setEditing(server)
  }

  function buildPayload(): McpServerCreate | McpServerPatchInput | null {
    if (!form.name.trim()) {
      setFormError(tt('mcp.form.nameRequired'))
      return null
    }
    if (form.transport === 'stdio' && !form.command.trim()) {
      setFormError(tt('mcp.form.commandRequired'))
      return null
    }
    if (form.transport !== 'stdio' && !form.url.trim()) {
      setFormError(tt('mcp.form.urlRequired'))
      return null
    }
    const env = parsePairs(form.envText)
    if (env === null) {
      setFormError(tt('mcp.form.pairsInvalid'))
      return null
    }
    const headers = parsePairs(form.headersText)
    if (headers === null) {
      setFormError(tt('mcp.form.pairsInvalid'))
      return null
    }
    const payload: McpServerPatchInput = {
      name: form.name.trim(),
      transport: form.transport,
      enabled: form.enabled,
      connectTimeoutMs: Number(form.connectTimeoutMs) || 30000,
      callTimeoutMs: Number(form.callTimeoutMs) || 30000,
    }
    if (form.transport === 'stdio') {
      payload.command = form.command.trim()
      payload.args = form.argsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      payload.cwd = form.cwd.trim() || null
      payload.url = null
    } else {
      payload.command = null
      payload.args = []
      payload.cwd = null
      payload.url = form.url.trim()
    }
    // 凭据三态：清空 / 整体替换 / 缺省保持
    if (clearEnv) payload.env = null
    else if (Object.keys(env).length > 0) payload.env = env
    if (clearHeaders) payload.headers = null
    else if (Object.keys(headers).length > 0) payload.headers = headers
    return payload
  }

  async function submit() {
    const payload = buildPayload()
    if (!payload) return
    setFormError(null)
    try {
      if (editing) await patchServer.mutateAsync({ id: editing.id, patch: payload })
      else await createServer.mutateAsync(payload as McpServerCreate)
      setCreating(false)
      setEditing(null)
    } catch (e) {
      setFormError(tt(errKeyOf(e)))
    }
  }

  async function handleTest(server: McpServerDto) {
    setBusyId(server.id)
    setPageError(null)
    try {
      const result = await api.testMcpServer(server.id)
      setProbes((prev) => ({ ...prev, [server.id]: result }))
      await invalidate()
    } catch (e) {
      setPageError(tt(errKeyOf(e)))
    } finally {
      setBusyId(null)
    }
  }

  async function handleRefresh(server: McpServerDto) {
    setBusyId(server.id)
    setPageError(null)
    try {
      await api.refreshMcpTools(server.id)
      await invalidate()
    } catch (e) {
      setPageError(tt(errKeyOf(e)))
    } finally {
      setBusyId(null)
    }
  }

  async function handleArchive(server: McpServerDto) {
    setPendingError(null)
    setPending(server)
  }

  async function confirmArchive() {
    if (!pending) return
    setPendingError(null)
    try {
      await archiveServer.mutateAsync(pending.id)
      await invalidate()
      setPending(null)
    } catch (e) {
      setPendingError(tt(errKeyOf(e)))
    }
  }

  const modalOpen = creating || editing !== null

  return (
    <>
      <PageHeader
        title={t('mcp.title')}
        subtitle={t('mcp.subtitle')}
        action={
          <Button onClick={openCreate}>
            <Plus size={15} strokeWidth={1.5} />
            {t('mcp.add')}
          </Button>
        }
      />

      {pageError ? (
        <div className="mb-3 rounded-card border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {pageError}
        </div>
      ) : null}

      {serversQuery.isLoading ? (
        <div className="flex justify-center py-24 text-secondary">
          <Spinner />
        </div>
      ) : servers.length > 0 ? (
        <div className="flex flex-col gap-3">
          {servers.map((server) => {
            const probe = probes[server.id]
            const busy = busyId === server.id
            return (
              <Card key={server.id} className="p-4">
                <div className="flex flex-wrap items-start gap-3 sm:flex-nowrap sm:gap-4">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-card bg-accent-soft text-accent">
                    {server.transport === 'stdio' ? (
                      <Terminal size={18} strokeWidth={1.5} />
                    ) : (
                      <Globe size={18} strokeWidth={1.5} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 break-words font-medium">{server.name}</span>
                      <Badge tone="muted">
                        {server.transport === 'stdio'
                          ? t('mcp.transport.stdio')
                          : server.transport === 'sse'
                            ? t('mcp.transport.sse')
                            : t('mcp.transport.http')}
                      </Badge>
                      {!server.enabled ? <Badge tone="muted">{t('common.disabled')}</Badge> : null}
                      {server.envKeys.length > 0 || server.headerNames.length > 0 ? (
                        <Badge tone="accent">{t('mcp.secretsSaved')}</Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 break-all text-xs text-tertiary">
                      {server.transport === 'stdio'
                        ? [server.command, ...server.args].filter(Boolean).join(' ')
                        : server.url}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-secondary">
                        {tt('mcp.toolCount', { count: server.tools.length })}
                      </span>
                      {server.tools.map((tool) => (
                        <Badge key={tool.name} tone="muted">
                          {tool.name}
                        </Badge>
                      ))}
                    </div>
                    {probe ? (
                      <div className="mt-2 flex items-start gap-1.5 text-xs">
                        {probe.ok ? (
                          <CheckCircle2 size={14} className="mt-px shrink-0 text-success" />
                        ) : (
                          <XCircle size={14} className="mt-px shrink-0 text-danger" />
                        )}
                        <span className={probe.ok ? 'text-secondary' : 'text-danger'}>
                          {probe.ok
                            ? tt('mcp.probeOk', { count: probe.toolCount, ms: probe.latencyMs })
                            : tt(probe.errorKey ?? 'mcp.probeFailed')}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex w-full items-center gap-1 sm:w-auto sm:shrink-0">
                    <Button
                      variant="ghost"
                      onClick={() => void handleTest(server)}
                      disabled={busy}
                      title={t('mcp.test')}
                    >
                      {busy ? <Spinner /> : <Zap size={15} strokeWidth={1.5} />}
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => void handleRefresh(server)}
                      disabled={busy}
                      title={t('mcp.refresh')}
                    >
                      <RefreshCw size={15} strokeWidth={1.5} />
                    </Button>
                    <Button variant="ghost" onClick={() => openEdit(server)} title={t('common.edit')}>
                      <Pencil size={15} strokeWidth={1.5} />
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => void handleArchive(server)}
                      title={t('common.delete')}
                    >
                      <Trash2 size={15} strokeWidth={1.5} />
                    </Button>
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      ) : (
        <EmptyState icon={<Wrench size={20} strokeWidth={1.5} />} text={t('mcp.emptyHint')} />
      )}

      <Modal
        open={modalOpen}
        onClose={() => {
          setCreating(false)
          setEditing(null)
        }}
        title={editing ? t('mcp.editTitle') : t('mcp.addTitle')}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setCreating(false)
                setEditing(null)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void submit()} disabled={createServer.isPending || patchServer.isPending}>
              {createServer.isPending || patchServer.isPending ? <Spinner /> : null}
              {t('common.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('mcp.form.name')} required>
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={t('mcp.form.namePlaceholder')}
            />
          </Field>

          <Field label={t('mcp.form.transport')}>
            <Select
              value={form.transport}
              onChange={(e) =>
                setForm({ ...form, transport: e.target.value as 'stdio' | 'http' | 'sse' })
              }
            >
              <option value="stdio">{t('mcp.transport.stdio')}</option>
              <option value="http">{t('mcp.transport.http')}</option>
              <option value="sse">{t('mcp.transport.sse')}</option>
            </Select>
          </Field>

          {form.transport === 'stdio' ? (
            <>
              <Field label={t('mcp.form.command')} required hint={t('mcp.form.commandHint')}>
                <Input
                  value={form.command}
                  onChange={(e) => setForm({ ...form, command: e.target.value })}
                  placeholder="npx"
                />
              </Field>
              <Field label={t('mcp.form.args')} hint={t('mcp.form.argsHint')}>
                <TextArea
                  rows={3}
                  value={form.argsText}
                  onChange={(e) => setForm({ ...form, argsText: e.target.value })}
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem'}
                />
              </Field>
              <Field label={t('mcp.form.cwd')}>
                <Input
                  value={form.cwd}
                  onChange={(e) => setForm({ ...form, cwd: e.target.value })}
                />
              </Field>
            </>
          ) : (
            <Field label={t('mcp.form.url')} required>
              <Input
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                placeholder="https://example.com/mcp"
              />
            </Field>
          )}

          <Field
            label={
              <span className="flex items-center justify-between gap-2">
                <span>
                  {form.transport === 'stdio' ? t('mcp.form.env') : t('mcp.form.headers')}
                </span>
                {editing ? (
                  <button
                    type="button"
                    className="text-xs font-normal text-tertiary hover:text-danger"
                    onClick={() =>
                      form.transport === 'stdio' ? setClearEnv(true) : setClearHeaders(true)
                    }
                  >
                    {t('mcp.form.clearSecrets')}
                  </button>
                ) : null}
              </span>
            }
            hint={
              editing
                ? clearEnv || clearHeaders
                  ? t('mcp.form.secretsWillClear')
                  : t('mcp.form.secretsKeep')
                : t('mcp.form.pairsHint')
            }
          >
            <TextArea
              rows={2}
              value={form.transport === 'stdio' ? form.envText : form.headersText}
              onChange={(e) =>
                form.transport === 'stdio'
                  ? (setClearEnv(false), setForm({ ...form, envText: e.target.value }))
                  : (setClearHeaders(false), setForm({ ...form, headersText: e.target.value }))
              }
              placeholder={'API_KEY=sk-...'}
            />
          </Field>

          <div className="flex items-center gap-4">
            <Field label={t('mcp.form.callTimeout')}>
              <Input
                type="number"
                min={1}
                max={120}
                value={Math.round(Number(form.callTimeoutMs) / 1000) || 30}
                onChange={(e) =>
                  setForm({ ...form, callTimeoutMs: String(Number(e.target.value) * 1000) })
                }
              />
            </Field>
            <Field label={t('mcp.form.connectTimeout')}>
              <Input
                type="number"
                min={1}
                max={120}
                value={Math.round(Number(form.connectTimeoutMs) / 1000) || 30}
                onChange={(e) =>
                  setForm({ ...form, connectTimeoutMs: String(Number(e.target.value) * 1000) })
                }
              />
            </Field>
          </div>

          <div className="flex items-center justify-between rounded-card border border-line px-3 py-2">
            <span className="text-[13px] text-secondary">{t('mcp.form.enabled')}</span>
            <Toggle
              checked={form.enabled}
              onChange={(enabled) => setForm({ ...form, enabled })}
            />
          </div>

          {editing ? (
            <div className="text-xs text-tertiary">
              {tt('mcp.form.savedSecrets', {
                keys:
                  pairsToText(
                    form.transport === 'stdio' ? editing.envKeys : editing.headerNames,
                  ) || t('mcp.form.none'),
              })}
            </div>
          ) : null}

          {formError ? <div className="text-xs text-danger">{formError}</div> : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={pending !== null}
        title={t('mcp.deleteTitle')}
        description={
          <>
            <span>{tt('mcp.deleteBody', { name: pending?.name ?? '' })}</span>
            <span className="text-secondary">{t('mcp.deleteImpact')}</span>
            <span className="font-medium text-danger">{t('mcp.deleteIrreversible')}</span>
          </>
        }
        confirmLabel={t('mcp.deleteSubmit')}
        busy={archiveServer.isPending}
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
