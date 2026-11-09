import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Building2,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Department } from '@zebby/shared'
import { api } from '../../lib/api.js'
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
  cn,
} from '../../components/ui.js'
import { errKey, useDepartments } from './common.js'

interface DepartmentFormState {
  name: string
  parentId: string
  sortOrder: string
}

const EMPTY_FORM: DepartmentFormState = { name: '', parentId: '', sortOrder: '0' }

function formFromDepartment(d: Department): DepartmentFormState {
  return { name: d.name, parentId: d.parentId ?? '', sortOrder: String(d.sortOrder) }
}

interface DeptNode extends Department {
  children: DeptNode[]
  depth: number
}

const bySortThenName = (a: Department, b: Department) =>
  a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)

/**
 * 平铺部门列表 → 树。parentId 指向已删除部门的悬挂节点提到根层展示；
 * depth 用随机构造时的已访问集合防环（正常数据后端已禁环）。
 */
function buildTree(departments: Department[]): DeptNode[] {
  const byParent = new Map<string | null, Department[]>()
  const ids = new Set(departments.map((d) => d.id))
  for (const d of departments) {
    const key = d.parentId && ids.has(d.parentId) ? d.parentId : null
    const list = byParent.get(key)
    if (list) list.push(d)
    else byParent.set(key, [d])
  }
  const build = (list: Department[], depth: number, trail: Set<string>): DeptNode[] =>
    [...list]
      .sort(bySortThenName)
      .filter((d) => !trail.has(d.id))
      .map((d) => {
        const nextTrail = new Set(trail)
        nextTrail.add(d.id)
        return {
          ...d,
          depth,
          children: build(byParent.get(d.id) ?? [], depth + 1, nextTrail),
        }
      })
  return build(byParent.get(null) ?? [], 0, new Set())
}

/** 树中全部含子节点的 id，用于「全部折叠」与初始展开态判断 */
function collectParentIds(nodes: DeptNode[], acc: Set<string> = new Set()): Set<string> {
  for (const n of nodes) {
    if (n.children.length > 0) {
      acc.add(n.id)
      collectParentIds(n.children, acc)
    }
  }
  return acc
}

export function AdminDepartmentsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const departmentsQuery = useDepartments()

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Department | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  /** 被收起的节点 id；默认全部展开，新部门出现时也默认可见 */
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const departments = departmentsQuery.data ?? []
  const tree = useMemo(() => buildTree(departments), [departments])
  const parentIds = useMemo(() => collectParentIds(tree), [tree])
  const allCollapsed = parentIds.size > 0 && collapsed.size >= parentIds.size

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
  const [pending, setPending] = useState<Department | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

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

  function toggle(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    setCollapsed(allCollapsed ? new Set() : new Set(parentIds))
  }

  const busy = createMutation.isPending || patchMutation.isPending
  const modalOpen = creating || editing !== null

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        {parentIds.size > 0 ? (
          <Button variant="secondary" onClick={toggleAll}>
            {allCollapsed ? (
              <ChevronsUpDown size={14} strokeWidth={1.5} />
            ) : (
              <ChevronsDownUp size={14} strokeWidth={1.5} />
            )}
            {allCollapsed ? t('admin.departmentsExpandAll') : t('admin.departmentsCollapseAll')}
          </Button>
        ) : (
          <span />
        )}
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
        <div className="zb-card overflow-hidden">
          <div
            className="hidden border-b border-line text-xs font-medium text-tertiary sm:grid"
            style={{ gridTemplateColumns: '1fr 88px 96px' }}
          >
            <span className="px-3 py-2">{t('admin.departmentName')}</span>
            <span className="px-3 py-2">{t('admin.departmentSortOrder')}</span>
            <span className="px-3 py-2">{t('common.actions')}</span>
          </div>
          <ul>
            {tree.map((node) => (
              <DepartmentTreeRow
                key={node.id}
                node={node}
                collapsed={collapsed}
                onToggle={toggle}
                onEdit={(d) => { setFormError(null); setEditing(d) }}
                onRemove={(d) => {
                  setDeleteError(null)
                  setPending(d)
                }}
              />
            ))}
          </ul>
        </div>
      )}

      {modalOpen ? (
        <DepartmentFormModal
          title={editing ? t('admin.departmentsEditTitle') : t('admin.departmentsCreateTitle')}
          initial={editing ? formFromDepartment(editing) : EMPTY_FORM}
          tree={tree}
          editingId={editing?.id ?? null}
          busy={busy}
          error={formError}
          onClose={() => { setCreating(false); setEditing(null) }}
          onSubmit={submitForm}
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        title={t('admin.deleteDepartmentTitle')}
        description={
          pending ? (
            <>
              <p>{t('admin.deleteDepartmentBody', { name: pending.name })}</p>
              <p>{t('admin.deleteDepartmentImpact')}</p>
              <p className="font-medium text-danger">{t('admin.deleteDepartmentIrreversible')}</p>
            </>
          ) : null
        }
        confirmLabel={t('admin.deleteDepartmentSubmit')}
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

function DepartmentTreeRow({
  node,
  collapsed,
  onToggle,
  onEdit,
  onRemove,
}: {
  node: DeptNode
  collapsed: Set<string>
  onToggle: (id: string) => void
  onEdit: (d: Department) => void
  onRemove: (d: Department) => void
}) {
  const { t } = useTranslation()
  const hasChildren = node.children.length > 0
  const isCollapsed = collapsed.has(node.id)

  return (
    <li>
      <div
        className="group grid items-center border-b border-line last:border-0 transition-colors hover:bg-muted/50 sm:grid-cols-[1fr_88px_96px]"
      >
        <div
          className="flex min-w-0 items-center gap-1 px-3 py-2.5"
          style={{ paddingLeft: `${12 + node.depth * 22}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => onToggle(node.id)}
              aria-expanded={!isCollapsed}
              aria-label={
                isCollapsed ? t('admin.departmentExpand') : t('admin.departmentCollapse')
              }
              title={isCollapsed ? t('admin.departmentExpand') : t('admin.departmentCollapse')}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-button text-tertiary transition-colors hover:bg-muted hover:text-content"
            >
              <ChevronRight
                size={14}
                strokeWidth={1.8}
                className={cn(
                  'transition-transform duration-[160ms]',
                  isCollapsed ? '' : 'rotate-90',
                )}
              />
            </button>
          ) : (
            <span className="h-5 w-5 shrink-0" />
          )}
          <Building2
            size={14}
            strokeWidth={1.5}
            className={cn('shrink-0', node.depth === 0 ? 'text-accent' : 'text-tertiary')}
          />
          <span className="truncate text-[13px] font-medium">{node.name}</span>
          {hasChildren ? (
            <span className="ml-1 shrink-0 rounded-tag bg-muted px-1.5 py-0.5 text-[11px] text-tertiary">
              {node.children.length}
            </span>
          ) : null}
        </div>
        <span className="hidden px-3 py-2.5 text-[13px] text-tertiary sm:block">
          {node.sortOrder}
        </span>
        <div className="flex gap-1 px-3 py-1 sm:px-3">
          <Button variant="ghost" className="px-2 py-1"
            title={t('common.edit')}
            onClick={() => onEdit(node)}>
            <Pencil size={14} strokeWidth={1.5} />
          </Button>
          <Button variant="danger" className="px-2 py-1"
            title={t('common.delete')}
            onClick={() => onRemove(node)}>
            <Trash2 size={14} strokeWidth={1.5} />
          </Button>
        </div>
      </div>
      {hasChildren && !isCollapsed ? (
        <ul>
          {node.children.map((child) => (
            <DepartmentTreeRow
              key={child.id}
              node={child}
              collapsed={collapsed}
              onToggle={onToggle}
              onEdit={onEdit}
              onRemove={onRemove}
            />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

/** 深度优先顺序 + 缩进前缀，让上级选择框本身也呈现树层次 */
function flattenOptions(
  tree: DeptNode[],
  editingId: string | null,
  acc: Array<{ id: string; label: string; depth: number }> = [],
): Array<{ id: string; label: string; depth: number }> {
  for (const n of tree) {
    if (n.id !== editingId) acc.push({ id: n.id, label: n.name, depth: n.depth })
    flattenOptions(n.children, editingId, acc)
  }
  return acc
}

function DepartmentFormModal({
  title,
  initial,
  tree,
  editingId,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  title: string
  initial: DepartmentFormState
  tree: DeptNode[]
  editingId: string | null
  busy: boolean
  error: string | null
  onClose: () => void
  onSubmit: (state: DepartmentFormState) => void
}) {
  const { t } = useTranslation()
  const [state, setState] = useState<DepartmentFormState>(initial)
  const valid = state.name.trim().length > 0
  const options = flattenOptions(tree, editingId)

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
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {`${'  '.repeat(o.depth)}${o.label}`}
              </option>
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
