import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { MessagesSquare, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { api } from '../../lib/api.js'
import { Badge, Button, EmptyState, Spinner } from '../../components/ui.js'
import { fmtDay, errKey, shortId, tableCls, tableWrapCls, tdCls, thCls, useDepartments } from './common.js'

export function AdminRoomsPage() {
  const { t } = useTranslation()
  const tt = t as (key: string, options?: Record<string, unknown>) => string
  const queryClient = useQueryClient()
  const roomsQuery = useQuery({ queryKey: ['admin', 'rooms'], queryFn: api.listAdminRooms })
  const departmentsQuery = useDepartments()
  const deleteMutation = useMutation({ mutationFn: api.deleteAdminRoom })

  const rooms = roomsQuery.data?.rooms ?? []
  const departmentName = (id: string | null) =>
    id ? (departmentsQuery.data?.find((d) => d.id === id)?.name ?? id) : null

  async function remove(id: string, title: string) {
    if (!window.confirm(t('admin.roomDeleteConfirm', { name: title }))) return
    try {
      await deleteMutation.mutateAsync(id)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'rooms'] }),
        // 普通房间列表有 30s 缓存，不一起失效会让人以为没删掉
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['room', id] }),
      ])
    } catch (e) {
      window.alert(tt(errKey(e)))
    }
  }

  if (roomsQuery.isLoading) {
    return (
      <div className="flex justify-center py-24 text-secondary"><Spinner /></div>
    )
  }
  if (rooms.length === 0) {
    return <EmptyState icon={<MessagesSquare size={22} strokeWidth={1.5} />} text={t('admin.roomsEmpty')} />
  }

  return (
    <div className={tableWrapCls}>
      <table className={tableCls}>
        <thead>
          <tr className="border-b border-line">
            <th className={thCls}>{t('admin.roomTitle')}</th>
            <th className={thCls}>{t('admin.roomMode')}</th>
            <th className={thCls}>{t('admin.roomStatus')}</th>
            <th className={thCls}>{t('admin.roomDepartment')}</th>
            <th className={thCls}>{t('admin.roomCreatedBy')}</th>
            <th className={thCls}>{t('admin.roomCreatedAt')}</th>
            <th className={thCls}>{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {rooms.map((r) => (
            <tr key={r.id} className="border-b border-line last:border-0">
              <td className={tdCls}>
                <Link
                  to={`/rooms/${r.id}`}
                  className="font-medium text-accent hover:underline"
                  title={r.title}
                >
                  {r.title}
                </Link>
              </td>
              <td className={tdCls}>
                <Badge tone="muted">
                  {r.mode === 'meeting' ? t('rooms.modeMeeting') : t('rooms.modeFree')}
                </Badge>
              </td>
              <td className={tdCls}>
                <Badge tone={r.status === 'open' ? 'success' : 'muted'}>
                  {r.status === 'open' ? t('rooms.statusOpen') : t('rooms.statusClosed')}
                </Badge>
              </td>
              <td className={tdCls}>
                <span className="text-secondary">{departmentName(r.departmentId) ?? '—'}</span>
              </td>
              <td className={tdCls}>
                <span className="text-xs text-tertiary" title={r.createdBy}>
                  {shortId(r.createdBy)}
                </span>
              </td>
              <td className={tdCls}>
                <span className="text-secondary">{fmtDay(r.createdAt)}</span>
              </td>
              <td className={tdCls}>
                <Button
                  variant="ghost"
                  className="px-2 py-1"
                  title={t('common.delete')}
                  disabled={deleteMutation.isPending}
                  onClick={() => void remove(r.id, r.title)}
                >
                  <Trash2 size={14} strokeWidth={1.5} />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
