import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Building2, Pencil, Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Department } from '@zebby/shared'
import { api } from '../../lib/api.js'
import {
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
} from '../../components/ui.js'
import { errKey, tableCls, tableWrapCls, tdCls, thCls, useDepartments } from './common.js'

interface DepartmentFormState {
  name: string
  parentId: string
  sortOrder: string
}

const EMPTY_FORM: DepartmentFormState = { name: '', parentId: '', sortOrder: '0' }

function formFromDepartment(d: Department): DepartmentFormState {
  return { name: d.name, parentId: d.parentId ?? '', sortOrder: String(d.sortOrder) }
}

export function AdminDepartmentsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const departmentsQuery = useDepartments()

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Department | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const departments = departmentsQuery.data ?? []
  const parentName = (id: string | null) =>
    id ? (departments.find((d) => d.id === id)?.name ?? '—') : null

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['departments'] })

  const createMutation = useMutation({
    mutationFn: (state: DepartmentFormState) =>
      api.createDepartment({
        name: state.name.trim(),
        parentId: state.parentId || null,
        sortOrder: Number.parseInt(state.sortOrder, 10) || 0,
      }),
  })
  const patchMutation = useMutation({
    mutationFn: ({ id, state }: { id: string; state: DepartmentFormState }) =>
      api.patchDepartment(id, {
        name: state.name.trim(),
        parentId: state.parentId || null,
        sortOrder: Number.parseInt(state.sortOrder, 10) || 0,
      }),
  })
  const deleteMutation = useMutation({ mutationFn: api.deleteDepartment })

  async function submitForm(state: DepartmentFormState) {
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

  async function remove(d: Department) {
    if (!window.confirm(tt('admin.departmentsDeleteConfirm', { name: d.name }))) return
    try {
      await deleteMutation.mutateAsync(d.id)
      await invalidate()
    } catch (e) {
      window.alert(tt(errKey(e)))
    }
  }

  const busy = createMutation.isPending || patchMutation.isPending
  const modalOpen = creating || editing !== null

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button onClick={() => { setFormError(null); setCreating(true) }}>
          <Plus size={15} strokeWidth={1.5} />
          {t('admin.departmentsAdd')}
        </Button>
      </div>

      {departmentsQuery.isLoading ? (
        <div className="flex justify-center py-24 text-secondary"><Spinner /></div>
      ) : departments.length === 0 ? (
        <EmptyState
          icon={<Building2 size={22} strokeWidth={1.5} />}
          text={t('admin.departmentsEmpty')}
        />
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <thead>
              <tr className="border-b border-line">
                <th className={thCls}>{t('admin.departmentName')}</th>
                <th className={thCls}>{t('admin.departmentParent')}</th>
                <th className={thCls}>{t('admin.departmentSortOrder')}</th>
                <th className={thCls}>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {departments.map((d) => (
                <tr key={d.id} className="border-b border-line last:border-0">
                  <td className={tdCls}>
                    <span className="font-medium">{d.name}</span>
                  </td>
                  <td className={tdCls}>
                    <span className="text-secondary">{parentName(d.parentId) ?? '—'}</span>
                  </td>
                  <td className={tdCls}>
                    <span className="text-secondary">{d.sortOrder}</span>
                  </td>
                  <td className={tdCls}>
                    <div className="flex gap-1">
                      <Button variant="ghost" className="px-2 py-1"
                        title={t('common.edit')}
                        onClick={() => { setFormError(null); setEditing(d) }}>
                        <Pencil size={14} strokeWidth={1.5} />
                      </Button>
                      <Button variant="ghost" className="px-2 py-1"
                        title={t('common.delete')}
                        onClick={() => void remove(d)}>
                        <Trash2 size={14} strokeWidth={1.5} />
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
        <DepartmentFormModal
          title={editing ? t('admin.departmentsEditTitle') : t('admin.departmentsCreateTitle')}
          initial={editing ? formFromDepartment(editing) : EMPTY_FORM}
          departments={departments}
          editingId={editing?.id ?? null}
          busy={busy}
          error={formError}
          onClose={() => { setCreating(false); setEditing(null) }}
          onSubmit={submitForm}
        />
      ) : null}
    </div>
  )
}

function DepartmentFormModal({
  title,
  initial,
  departments,
  editingId,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  title: string
  initial: DepartmentFormState
  departments: Department[]
  editingId: string | null
  busy: boolean
  error: string | null
  onClose: () => void
  onSubmit: (state: DepartmentFormState) => void
}) {
  const { t } = useTranslation()
  const [state, setState] = useState<DepartmentFormState>(initial)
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
        <Field label={t('admin.departmentName')} required>
          <Input
            value={state.name}
            onChange={(e) => setState((s) => ({ ...s, name: e.target.value }))}
          />
        </Field>
        <Field label={t('admin.departmentParent')} hint={t('admin.departmentParentHint')}>
          <Select
            value={state.parentId}
            onChange={(e) => setState((s) => ({ ...s, parentId: e.target.value }))}
          >
            <option value="">{t('admin.departmentNone')}</option>
            {departments
              .filter((d) => d.id !== editingId)
              .map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
          </Select>
        </Field>
        <Field label={t('admin.departmentSortOrder')} hint={t('admin.departmentSortOrderHint')}>
          <Input
            type="number"
            value={state.sortOrder}
            onChange={(e) => setState((s) => ({ ...s, sortOrder: e.target.value }))}
          />
        </Field>
      </div>
    </Modal>
  )
}
