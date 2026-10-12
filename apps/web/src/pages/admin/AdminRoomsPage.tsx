import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { MessagesSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { api } from '../../lib/api.js'
import { Badge, EmptyState, Spinner } from '../../components/ui.js'
import { fmtDay, shortId, tableCls, tableWrapCls, tdCls, thCls, useDepartments } from './common.js'

export function AdminRoomsPage() {
  const { t } = useTranslation()
  const roomsQuery = useQuery({ queryKey: ['admin', 'rooms'], queryFn: api.listAdminRooms })
  const departmentsQuery = useDepartments()

  const rooms = roomsQuery.data?.rooms ?? []
  const departmentName = (id: string | null) =>
    id ? (departmentsQuery.data?.find((d) => d.id === id)?.name ?? id) : null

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
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
