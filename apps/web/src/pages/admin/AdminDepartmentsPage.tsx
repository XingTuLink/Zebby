import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Building2,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  GripVertical,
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
}

const EMPTY_FORM: DepartmentFormState = { name: '', parentId: '' }

function formFromDepartment(d: Department): DepartmentFormState {
  return { name: d.name, parentId: d.parentId ?? '' }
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

  /** 正在新建时的上级 id；null 表示弹窗关闭，空串表示根层新建 */
  const [creatingParentId, setCreatingParentId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Department | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  /** 被收起的节点 id；默认全部展开，新部门出现时也默认可见 */
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const [reorderError, setReorderError] = useState<string | null>(null)

  const departments = departmentsQuery.data ?? []
  const tree = useMemo(() => buildTree(departments), [departments])
  const parentIds = useMemo(() => collectParentIds(tree), [tree])
  const allCollapsed = parentIds.size > 0 && collapsed.size >= parentIds.size

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['departments'] })

  /** 同级末尾追加：新节点默认排在同级最后 */
  const nextSortOrder = (parentId: string) =>
    departments
      .filter((d) => (d.parentId ?? '') === parentId)
      .reduce((max, d) => Math.max(max, d.sortOrder), -1) + 1

  const createMutation = useMutation({
    mutationFn: (state: DepartmentFormState) =>
      api.createDepartment({
        name: state.name.trim(),
        parentId: state.parentId || null,
        sortOrder: nextSortOrder(state.parentId),
      }),
  })
  const patchMutation = useMutation({
    mutationFn: ({ id, state }: { id: string; state: DepartmentFormState }) => {
      const existing = departments.find((d) => d.id === id)
      const parentChanged = (existing?.parentId ?? '') !== state.parentId
      return api.patchDepartment(id, {
        name: state.name.trim(),
        parentId: state.parentId || null,
        // 换上级时排到新同级末尾，否则保留原排序值
        ...(parentChanged ? { sortOrder: nextSortOrder(state.parentId) } : {}),
      })
    },
  })
  const deleteMutation = useMutation({ mutationFn: api.deleteDepartment })
  const [pending, setPending] = useState<Department | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  async function submitForm(state: DepartmentFormState) {
    setFormError(null)
    try {
      if (editing) await patchMutation.mutateAsync({ id: editing.id, state })
      else await createMutation.mutateAsync(state)
      setCreatingParentId(null)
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

  /** 拖拽排序：只在同级兄弟之间移动，落点按目标行上下半区决定前后 */
  async function reorder(sourceId: string, targetId: string, after: boolean) {
    if (sourceId === targetId) return
    const source = departments.find((d) => d.id === sourceId)
    const target = departments.find((d) => d.id === targetId)
    if (!source || !target) return
    if ((source.parentId ?? '') !== (target.parentId ?? '')) return
    const siblings = departments
      .filter((d) => (d.parentId ?? '') === (source.parentId ?? ''))
      .sort(bySortThenName)
    const from = siblings.findIndex((d) => d.id === sourceId)
    if (from < 0) return
    const ordered = [...siblings]
    const [moved] = ordered.splice(from, 1)
    if (!moved) return
    const targetIndex = ordered.findIndex((d) => d.id === targetId)
    if (targetIndex < 0) return
    ordered.splice(targetIndex + (after ? 1 : 0), 0, moved)
    const changed = ordered
      .map((d, index) => ({ d, index }))
      .filter(({ d, index }) => d.sortOrder !== index)
    if (changed.length === 0) return
    setReorderError(null)
    try {
      await Promise.all(
        changed.map(({ d, index }) => api.patchDepartment(d.id, { sortOrder: index })),
      )
      await invalidate()
    } catch (e) {
      setReorderError(tt(errKey(e)))
    }
  }

  const busy = createMutation.isPending || patchMutation.isPending
  const modalOpen = creatingParentId !== null || editing !== null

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
        <Button onClick={() => { setFormError(null); setCreatingParentId('') }}>
          <Plus size={15} strokeWidth={1.5} />
          {t('admin.departmentsAdd')}
        </Button>
      </div>

      {reorderError ? (
        <div className="rounded-card border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {reorderError}
        </div>
      ) : null}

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
            style={{ gridTemplateColumns: '1fr 128px' }}
          >
            <span className="px-3 py-2">{t('admin.departmentName')}</span>
            <span className="px-3 py-2">{t('common.actions')}</span>
          </div>
          <ul>
            {tree.map((node) => (
              <DepartmentTreeRow
                key={node.id}
                node={node}
                collapsed={collapsed}
                dragId={dragId}
                overId={overId}
                onToggle={toggle}
                onEdit={(d) => { setFormError(null); setEditing(d) }}
                onAddChild={(d) => { setFormError(null); setCreatingParentId(d.id) }}
                onRemove={(d) => {
                  setDeleteError(null)
                  setPending(d)
                }}
                onDragStart={(id) => { setReorderError(null); setDragId(id) }}
                onDragEnd={() => { setDragId(null); setOverId(null) }}
                onDragOver={setOverId}
                onDrop={(id, after) => {
                  const source = dragId
                  setDragId(null)
                  setOverId(null)
                  if (source) void reorder(source, id, after)
                }}
              />
            ))}
          </ul>
        </div>
      )}

      {modalOpen ? (
        <DepartmentFormModal
          title={editing ? t('admin.departmentsEditTitle') : t('admin.departmentsCreateTitle')}
          initial={
            editing
              ? formFromDepartment(editing)
              : { ...EMPTY_FORM, parentId: creatingParentId ?? '' }
          }
          tree={tree}
          editingId={editing?.id ?? null}
          busy={busy}
          error={formError}
          onClose={() => { setCreatingParentId(null); setEditing(null) }}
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
  dragId,
  overId,
  onToggle,
  onEdit,
  onAddChild,
  onRemove,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  node: DeptNode
  collapsed: Set<string>
  dragId: string | null
  overId: string | null
  onToggle: (id: string) => void
  onEdit: (d: Department) => void
  onAddChild: (d: Department) => void
  onRemove: (d: Department) => void
  onDragStart: (id: string) => void
  onDragEnd: () => void
  onDragOver: (id: string) => void
  onDrop: (id: string, after: boolean) => void
}) {
  const { t } = useTranslation()
  const hasChildren = node.children.length > 0
  const isCollapsed = collapsed.has(node.id)

  return (
    <li>
      <div
        className={cn(
          'group grid items-center border-b border-line last:border-0 transition-colors hover:bg-muted/50 sm:grid-cols-[1fr_128px]',
          dragId === node.id && 'opacity-50',
          overId === node.id && 'bg-muted',
        )}
        onDragOver={(e) => {
          if (!dragId || dragId === node.id) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          onDragOver(node.id)
        }}
        onDrop={(e) => {
          if (!dragId) return
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          onDrop(node.id, e.clientY > rect.top + rect.height / 2)
        }}
      >
        <div
          className="flex min-w-0 items-center gap-1 px-3 py-2.5"
          style={{ paddingLeft: `${12 + node.depth * 22}px` }}
        >
          <button
            type="button"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', node.id)
              onDragStart(node.id)
            }}
            onDragEnd={onDragEnd}
            aria-label={t('admin.departmentDragHint')}
            title={t('admin.departmentDragHint')}
            className="flex h-5 w-3 shrink-0 cursor-grab items-center justify-center text-tertiary transition-colors hover:text-content active:cursor-grabbing"
          >
            <GripVertical size={13} strokeWidth={1.6} />
          </button>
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
        <div className="flex items-center justify-end gap-1 px-2 py-1">
          <button
            type="button"
            title={t('admin.departmentAddChild')}
            aria-label={t('admin.departmentAddChild')}
            onClick={() => onAddChild(node)}
            className="flex h-7 w-7 items-center justify-center rounded-button text-tertiary transition-colors hover:bg-muted hover:text-content"
          >
            <Plus size={14} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title={t('common.edit')}
            aria-label={t('common.edit')}
            onClick={() => onEdit(node)}
            className="flex h-7 w-7 items-center justify-center rounded-button text-tertiary transition-colors hover:bg-muted hover:text-content"
          >
            <Pencil size={14} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title={t('common.delete')}
            aria-label={t('common.delete')}
            onClick={() => onRemove(node)}
            className="flex h-7 w-7 items-center justify-center rounded-button text-tertiary transition-colors hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 size={14} strokeWidth={1.5} />
          </button>
        </div>
      </div>
      {hasChildren && !isCollapsed ? (
        <ul>
          {node.children.map((child) => (
            <DepartmentTreeRow
              key={child.id}
              node={child}
              collapsed={collapsed}
              dragId={dragId}
              overId={overId}
              onToggle={onToggle}
              onEdit={onEdit}
              onAddChild={onAddChild}
              onRemove={onRemove}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDragOver={onDragOver}
              onDrop={onDrop}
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
      </div>
    </Modal>
  )
}
