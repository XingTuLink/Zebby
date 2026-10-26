import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SystemSettingsPatchRequest, SystemSettingsSnapshot } from '@zebby/shared'
import { api } from '../../lib/api.js'
import { Button, Card, Field, Input, Spinner, Toggle } from '../../components/ui.js'
import { errKey } from './common.js'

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

  useEffect(() => {
    if (settingsQuery.data) setState(formFromSnapshot(settingsQuery.data))
  }, [settingsQuery.data])

  const saveMutation = useMutation({ mutationFn: api.putAdminSettings })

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
    </div>
  )
}
