import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Hono } from 'hono'
import {
  adminAccountCreateRequestSchema,
  adminAccountListResponseSchema,
  adminAccountPatchRequestSchema,
  adminFactoryResetRequestSchema,
  adminPasswordResetRequestSchema,
  adminRoomListResponseSchema,
  departmentCreateRequestSchema,
  departmentListResponseSchema,
  departmentPatchRequestSchema,
  roleCreateRequestSchema,
  roleListResponseSchema,
  rolePatchRequestSchema,
  systemSettingsPatchRequestSchema,
  systemSettingsResponseSchema,
  type SystemSettingKey,
} from '@zebby/shared'
import type { Repositories } from '@zebby/db'
import { ForeignKeyViolationError } from '@zebby/db'
import { errorEnvelope, mapConstraint, readJson } from '../http.js'
import { hashPassword } from '../auth/session.js'
import { requirePermission } from '../domain/access.js'
import { assertSafeRemovalPath } from '../domain/safe-remove.js'
import { DEFAULT_WORKSPACE_ID } from '../domain.js'
import {
  toAdminAccountDto,
  toAdminRoomDto,
  toDepartmentDto,
  toRoleDto,
} from '../serializers.js'
import type { AuthVariables } from '../auth/middleware.js'

/**
 * 房间删除时需要的运行时依赖：会话收线、连接断开与落盘文件清理都在 createApp 里注入，
 * 便于测试环境省略（仅走数据库级联）。
 */
export interface AdminRoomDeps {
  /** 房间工作区文档字节根目录；删除时移除其下同房间 id 的目录 */
  roomFilesDir?: string
  /** 关闭房间会话：中止在途发言并广播关闭 */
  closeRoom?: (roomId: string) => void
  /** 断开某席位连接 */
  kickConnections?: (roomId: string, memberId: string) => void
  /** 恢复出厂设置：清库、清文件并重新播种默认数据；测试环境可省略 */
  factoryReset?: () => Promise<void> | void
}

/**
 * 挂载 /api/admin/*：账号、部门树、角色、房间列表与删除、系统配置。
 * 权限点闸在每组路由上，访客 403、非管理员账号按所挂角色权限并集判定。
 */
export function registerAdminRoutes(
  app: Hono<{ Variables: AuthVariables }>,
  repos: Repositories,
  roomDeps: AdminRoomDeps = {},
): void {
  const guard = (key: Parameters<typeof requirePermission>[1], path: string) => {
    app.use(path, requirePermission(repos, key))
    app.use(`${path}/*`, requirePermission(repos, key))
  }

  /* --------------------------------- 账号 --------------------------------- */

  guard('admin.accounts', '/api/admin/accounts')

  app.get('/api/admin/accounts', (c) =>
    c.json(
      adminAccountListResponseSchema.parse({
        accounts: repos.users.list().map((u) => toAdminAccountDto(repos, u)),
      }),
    ),
  )

  app.post('/api/admin/accounts', async (c) => {
    const parsed = adminAccountCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    if (repos.users.findByUsername(d.username)) {
      return errorEnvelope(c, 409, 'conflict', 'error.duplicate')
    }
    if (!validDepartment(repos, d.departmentId) || !validRoles(repos, d.roleIds)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }

    const id = randomUUID()
    const passwordHash = await hashPassword(d.password)
    // 资料行先落：账号主键外键指向资料行
    repos.userProfiles.upsert(id, d.displayName ? { displayName: d.displayName } : undefined)
    let row
    try {
      row = repos.users.create({
        id,
        username: d.username,
        passwordHash,
        orgRole: d.orgRole,
        status: 'active',
        departmentId: d.departmentId,
      })
    } catch (err) {
      throw mapConstraint(err)
    }
    for (const roleId of d.roleIds) repos.roles.assign(id, roleId)
    return c.json(toAdminAccountDto(repos, row), 201)
  })

  app.patch('/api/admin/accounts/:id', async (c) => {
    const target = repos.users.get(c.req.param('id'))
    if (!target) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    const parsed = adminAccountPatchRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    if (d.username && d.username !== target.username && repos.users.findByUsername(d.username)) {
      return errorEnvelope(c, 409, 'conflict', 'error.duplicate')
    }
    if (d.departmentId !== undefined && !validDepartment(repos, d.departmentId)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    if (d.roleIds !== undefined && !validRoles(repos, d.roleIds)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }

    const fields = {
      ...(d.username !== undefined ? { username: d.username } : {}),
      ...(d.orgRole !== undefined ? { orgRole: d.orgRole } : {}),
      ...(d.status !== undefined ? { status: d.status } : {}),
      ...(d.departmentId !== undefined ? { departmentId: d.departmentId } : {}),
    }
    // 仅改角色/展示名时字段为空，跳过空更新（drizzle 不接受空 set）
    let row = target
    if (Object.keys(fields).length > 0) {
      let updated
      try {
        updated = repos.users.patch(target.id, fields)
      } catch (err) {
        throw mapConstraint(err)
      }
      if (!updated) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
      row = updated
    }
    if (d.displayName) repos.userProfiles.upsert(target.id, { displayName: d.displayName })
    if (d.roleIds) {
      // 整体覆盖：先撤未列出的，再补新增的
      const wanted = new Set(d.roleIds)
      for (const role of repos.roles.listByUser(target.id)) {
        if (!wanted.has(role.id)) repos.roles.revoke(target.id, role.id)
      }
      for (const roleId of d.roleIds) repos.roles.assign(target.id, roleId)
    }
    return c.json(toAdminAccountDto(repos, row))
  })

  app.post('/api/admin/accounts/:id/password', async (c) => {
    const target = repos.users.get(c.req.param('id'))
    if (!target) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    const parsed = adminPasswordResetRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const passwordHash = await hashPassword(parsed.data.password)
    const row = repos.users.patch(target.id, { passwordHash })!
    return c.json(toAdminAccountDto(repos, row))
  })

  /* --------------------------------- 部门 --------------------------------- */

  guard('admin.departments', '/api/admin/departments')

  app.get('/api/admin/departments', (c) =>
    c.json(
      departmentListResponseSchema.parse({
        departments: repos.departments.list().map(toDepartmentDto),
      }),
    ),
  )

  app.post('/api/admin/departments', async (c) => {
    const parsed = departmentCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    if (d.parentId && !repos.departments.get(d.parentId)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    try {
      const row = repos.departments.create({
        name: d.name,
        parentId: d.parentId,
        sortOrder: d.sortOrder,
      })
      return c.json(toDepartmentDto(row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.patch('/api/admin/departments/:id', async (c) => {
    const target = repos.departments.get(c.req.param('id'))
    if (!target) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    const parsed = departmentPatchRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    if (d.parentId !== undefined && d.parentId !== null) {
      if (!repos.departments.get(d.parentId)) {
        return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
      }
      if (departmentCreatesCycle(repos, target.id, d.parentId)) {
        return errorEnvelope(c, 409, 'cycle', 'admin.departmentCycle')
      }
    }
    const fields = {
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(d.parentId !== undefined ? { parentId: d.parentId } : {}),
      ...(d.sortOrder !== undefined ? { sortOrder: d.sortOrder } : {}),
    }
    // 空更新体（drizzle 不接受空 set）直接回当前行
    let row = target
    if (Object.keys(fields).length > 0) {
      try {
        const updated = repos.departments.patch(target.id, fields)
        if (!updated) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
        row = updated
      } catch (err) {
        throw mapConstraint(err)
      }
    }
    return c.json(toDepartmentDto(row))
  })

  app.delete('/api/admin/departments/:id', (c) => {
    try {
      return c.body(null, repos.departments.remove(c.req.param('id')) ? 204 : 404)
    } catch (err) {
      if (err instanceof ForeignKeyViolationError) {
        return errorEnvelope(c, 409, 'reference', 'error.reference')
      }
      throw err
    }
  })

  /* --------------------------------- 角色 --------------------------------- */

  guard('admin.roles', '/api/admin/roles')

  app.get('/api/admin/roles', (c) =>
    c.json(roleListResponseSchema.parse({ roles: repos.roles.list().map(toRoleDto) })),
  )

  app.post('/api/admin/roles', async (c) => {
    const parsed = roleCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (repos.roles.findByName(parsed.data.name)) {
      return errorEnvelope(c, 409, 'conflict', 'error.duplicate')
    }
    try {
      const row = repos.roles.create({
        name: parsed.data.name,
        isBuiltin: false,
        permissionsJson: JSON.stringify(parsed.data.permissions),
      })
      return c.json(toRoleDto(row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.patch('/api/admin/roles/:id', async (c) => {
    const target = repos.roles.get(c.req.param('id'))
    if (!target) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    const parsed = rolePatchRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    // 内置角色名是启动幂等补齐的身份键，不允许改名（否则重启会再建一份）
    if (target.isBuiltin && d.name !== undefined && d.name !== target.name) {
      return errorEnvelope(c, 409, 'builtin', 'admin.roleBuiltin')
    }
    if (d.name && d.name !== target.name && repos.roles.findByName(d.name)) {
      return errorEnvelope(c, 409, 'conflict', 'error.duplicate')
    }
    const fields = {
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(d.permissions !== undefined ? { permissionsJson: JSON.stringify(d.permissions) } : {}),
    }
    // 空更新体（drizzle 不接受空 set）直接回当前行
    let row = target
    if (Object.keys(fields).length > 0) {
      try {
        const updated = repos.roles.patch(target.id, fields)
        if (!updated) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
        row = updated
      } catch (err) {
        throw mapConstraint(err)
      }
    }
    return c.json(toRoleDto(row))
  })

  app.delete('/api/admin/roles/:id', (c) => {
    const target = repos.roles.get(c.req.param('id'))
    if (!target) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    if (target.isBuiltin) return errorEnvelope(c, 409, 'builtin', 'admin.roleBuiltin')
    repos.roles.remove(target.id)
    return c.body(null, 204)
  })

  /* ------------------------------ 房间（列表 / 删除） ------------------------------ */

  guard('admin.rooms', '/api/admin/rooms')

  app.get('/api/admin/rooms', (c) =>
    c.json(
      adminRoomListResponseSchema.parse({
        rooms: repos.rooms.listByWorkspace(DEFAULT_WORKSPACE_ID).map(toAdminRoomDto),
      }),
    ),
  )

  app.delete('/api/admin/rooms/:id', (c) => {
    const room = repos.rooms.get(c.req.param('id'))
    if (!room) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    // 先收线在途发言并断开各席位，避免删除后仍有会话向已不存在的房间写入
    const members = repos.roomMembers.listByRoom(room.id)
    roomDeps.closeRoom?.(room.id)
    for (const member of members) roomDeps.kickConnections?.(room.id, member.id)
    // 资产、文档、消息、成员、会话等均按房间级联删除；资产行先清，避免留下孤儿记录
    repos.fileAssets.deleteByRoom(room.id)
    repos.rooms.delete(room.id)
    if (roomDeps.roomFilesDir) {
      rmSync(
        assertSafeRemovalPath(join(roomDeps.roomFilesDir, room.id), {
          sandboxRoots: [roomDeps.roomFilesDir],
        }),
        { recursive: true, force: true },
      )
    }
    return c.body(null, 204)
  })

  /* -------------------------------- 系统配置 -------------------------------- */

  guard('admin.settings', '/api/admin/settings')

  app.get('/api/admin/settings', (c) =>
    c.json(systemSettingsResponseSchema.parse({ settings: repos.systemSettings.snapshot() })),
  )

  app.put('/api/admin/settings', async (c) => {
    const parsed = systemSettingsPatchRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const patch = parsed.data as Record<string, unknown>
    for (const key of Object.keys(patch)) {
      const value = patch[key]
      if (value === undefined) continue
      if (repos.systemSettings.set(key as SystemSettingKey, value) === null) {
        return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
      }
    }
    return c.json(systemSettingsResponseSchema.parse({ settings: repos.systemSettings.snapshot() }))
  })

  /* ------------------------------ 恢复出厂设置 ------------------------------ */

  guard('admin.settings', '/api/admin/factory-reset')

  app.post('/api/admin/factory-reset', async (c) => {
    const parsed = adminFactoryResetRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (!roomDeps.factoryReset) {
      return errorEnvelope(c, 503, 'unavailable', 'error.generic')
    }
    await roomDeps.factoryReset()
    return c.json({ ok: true as const })
  })
}

/** 部门归属校验：null 表示不归属（全组织可见），其余必须存在 */
function validDepartment(repos: Repositories, departmentId: string | null): boolean {
  return departmentId === null || repos.departments.get(departmentId) !== null
}

/** 角色 id 列表必须全部存在 */
function validRoles(repos: Repositories, roleIds: string[]): boolean {
  return roleIds.every((id) => repos.roles.get(id) !== null)
}

/** 把 id 挂到 parentId 下是否成环：沿候选人上溯，遇到自身或既有环即判环 */
function departmentCreatesCycle(repos: Repositories, id: string, parentId: string): boolean {
  const seen = new Set<string>()
  let cursor: string | null = parentId
  while (cursor) {
    if (cursor === id || seen.has(cursor)) return true
    seen.add(cursor)
    cursor = repos.departments.get(cursor)?.parentId ?? null
  }
  return false
}
