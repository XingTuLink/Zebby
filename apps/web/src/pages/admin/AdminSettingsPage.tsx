import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2, Info, RotateCcw, ShieldCheck } from 'lucide-react'

import { useTranslation } from 'react-i18next'
import type { SystemSettingsPatchRequest, SystemSettingsSnapshot } from '@zebby/shared'
import { api } from '../../lib/api.js'
import { Button, Card, Field, Input, Modal, Spinner, Toggle } from '../../components/ui.js'
import { CompanyMark } from '../../components/CompanyMark.js'
import { errKey } from './common.js'
import { isWebLogEnabled, setWebLogEnabled } from '../../lib/web-log.js'

/** 可空数值上限：空串 = null（不限） */
interface NumberField {
  budgetTokens: string
  budgetCost: string
  maxRounds: string
}

interface FormState {
  selfServeEnabled: boolean
  inviteTtl: string
  accountTtl: string
  port: string
  defaults: NumberField
}

function formFromSnapshot(s: SystemSettingsSnapshot): FormState {
  const d = s['room.defaults']
  return {
    selfServeEnabled: s['registration.selfServeEnabled'],
    inviteTtl: String(s['invite.defaultTtlMinutes']),
    accountTtl: String(s['session.accountTtlDays']),
    port: String(s['server.port']),
    defaults: {
      budgetTokens: d.budgetTokens === null ? '' : String(d.budgetTokens),
      budgetCost: d.budgetCost === null ? '' : '' + d.budgetCost,
      maxRounds: d.maxRounds === null ? '' : String(d.maxRounds),
    },
  }
}

/** 正整数；空串为 null */
function parseIntOrNull(raw: string): number | null | false {
  const v = raw.trim()
  if (v === '') return null
  if (!/^\d+$/.test(v)) return false
  const n = Number.parseInt(v, 10)
  return n > 0 ? n : false
}

/** 正数（允许小数）；空串为 null */
function parsePositiveOrNull(raw: string): number | null | false {
  const v = raw.trim()
  if (v === '') return null
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : false
}

/** 本地 HTTPS 证书：一键生成自签证书，供手机端录音使用 */
function TlsCard() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<{
    enabled: boolean
    info: { subject: string; validTo: string; san: string[] } | null
    desktop: boolean
    httpsPort: number | null
    lanIps: string[]
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [san, setSan] = useState<string[] | null>(null)

  useEffect(() => {
    let alive = true
    void api
      .getTlsStatus()
      .then((s) => {
        if (alive) setStatus(s)
      })
      .catch(() => {
        if (alive) setStatus({ enabled: false, info: null, desktop: false, httpsPort: null, lanIps: [] })
      })
    return () => {
      alive = false
    }
  }, [])

  async function generate() {
    setBusy(true)
    setFailed(false)
    try {
      const out = await api.generateTls()
      setSan(out.san)
      setStatus(await api.getTlsStatus())
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const enabled = status?.enabled ?? false

  return (
    <Card className="flex flex-col gap-3">
      <div>
        <div className="flex items-center gap-1.5">
          <span className="text-[14px] font-medium">{t('admin.tlsTitle')}</span>
          <span title={t('admin.tlsWhy')} aria-label={t('admin.tlsWhy')} className="inline-flex">
            <Info size={13} strokeWidth={1.6} className="text-tertiary" />
          </span>
        </div>
        <div className="mt-0.5 text-xs text-tertiary">{t('admin.tlsHint')}</div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className={enabled ? 'text-success' : 'text-tertiary'}>
          {enabled ? t('admin.tlsEnabled') : t('admin.tlsDisabled')}
        </span>
        {status?.info?.validTo ? (
          <span className="text-tertiary">
            {t('admin.tlsValidTo')} {status.info.validTo}
          </span>
        ) : null}
      </div>

      {status?.info?.san?.length ? (
        <div className="text-xs text-tertiary">{status.info.san.join('  ·  ')}</div>
      ) : null}

      {status?.httpsPort && status.lanIps.length > 0 ? (
        <div className="rounded-button bg-accent-soft px-3 py-2 text-xs leading-relaxed text-secondary">
          <div className="mb-1 font-medium text-content">{t('admin.tlsLanTitle')}</div>
          {status.lanIps.map((ip) => (
            <div key={ip} className="font-mono text-[11px] text-content">
              https://{ip}:{status.httpsPort}
            </div>
          ))}
          <div className="mt-1 text-tertiary">{t('admin.tlsLanHint')}</div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void generate()} disabled={busy}>
          {busy ? t('admin.tlsGenerating') : enabled ? t('admin.tlsRegenerate') : t('admin.tlsGenerate')}
        </Button>
        {failed ? <span className="text-[13px] text-danger">{t('admin.tlsFailed')}</span> : null}
        {san?.length ? (
          <span className="text-[13px] text-success">{t('admin.tlsGeneratedHint')}</span>
        ) : null}
      </div>

      <div className="rounded-button bg-muted px-3 py-2 text-xs leading-relaxed text-secondary">
        {t('admin.tlsNotes')}
      </div>
    </Card>
  )
}
/** 前端错误日志开关：纯本地偏好，只决定是否把界面故障写进本机 web.log */
function WebLogCard() {
  const { t } = useTranslation()
  const [enabled, setEnabled] = useState(isWebLogEnabled)

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-[14px] font-medium">{t('admin.webLogTitle')}</div>
          <div className="mt-0.5 text-xs text-tertiary">{t('admin.webLogHint')}</div>
        </div>
        <Toggle
          checked={enabled}
          onChange={(next) => {
            setWebLogEnabled(next)
            setEnabled(next)
          }}
          label={t('admin.webLogTitle')}
        />
      </div>
      <div className="rounded-button bg-muted px-3 py-2 text-xs leading-relaxed text-secondary">
        {t('admin.webLogNotice')}
      </div>
    </Card>
  )
}

export function AdminSettingsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const settingsQuery = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: async () => (await api.getAdminSettings()).settings,
  })

  const [state, setState] = useState<FormState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  /** 恢复出厂设置：二次确认必须手输 RESET，防止误点 */
  const [resetOpen, setResetOpen] = useState(false)
  const [resetInput, setResetInput] = useState('')
  const [resetError, setResetError] = useState<string | null>(null)

  useEffect(() => {
    if (settingsQuery.data) setState(formFromSnapshot(settingsQuery.data))
  }, [settingsQuery.data])

  const saveMutation = useMutation({ mutationFn: api.putAdminSettings })
  const resetMutation = useMutation({ mutationFn: api.factoryReset })

  async function handleFactoryReset() {
    setResetError(null)
    try {
      await resetMutation.mutateAsync()
      // 账号与会话都已被清空：刷新后由 auth 状态把界面带到首次启动向导
      window.location.reload()
    } catch (e) {
      setResetError(tt(errKey(e)))
    }
  }

  async function handleSave() {
    if (!state) return
    setFormError(null)
    setSaved(false)

    const inviteTtl = Number.parseInt(state.inviteTtl, 10)
    const accountTtl = Number.parseInt(state.accountTtl, 10)
    if (!Number.isInteger(inviteTtl) || inviteTtl < 5 || inviteTtl > 10_080) {
      setFormError(tt('admin.settingsInviteTtlInvalid'))
      return
    }
    if (!Number.isInteger(accountTtl) || accountTtl < 1 || accountTtl > 365) {
      setFormError(tt('admin.settingsSessionTtlInvalid'))
      return
    }
    const port = Number.parseInt(state.port, 10)
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      setFormError(tt('admin.settingsPortInvalid'))
      return
    }
    const budgetTokens = parseIntOrNull(state.defaults.budgetTokens)
    const budgetCost = parsePositiveOrNull(state.defaults.budgetCost)
    const maxRounds = parseIntOrNull(state.defaults.maxRounds)
    if (budgetTokens === false || maxRounds === false) {
      setFormError(tt('admin.settingsDefaultsInvalid'))
      return
    }
    if (budgetCost === false) {
      setFormError(tt('admin.settingsDefaultsInvalid'))
      return
    }

    const patch: SystemSettingsPatchRequest = {
      'registration.selfServeEnabled': state.selfServeEnabled,
      'invite.defaultTtlMinutes': inviteTtl,
      'session.accountTtlDays': accountTtl,
      'room.defaults': { budgetTokens, budgetCost, maxRounds },
      'server.port': port,
    }
    try {
      const res = await saveMutation.mutateAsync(patch)
      setState(formFromSnapshot(res.settings))
      setSaved(true)
    } catch (e) {
      setFormError(tt(errKey(e)))
    }
  }

  if (settingsQuery.isLoading || !state) {
    return <div className="flex justify-center py-24 text-secondary"><Spinner /></div>
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-[14px] font-medium">{t('admin.settingsRegistration')}</div>
            <div className="mt-0.5 text-xs text-tertiary">
              {t('admin.settingsRegistrationHint')}
            </div>
          </div>
          <Toggle
            checked={state.selfServeEnabled}
            onChange={(next) => { setSaved(false); setState((s) => s ? { ...s, selfServeEnabled: next } : s) }}
            label={t('admin.settingsRegistration')}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 border-t border-line pt-5 sm:grid-cols-3">
          <Field label={t('admin.settingsInviteTtl')} hint={t('admin.settingsInviteTtlHint')}>
            <Input
              type="number"
              min={5}
              max={10_080}
              value={state.inviteTtl}
              onChange={(e) => {
                setSaved(false)
                setState((s) => s ? { ...s, inviteTtl: e.target.value } : s)
              }}
            />
          </Field>
          <Field label={t('admin.settingsSessionTtl')} hint={t('admin.settingsSessionTtlHint')}>
            <Input
              type="number"
              min={1}
              max={365}
              value={state.accountTtl}
              onChange={(e) => {
                setSaved(false)
                setState((s) => s ? { ...s, accountTtl: e.target.value } : s)
              }}
            />
          </Field>
          <Field label={t('admin.settingsPort')} hint={t('admin.settingsPortHint')}>
            <Input
              type="number"
              min={1}
              max={65_535}
              value={state.port}
              onChange={(e) => {
                setSaved(false)
                setState((s) => s ? { ...s, port: e.target.value } : s)
              }}
            />
          </Field>
        </div>
      </Card>

      <Card className="flex flex-col gap-4">
        <div>
          <div className="text-[14px] font-medium">{t('admin.settingsRoomDefaults')}</div>
          <div className="mt-0.5 text-xs text-tertiary">{t('admin.settingsRoomDefaultsHint')}</div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label={t('admin.settingsBudgetTokens')} hint={t('admin.settingsUnlimitedHint')}>
            <Input
              type="number"
              min={1}
              value={state.defaults.budgetTokens}
              placeholder={t('admin.settingsUnlimited')}
              onChange={(e) => {
                setSaved(false)
                setState((s) =>
                  s ? { ...s, defaults: { ...s.defaults, budgetTokens: e.target.value } } : s,
                )
              }}
            />
          </Field>
          <Field label={t('admin.settingsBudgetCost')} hint={t('admin.settingsUnlimitedHint')}>
            <Input
              type="number"
              min={0}
              step="0.0001"
              value={state.defaults.budgetCost}
              placeholder={t('admin.settingsUnlimited')}
              onChange={(e) => {
                setSaved(false)
                setState((s) =>
                  s ? { ...s, defaults: { ...s.defaults, budgetCost: e.target.value } } : s,
                )
              }}
            />
          </Field>
          <Field label={t('admin.settingsMaxRounds')} hint={t('admin.settingsUnlimitedHint')}>
            <Input
              type="number"
              min={1}
              value={state.defaults.maxRounds}
              placeholder={t('admin.settingsUnlimited')}
              onChange={(e) => {
                setSaved(false)
                setState((s) =>
                  s ? { ...s, defaults: { ...s.defaults, maxRounds: e.target.value } } : s,
                )
              }}
            />
          </Field>
        </div>
      </Card>

      <TlsCard />

      <WebLogCard />

      {formError ? <p className="text-sm text-danger">{formError}</p> : null}
      <div className="flex items-center gap-3">
        <Button onClick={() => void handleSave()} disabled={saveMutation.isPending}>
          {saveMutation.isPending ? t('common.saving') : t('admin.settingsSave')}
        </Button>
        {saved ? (
          <span className="inline-flex items-center gap-1 text-[13px] text-success">
            <CheckCircle2 size={14} strokeWidth={1.5} />
            {t('admin.settingsSaved')}
          </span>
        ) : null}
      </div>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-[14px] font-medium">
          <ShieldCheck size={15} strokeWidth={1.6} className="text-accent" />
          {t('admin.privacyTitle')}
        </div>
        <p className="text-xs leading-relaxed text-secondary">{t('admin.privacyBody')}</p>
        <p className="text-xs leading-relaxed text-secondary">{t('admin.privacyNetwork')}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-tertiary">
          <span>{t('admin.privacyContact')}</span>
          <CompanyMark showUrl />
        </div>
      </Card>

      <Card className="flex flex-col gap-3">
        <div>
          <div className="text-[14px] font-medium text-danger">{t('admin.factoryResetTitle')}</div>
          <div className="mt-0.5 text-xs text-tertiary">{t('admin.factoryResetHint')}</div>
        </div>
        <div>
          <Button
            variant="danger"
            onClick={() => {
              setResetInput('')
              setResetError(null)
              setResetOpen(true)
            }}
          >
            <RotateCcw size={14} strokeWidth={1.6} />
            {t('admin.factoryResetAction')}
          </Button>
        </div>
      </Card>

      <Modal
        open={resetOpen}
        title={t('admin.factoryResetTitle')}
        onClose={() => {
          if (!resetMutation.isPending) setResetOpen(false)
        }}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setResetOpen(false)}
              disabled={resetMutation.isPending}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => void handleFactoryReset()}
              disabled={resetInput !== 'RESET' || resetMutation.isPending}
            >
              {resetMutation.isPending
                ? t('admin.factoryResetWorking')
                : t('admin.factoryResetSubmit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm leading-relaxed text-secondary">{t('admin.factoryResetHint')}</p>
          <Field
            label={t('admin.factoryResetConfirmLabel')}
            hint={t('admin.factoryResetConfirmHint')}
          >
            <Input
              value={resetInput}
              placeholder="RESET"
              autoFocus
              onChange={(e) => setResetInput(e.target.value)}
            />
          </Field>
          {resetError ? <p className="text-sm text-danger">{resetError}</p> : null}
        </div>
      </Modal>
    </div>
  )
}
