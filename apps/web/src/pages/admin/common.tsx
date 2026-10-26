import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  BUILTIN_ROLE_LABEL_KEYS,
  type BuiltinRoleName,
  type Department,
  type PermissionKey,
} from '@zebby/shared'
import { ApiError, api } from '../../lib/api.js'
import { useAuthStatus } from '../../lib/auth.js'
import { Card, Spinner } from '../../components/ui.js'

/** 后端错误信封转 i18n 键 */
export function errKey(e: unknown): string {
  return e instanceof ApiError ? e.messageKey : 'error.generic'
}

/** 内置角色显示中文名，自建角色按库内名称原样显示 */
export function roleLabel(
  name: string,
  isBuiltin: boolean,
  t: (key: string) => string,
): string {
  if (!isBuiltin) return name
  const key = BUILTIN_ROLE_LABEL_KEYS[name as BuiltinRoleName]
  return key ? t(key) : name
}

/** 部门简表：账号级端点，建房表单与后台多页共用同一查询缓存 */
export function useDepartments() {
  return useQuery<Department[]>({
    queryKey: ['departments'],
    queryFn: async () => (await api.listDepartments()).departments,
  })
}

/** 毫秒时间戳按日渲染 */
export function fmtDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

/** 截断长 id（房主标识等），完整值放 title */
export function shortId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8)
}

export const tableWrapCls = 'zb-card overflow-hidden'
export const tableCls = 'w-full text-[13px]'
export const thCls = 'px-3 py-2 text-left text-xs font-medium text-tertiary'
export const tdCls = 'px-3 py-2.5 align-middle'

/** 页面级权限闸：无权限点渲染 403 卡片（后端路由仍有 requirePermission 兜底） */
export function RequirePerm({
  perm,
  children,
}: {
  perm: PermissionKey
  children: ReactNode
}) {
  const { t } = useTranslation()
  const { data, isLoading } = useAuthStatus()
  if (isLoading) {
    return (
      <div className="flex justify-center py-24 text-secondary">
        <Spinner />
      </div>
    )
  }
  if (!data?.permissions.includes(perm)) {
    return <Card className="text-sm text-secondary">{t('admin.forbidden')}</Card>
  }
  return <>{children}</>
}
