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
