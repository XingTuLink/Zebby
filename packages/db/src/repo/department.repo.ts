import { randomUUID } from 'node:crypto'
import { asc, eq, isNull } from 'drizzle-orm'
import type { Db } from '../client.js'
import { departments } from '../schema/index.js'
import type { DepartmentPatch, DepartmentRow, NewDepartment } from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 部门树：仓储只负责行级读写，树形组装与成环校验由调用方处理 */
export class DepartmentRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewDepartment, 'id' | 'createdAt'> & { id?: string }): DepartmentRow {
    const row: NewDepartment = {
      id: input.id ?? randomUUID(),
      createdAt: new Date(),
      ...input,
    }
    try {
      return this.db.insert(departments).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): DepartmentRow | null {
    return this.db.select().from(departments).where(eq(departments.id, id)).get() ?? null
  }

  /** 全量列表：同级按 sort_order 再按创建时间正序 */
  list(): DepartmentRow[] {
    return this.db
      .select()
      .from(departments)
      .orderBy(asc(departments.sortOrder), asc(departments.createdAt))
      .all()
  }

  /** 直接子部门；parentId 传 null 取根部门，同级按 sort_order 再按创建时间正序 */
  children(parentId: string | null): DepartmentRow[] {
    const where =
      parentId === null ? isNull(departments.parentId) : eq(departments.parentId, parentId)
    return this.db
      .select()
      .from(departments)
      .where(where)
      .orderBy(asc(departments.sortOrder), asc(departments.createdAt))
      .all()
  }

  patch(id: string, patch: DepartmentPatch): DepartmentRow | null {
    try {
      return (
        this.db.update(departments).set(patch).where(eq(departments.id, id)).returning().get() ??
        null
      )
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 物理删除；存在子部门、账号或房间引用时被外键拒绝 */
  remove(id: string): boolean {
    try {
      return this.db.delete(departments).where(eq(departments.id, id)).returning().get() !== undefined
    } catch (err) {
      rethrowConstraintError(err)
    }
  }
}
