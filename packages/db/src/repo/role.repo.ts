import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { roles, userRoles } from '../schema/index.js'
import type { PermissionKey } from '@zebby/shared'
import {
  BUILTIN_ROLES,
  LEGACY_PERMISSION_EXPANSIONS,
  permissionKeySchema,
  type BuiltinRoleName,
} from '@zebby/shared'
import type { NewRole, RolePatch, RoleRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 角色与账号角色绑定；权限判定取所挂角色的权限并集（组织角色 admin 另在鉴权层短路） */
export class RoleRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewRole, 'id' | 'createdAt'> & { id?: string }): RoleRow {
    const row: NewRole = {
      id: input.id ?? randomUUID(),
      createdAt: new Date(),
      ...input,
    }
    try {
      return this.db.insert(roles).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): RoleRow | null {
    return this.db.select().from(roles).where(eq(roles.id, id)).get() ?? null
  }

  findByName(name: string): RoleRow | null {
    return this.db.select().from(roles).where(eq(roles.name, name)).get() ?? null
  }

  list(): RoleRow[] {
    return this.db.select().from(roles).orderBy(asc(roles.createdAt)).all()
  }

  patch(id: string, patch: RolePatch): RoleRow | null {
    try {
      return this.db.update(roles).set(patch).where(eq(roles.id, id)).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 删除角色；内置角色不可删除，返回 false */
  remove(id: string): boolean {
    const row = this.get(id)
    if (!row || row.isBuiltin) return false
    return this.db.delete(roles).where(eq(roles.id, id)).returning().get() !== undefined
  }

  /** 给账号挂角色；已挂则无操作，返回是否新挂上 */
  assign(userId: string, roleId: string): boolean {
    try {
      return (
        this.db
          .insert(userRoles)
          .values({ userId, roleId, createdAt: new Date() })
          .onConflictDoNothing()
          .returning()
          .get() !== undefined
      )
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  revoke(userId: string, roleId: string): boolean {
    return (
      this.db
        .delete(userRoles)
        .where(and(eq(userRoles.userId, userId), eq(userRoles.roleId, roleId)))
        .returning()
        .get() !== undefined
    )
  }

  listByUser(userId: string): RoleRow[] {
    return this.db
      .select({ role: roles })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id))
      .where(eq(userRoles.userId, userId))
      .all()
      .map((r) => r.role)
  }

  /** 账号权限并集；损坏的权限 JSON 一律忽略，未知权限点不采信 */
  permissionsOfUser(userId: string): PermissionKey[] {
    const keys = new Set<PermissionKey>()
    for (const role of this.listByUser(userId)) {
      for (const key of parseRolePermissions(role.permissionsJson)) keys.add(key)
    }
    return [...keys]
  }

  /**
   * 按内置目录幂等补齐内置角色，并迁移旧权限点：
   * 已有同名行保留原权限，只做「展开历史权限点」与「内置角色补新增权限点」两类追加。
   */
  ensureBuiltinRoles(): void {
    for (const [name, def] of Object.entries(BUILTIN_ROLES)) {
      if (this.findByName(name)) continue
      this.create({
        name,
        isBuiltin: true,
        permissionsJson: JSON.stringify(def.permissions),
      })
    }
    for (const role of this.list()) {
      const existing = new Set(parseRolePermissions(role.permissionsJson))
      const next = new Set(existing)
      for (const legacy of rawPermissionKeys(role.permissionsJson)) {
        for (const key of LEGACY_PERMISSION_EXPANSIONS[legacy] ?? []) next.add(key)
      }
      const builtin = role.isBuiltin
        ? BUILTIN_ROLES[role.name as BuiltinRoleName]
        : undefined
      if (builtin) for (const key of builtin.permissions) next.add(key)
      if (next.size !== existing.size) {
        this.patch(role.id, { permissionsJson: JSON.stringify([...next]) })
      }
    }
  }
}

/** 原始权限 JSON 中的字符串项：用于识别已从 schema 移除的历史权限点 */
function rawPermissionKeys(json: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((k): k is string => typeof k === 'string')
}

/** 权限 JSON 解析：非数组或非法权限点一律丢弃 */
export function parseRolePermissions(json: string): PermissionKey[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((k): k is PermissionKey => permissionKeySchema.safeParse(k).success)
}
