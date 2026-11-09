import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  ALL_PERMISSION_KEYS,
  PERMISSION_LABEL_KEYS,
  type PermissionKey,
  type Role,
} from '@zebby/shared'
import { api } from '../../lib/api.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  Spinner,
} from '../../components/ui.js'
import { errKey, roleLabel } from './common.js'

interface RoleFormState {
  name: string
  permissions: PermissionKey[]
}

const EMPTY_FORM: RoleFormState = { name: '', permissions: [] }

export function AdminRolesPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const rolesQuery = useQuery({
    queryKey: ['admin', 'roles'],
    queryFn: async () => (await api.listRoles()).roles,
  })

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Role | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, setPending] = useState<Role | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const roles = rolesQuery.data ?? []

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['admin', 'roles'] })

  const createMutation = useMutation({
    mutationFn: (state: RoleFormState) =>
      api.createRole({ name: state.name.trim(), permissions: state.permissions }),
  })
  const patchMutation = useMutation({
    mutationFn: ({ id, state }: { id: string; state: RoleFormState }) =>
      api.patchRole(id, {
        ...(state.name.trim() !== editing?.name && !editing?.isBuiltin
          ? { name: state.name.trim() }
          : {}),
        permissions: state.permissions,
      }),
  })
  const deleteMutation = useMutation({ mutationFn: api.deleteRole })

  async function submitForm(state: RoleFormState) {
    setFormError(null)
    try {
      if (editing) await patchMutation.mutateAsync({ id: editing.id, state })
      else await createMutation.mutateAsync(state)
      setCreating(false)
      setEditing(null)
      await invalidate()
    } catch (e) {
      setFormError(tt(errKey(e)))
    }
  }

  async function remove() {
    if (!pending) return
    setDeleteError(null)
    try {
      await deleteMutation.mutateAsync(pending.id)
      await invalidate()
      setPending(null)
    } catch (e) {
      setDeleteError(tt(errKey(e)))
    }
  }

  const busy = createMutation.isPending || patchMutation.isPending
  const modalOpen = creating || editing !== null

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button onClick={() => { setFormError(null); setCreating(true) }}>
          <Plus size={15} strokeWidth={1.5} />
          {t('admin.rolesAdd')}
        </Button>
      </div>

      {rolesQuery.isLoading ? (
        <div className="flex justify-center py-24 text-secondary"><Spinner /></div>
      ) : roles.length === 0 ? (
        <EmptyState icon={<ShieldCheck size={22} strokeWidth={1.5} />} text={t('admin.rolesEmpty')} />
      ) : (
        <div className="flex flex-col gap-3">
          {roles.map((r) => (
            <div key={r.id} className="zb-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{roleLabel(r.name, r.isBuiltin, tt)}</span>
                    {r.isBuiltin ? <Badge tone="accent">{t('admin.roleBuiltin')}</Badge> : null}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {r.permissions.length === 0 ? (
                      <span className="text-xs text-tertiary">{t('admin.roleNoPermissions')}</span>
                    ) : (
                      r.permissions.map((p) => (
                        <Badge key={p} tone="muted">{t(PERMISSION_LABEL_KEYS[p])}</Badge>
                      ))
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" className="px-2 py-1"
                    title={t('common.edit')}
                    onClick={() => { setFormError(null); setEditing(r) }}>
                    <Pencil size={14} strokeWidth={1.5} />
                  </Button>
                  {r.isBuiltin ? null : (
                    <Button variant="danger" className="px-2 py-1"
                      title={t('common.delete')}
                      onClick={() => {
                        setDeleteError(null)
                        setPending(r)
                      }}>
                      <Trash2 size={14} strokeWidth={1.5} />
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {modalOpen ? (
        <RoleFormModal
          title={editing ? t('admin.rolesEditTitle') : t('admin.rolesCreateTitle')}
          initial={
            editing
              ? {
                  name: roleLabel(editing.name, editing.isBuiltin, tt),
                  permissions: [...editing.permissions],
                }
              : EMPTY_FORM
          }
          builtin={editing?.isBuiltin ?? false}
          busy={busy}
          error={formError}
          onClose={() => { setCreating(false); setEditing(null) }}
          onSubmit={submitForm}
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        title={t('admin.deleteRoleTitle')}
        description={
          pending ? (
            <>
              <p>{t('admin.deleteRoleBody', { name: roleLabel(pending.name, pending.isBuiltin, tt) })}</p>
              <p>{t('admin.deleteRoleImpact')}</p>
              <p className="font-medium text-danger">{t('admin.deleteRoleIrreversible')}</p>
            </>
          ) : null
        }
        confirmLabel={t('admin.deleteRoleSubmit')}
        busy={deleteMutation.isPending}
        error={deleteError}
        onConfirm={() => void remove()}
        onClose={() => {
          if (deleteMutation.isPending) return
          setPending(null)
          setDeleteError(null)
        }}
      />
    </div>
  )
}

function RoleFormModal({
  title,
  initial,
  builtin,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  title: string
  initial: RoleFormState
  builtin: boolean
  busy: boolean
  error: string | null
  onClose: () => void
  onSubmit: (state: RoleFormState) => void
}) {
  const { t } = useTranslation()
  const [state, setState] = useState<RoleFormState>(initial)

  const togglePermission = (key: PermissionKey) => {
    setState((s) => ({
      ...s,
      permissions: s.permissions.includes(key)
        ? s.permissions.filter((p) => p !== key)
        : [...s.permissions, key],
    }))
  }

  const valid = state.name.trim().length > 0

  return (
    <Modal
      open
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
        <Field
          label={t('admin.roleName')}
          required
          hint={builtin ? t('admin.roleBuiltinNameHint') : undefined}
        >
          <Input
            value={state.name}
            disabled={builtin}
            onChange={(e) => setState((s) => ({ ...s, name: e.target.value }))}
          />
        </Field>
        <Field label={t('admin.rolePermissions')} hint={t('admin.rolePermissionsHint')}>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {ALL_PERMISSION_KEYS.map((key) => (
              <label key={key} className="flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={state.permissions.includes(key)}
                  onChange={() => togglePermission(key)}
                />
                <span>{t(PERMISSION_LABEL_KEYS[key])}</span>
              </label>
            ))}
          </div>
        </Field>
      </div>
    </Modal>
  )
}
