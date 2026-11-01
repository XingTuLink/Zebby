import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { personas } from '../schema/index.js'
import type { NewPersona, PersonaPatch, PersonaRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 名字归一化：去首尾空白后小写，作为大小写不敏感唯一的比较键 */
export function normalizePersonaName(name: string): string {
  return name.trim().toLowerCase()
}

export class PersonaRepository {
  constructor(private readonly db: Db) {}

  create(input: NewPersona & { id?: string }): PersonaRow {
    const row = {
      id: input.id ?? randomUUID(),
      workspaceId: input.workspaceId,
      modelConfigId: input.modelConfigId,
      name: input.name,
      nameKey: normalizePersonaName(input.name),
      avatarKind: input.avatarKind ?? ('default' as const),
      avatarRef: input.avatarRef ?? null,
      personality: input.personality ?? '',
      defaultSeatRole: input.defaultSeatRole ?? null,
      createdAt: new Date(),
      archivedAt: input.archivedAt ?? null,
    }
    try {
      return this.db.insert(personas).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): PersonaRow | null {
    return this.db.select().from(personas).where(eq(personas.id, id)).get() ?? null
  }

  /** 默认只列未归档分身 */
  list(workspaceId: string, options: { includeArchived?: boolean } = {}): PersonaRow[] {
    const conditions = options.includeArchived
      ? [eq(personas.workspaceId, workspaceId)]
      : [eq(personas.workspaceId, workspaceId), isNull(personas.archivedAt)]
    return this.db
      .select()
      .from(personas)
      .where(and(...conditions))
      .orderBy(asc(personas.createdAt))
      .all()
  }

  /** 按默认席位角色查找未归档分身：接口层据此拦截角色重复占用 */
  findByDefaultSeatRole(workspaceId: string, role: NonNullable<PersonaRow['defaultSeatRole']>) {
    return (
      this.db
        .select()
        .from(personas)
        .where(
          and(
            eq(personas.workspaceId, workspaceId),
            eq(personas.defaultSeatRole, role),
            isNull(personas.archivedAt),
          ),
        )
        .get() ?? null
    )
  }

  /** 统计绑定某模型配置的分身数；默认只算未归档分身（归档不解除外键） */
  countByModelConfig(
    modelConfigId: string,
    opts: { includeArchived?: boolean } = {},
  ): number {
    const conditions = opts.includeArchived
      ? [eq(personas.modelConfigId, modelConfigId)]
      : [eq(personas.modelConfigId, modelConfigId), isNull(personas.archivedAt)]
    const row = this.db
      .select({ n: sql<number>`count(*)` })
      .from(personas)
      .where(and(...conditions))
      .get()
    return Number(row?.n ?? 0)
  }

  update(id: string, patch: PersonaPatch): PersonaRow | null {
    const set: Record<string, unknown> = { ...patch }
    if (patch.name !== undefined) set.nameKey = normalizePersonaName(patch.name)
    try {
      return this.db
        .update(personas)
        .set(set)
        .where(eq(personas.id, id))
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 归档而非物理删除，历史消息外键与花茄累计得以保留；归档后同名可重建 */
  archive(id: string, at = new Date()): PersonaRow | null {
    return this.db
      .update(personas)
      .set({ archivedAt: at })
      .where(eq(personas.id, id))
      .returning()
      .get()
  }
}
