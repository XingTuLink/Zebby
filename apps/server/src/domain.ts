import type { Repositories } from '@zebby/db'

/** 单机版固定的默认工作区与本地用户 id */
export const DEFAULT_WORKSPACE_ID = 'default'
export const LOCAL_PROFILE_ID = 'local'

/** 首次启动补齐默认工作区与本地用户资料行 */
export function ensureDefaults(repos: Repositories): void {
  if (!repos.workspaces.get(DEFAULT_WORKSPACE_ID)) {
    repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  }
  repos.userProfiles.upsert(LOCAL_PROFILE_ID)
}

/**
 * 把已有资料行接管为账号：users 为空且资料表有行时，为每个资料建一条无密码的管理员账号
 * （username = 资料 id），使既有房间与席位的 user_id 归属不因引入账号而失效。
 */
export function ensureAuthBootstrap(repos: Repositories): void {
  if (repos.users.count() > 0) return
  for (const profile of repos.userProfiles.list()) {
    repos.users.create({
      id: profile.id,
      username: profile.id,
      passwordHash: null,
      orgRole: 'admin',
      status: 'active',
      createdAt: profile.createdAt,
    })
  }
}

/** 幂等补齐内置角色（admin / member）：已存在同名行原样保留，不覆盖后台调过的权限 */
export function ensureOrgBootstrap(repos: Repositories): void {
  repos.roles.ensureBuiltinRoles()
}
