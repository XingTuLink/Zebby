import { useQuery } from '@tanstack/react-query'
import type { AuthStatusResponse, PermissionKey } from '@zebby/shared'
import { api } from './api.js'

/** 会话状态查询键：登录/登出/访客进场后 invalidate 即全局刷新 */
export const AUTH_QUERY_KEY = ['auth-status'] as const

/** 当前会话：账号、访客或未登录 */
export function useAuthStatus() {
  return useQuery<AuthStatusResponse>({
    queryKey: AUTH_QUERY_KEY,
    queryFn: api.getAuthStatus,
    staleTime: 0,
    retry: false,
  })
}

/** 当前账号是否持有某权限点（orgRole=admin 在后端已短路展开为全量） */
export function hasPermission(
  auth: AuthStatusResponse | undefined,
  key: PermissionKey,
): boolean {
  return auth?.permissions.includes(key) ?? false
}

