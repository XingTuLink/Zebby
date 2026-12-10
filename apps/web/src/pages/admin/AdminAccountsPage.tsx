import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Pencil, Plus, Power } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AdminAccount, Role } from '@zebby/shared'
import { api } from '../../lib/api.js'
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
} from '../../components/ui.js'
import {
  errKey,
  fmtDay,
  roleLabel,
  tableCls,
  tableWrapCls,
  tdCls,
  thCls,
  useDepartments,
} from './common.js'

interface AccountFormState {
  username: string
  password: string
  displayName: string
  orgRole: 'admin' | 'member'
  status: 'active' | 'disabled'
  departmentId: string
  roleIds: string[]
}

function formFromAccount(a: AdminAccount): AccountFormState {
  return {
    username: a.username,
    password: '',
    displayName: a.displayName,
    orgRole: a.orgRole,
    status: a.status,
    departmentId: a.departmentId ?? '',
    roleIds: [...a.roleIds],
  }
}

const EMPTY_FORM: AccountFormState = {
  username: '',
  password: '',
  displayName: '',
  orgRole: 'member',
  status: 'active',
  departmentId: '',
  roleIds: [],
}

export function AdminAccountsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const accountsQuery = useQuery({ queryKey: ['admin', 'accounts'], queryFn: api.listAdminAccounts })
  const rolesQuery = useQuery({
    queryKey: ['admin', 'roles'],
    queryFn: async () => (await api.listRoles()).roles,
  })
  const departmentsQuery = useDepartments()

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<AdminAccount | null>(null)
  const [resetting, setResetting] = useState<AdminAccount | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)

  const accounts = accountsQuery.data?.accounts ?? []
  const roles = rolesQuery.data ?? []
  const departmentName = (id: string | null) =>
    id ? (departmentsQuery.data?.find((d) => d.id === id)?.name ?? id) : null
  const roleName = (id: string) => roles.find((r) => r.id === id)?.name ?? shortRoleFallback(id)
  /** 组织角色不再单独选择：勾选内置「管理员」角色即视为组织管理员 */
  const adminRoleId = roles.find((r) => r.isBuiltin && r.name === 'admin')?.id
  const withOrgRole = (state: AccountFormState): AccountFormState => {
    if (!adminRoleId) return state
    return { ...state, orgRole: state.roleIds.includes(adminRoleId) ? 'admin' : 'member' }
  }
  /** 编辑历史管理员账号时补上管理员角色，避免保存后失去管理员身份 */
  const initialFor = (account: AdminAccount): AccountFormState => {
    const state = formFromAccount(account)
    if (adminRoleId && state.orgRole === 'admin' && !state.roleIds.includes(adminRoleId)) {
      return { ...state, roleIds: [...state.roleIds, adminRoleId] }
    }
    return state
  }

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin', 'accounts'] }),
      queryClient.invalidateQueries({ queryKey: ['departments'] }),
    ])

  const createMutation = useMutation({
    mutationFn: (state: AccountFormState) =>
      api.createAdminAccount({
        username: state.username.trim(),
        password: state.password,
        ...(state.displayName.trim() ? { displayName: state.displayName.trim() } : {}),
        orgRole: state.orgRole,
        departmentId: state.departmentId || null,
        roleIds: state.roleIds,
      }),
  })
  const patchMutation = useMutation({
    mutationFn: ({ id, state }: { id: string; state: AccountFormState }) =>
      api.patchAdminAccount(id, {
        username: state.username.trim(),
        ...(state.displayName.trim() ? { displayName: state.displayName.trim() } : {}),
        orgRole: state.orgRole,
        status: state.status,
        departmentId: state.departmentId || null,
        roleIds: state.roleIds,
      }),
  })
  const passwordMutation = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      api.resetAdminPassword(id, { password }),
  })
  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'disabled' }) =>
      api.patchAdminAccount(id, { status }),
  })

  async function submitForm(state: AccountFormState) {
    setFormError(null)
    const next = withOrgRole(state)
    try {
      if (editing) await patchMutation.mutateAsync({ id: editing.id, state: next })
      else await createMutation.mutateAsync(next)
      setCreating(false)
      setEditing(null)
      await invalidate()
    } catch (e) {
      setFormError(tt(errKey(e)))
    }
  }

  async function toggleStatus(a: AdminAccount) {
    setStatusError(null)
    try {
      await statusMutation.mutateAsync({
        id: a.id,
        status: a.status === 'active' ? 'disabled' : 'active',
      })
      await invalidate()
    } catch (e) {
      setStatusError(tt(errKey(e)))
    }
  }

  const busy = createMutation.isPending || patchMutation.isPending || passwordMutation.isPending
  const modalOpen = creating || editing !== null

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button onClick={() => { setFormError(null); setCreating(true) }}>
          <Plus size={15} strokeWidth={1.5} />
          {t('admin.accountsAdd')}
        </Button>
      </div>

      {statusError ? (
        <div className="rounded-card border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {statusError}
        </div>
      ) : null}

      {accountsQuery.isLoading ? (
        <div className="flex justify-center py-24 text-secondary"><Spinner /></div>
      ) : accounts.length === 0 ? (
        <EmptyState icon={<KeyRound size={22} strokeWidth={1.5} />} text={t('admin.accountsEmpty')} />
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <thead>
              <tr className="border-b border-line">
                <th className={thCls}>{t('admin.accountName')}</th>
                <th className={thCls}>{t('admin.accountOrgRole')}</th>
                <th className={thCls}>{t('admin.accountStatus')}</th>
                <th className={thCls}>{t('admin.accountDepartment')}</th>
                <th className={thCls}>{t('admin.accountRoles')}</th>
                <th className={thCls}>{t('admin.accountCreatedAt')}</th>
                <th className={thCls}>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id} className="border-b border-line last:border-0">
                  <td className={tdCls}>
                    <div className="font-medium">{a.displayName || a.username}</div>
                    <div className="text-xs text-tertiary">{a.username}</div>
                  </td>
                  <td className={tdCls}>
                    <Badge tone={a.orgRole === 'admin' ? 'accent' : 'muted'}>
                      {a.orgRole === 'admin' ? t('admin.orgRoleAdmin') : t('admin.orgRoleMember')}
                    </Badge>
                  </td>
                  <td className={tdCls}>
                    <Badge tone={a.status === 'active' ? 'success' : 'danger'}>
                      {a.status === 'active' ? t('admin.statusActive') : t('admin.statusDisabled')}
                    </Badge>
                  </td>
                  <td className={tdCls}>
                    <span className="text-secondary">{departmentName(a.departmentId) ?? '—'}</span>
                  </td>
                  <td className={tdCls}>
                    <div className="flex flex-wrap gap-1">
                      {a.roleIds.length === 0 ? (
                        <span className="text-xs text-tertiary">—</span>
                      ) : (
                        a.roleIds.map((id) => (
                          <Badge key={id} tone="muted">{roleName(id)}</Badge>
                        ))
                      )}
                    </div>
                  </td>
                  <td className={tdCls}>
                    <span className="text-secondary">{fmtDay(a.createdAt)}</span>
                  </td>
                  <td className={tdCls}>
                    <div className="flex gap-1">
                      <Button variant="ghost" className="px-2 py-1"
                        title={t('common.edit')}
                        onClick={() => { setFormError(null); setEditing(a) }}>
                        <Pencil size={14} strokeWidth={1.5} />
                      </Button>
                      <Button variant="ghost" className="px-2 py-1"
                        title={t('admin.accountsResetPassword')}
                        onClick={() => { setFormError(null); setResetting(a) }}>
                        <KeyRound size={14} strokeWidth={1.5} />
                      </Button>
                      <Button variant="ghost" className="px-2 py-1"
                        title={a.status === 'active' ? t('admin.accountsDisable') : t('admin.accountsEnable')}
                        onClick={() => void toggleStatus(a)}>
                        <Power size={14} strokeWidth={1.5} />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modalOpen ? (
        <AccountFormModal
          title={editing ? t('admin.accountsEditTitle') : t('admin.accountsCreateTitle')}
          initial={editing ? initialFor(editing) : EMPTY_FORM}
          roles={roles}
          departments={departmentsQuery.data ?? []}
          isEdit={editing !== null}
          busy={busy}
          error={formError}
          onClose={() => { setCreating(false); setEditing(null) }}
          onSubmit={submitForm}
        />
      ) : null}

      {resetting ? (
        <ResetPasswordModal
          account={resetting}
          busy={passwordMutation.isPending}
          error={formError}
          onClose={() => setResetting(null)}
          onSubmit={async (password) => {
            setFormError(null)
            try {
              await passwordMutation.mutateAsync({ id: resetting.id, password })
              setResetting(null)
            } catch (e) {
              setFormError(tt(errKey(e)))
            }
          }}
        />
      ) : null}
    </div>
  )
}

function shortRoleFallback(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8)
}

function AccountFormModal({
  title,
  initial,
  roles,
  departments,
  isEdit,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  title: string
  initial: AccountFormState
  roles: Role[]
  departments: { id: string; name: string }[]
  isEdit: boolean
  busy: boolean
  error: string | null
  onClose: () => void
  onSubmit: (state: AccountFormState) => void
}) {
  const { t } = useTranslation()
  const [state, setState] = useState<AccountFormState>(initial)

  const toggleRole = (id: string) => {
    setState((s) => ({
      ...s,
      roleIds: s.roleIds.includes(id) ? s.roleIds.filter((r) => r !== id) : [...s.roleIds, id],
    }))
  }

  const valid =
    state.username.trim().length > 0 && (isEdit || state.password.length >= 8)

  return (
    <Modal
      open
      wide
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={!valid || busy} onClick={() => onSubmit(state)}>
            {busy ? t('common.saving') : t('common.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Field label={t('admin.accountUsername')} required>
          <Input
            value={state.username}
            onChange={(e) => setState((s) => ({ ...s, username: e.target.value }))}
            autoComplete="off"
          />
        </Field>
        <Field label={t('admin.accountDisplayName')}>
          <Input
            value={state.displayName}
            onChange={(e) => setState((s) => ({ ...s, displayName: e.target.value }))}
          />
        </Field>
        {!isEdit ? (
          <Field label={t('admin.accountPassword')} required hint={t('admin.accountsPasswordHint')}>
            <Input
              type="password"
              value={state.password}
              minLength={8}
              autoComplete="new-password"
              onChange={(e) => setState((s) => ({ ...s, password: e.target.value }))}
            />
          </Field>
        ) : null}
        {isEdit ? (
          <Field label={t('admin.accountStatus')}>
            <Select
              value={state.status}
              onChange={(e) =>
                setState((s) => ({ ...s, status: e.target.value as 'active' | 'disabled' }))
              }
            >
              <option value="active">{t('admin.statusActive')}</option>
              <option value="disabled">{t('admin.statusDisabled')}</option>
            </Select>
          </Field>
        ) : null}
        <Field label={t('admin.accountDepartment')}>
          <Select
            value={state.departmentId}
            onChange={(e) => setState((s) => ({ ...s, departmentId: e.target.value }))}
          >
            <option value="">{t('admin.departmentNone')}</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
        </Field>
        <Field label={t('admin.accountRoles')} hint={t('admin.accountsRolesHint')}>
          <div className="flex flex-col gap-1.5">
            {roles.length === 0 ? (
              <span className="text-xs text-tertiary">{t('admin.rolesEmpty')}</span>
            ) : (
              roles.map((r) => (
                <label key={r.id} className="flex items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={state.roleIds.includes(r.id)}
                    onChange={() => toggleRole(r.id)}
                  />
                  <span>{roleLabel(r.name, r.isBuiltin, t)}</span>
                  {r.isBuiltin ? <Badge tone="muted">{t('admin.roleBuiltin')}</Badge> : null}
                </label>
              ))
            )}
          </div>
        </Field>
      </div>
    </Modal>
  )
}

function ResetPasswordModal({
  account,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  account: AdminAccount
  busy: boolean
  error: string | null
  onClose: () => void
  onSubmit: (password: string) => void
}) {
  const { t } = useTranslation()
  const [password, setPassword] = useState('')
  return (
    <Modal
      open
      title={t('admin.accountsResetPasswordTitle', { name: account.displayName || account.username })}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={password.length < 8 || busy} onClick={() => onSubmit(password)}>
            {busy ? t('common.saving') : t('common.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Field label={t('admin.accountPassword')} required hint={t('admin.accountsPasswordHint')}>
          <Input
            type="password"
            value={password}
            minLength={8}
            autoComplete="new-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
      </div>
    </Modal>
  )
}
