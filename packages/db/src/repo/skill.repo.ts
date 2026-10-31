import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { personaSkills, skills } from '../schema/index.js'
import type { NewSkill, SkillPatch, SkillRow } from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 同一毫秒创建的技能按插入顺序兜底，保证注入顺序稳定 */
const byCreation = [asc(skills.createdAt), sql`skills.rowid`]

/** 技能仓储：技能为全局库，分身通过 persona_skills 勾选关联 */
export class SkillRepository {
  constructor(private readonly db: Db) {}

  create(input: NewSkill & { id?: string; requires?: string[] }): SkillRow {
    const now = new Date()
    try {
      return this.db
        .insert(skills)
        .values({
          id: input.id ?? randomUUID(),
          workspaceId: input.workspaceId,
          name: input.name,
          description: input.description ?? '',
          body: input.body,
          enabled: input.enabled ?? true,
          alwaysInject: input.alwaysInject ?? false,
          requiresJson: JSON.stringify(input.requires ?? []),
          builtin: input.builtin ?? false,
          packagePath: input.packagePath ?? null,
          packageHash: input.packageHash ?? null,
          packageMeta: input.packageMeta ?? null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): SkillRow | null {
    return this.db.select().from(skills).where(eq(skills.id, id)).get() ?? null
  }

  /** 默认只列未归档技能，按创建时间正序 */
  list(workspaceId: string, options: { includeArchived?: boolean } = {}): SkillRow[] {
    const conditions = options.includeArchived
      ? [eq(skills.workspaceId, workspaceId)]
      : [eq(skills.workspaceId, workspaceId), isNull(skills.archivedAt)]
    return this.db
      .select()
      .from(skills)
      .where(and(...conditions))
      .orderBy(...byCreation)
      .all()
  }

  update(id: string, patch: SkillPatch): SkillRow | null {
    try {
      return (
        this.db
          .update(skills)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(skills.id, id))
          .returning()
          .get() ?? null
      )
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 归档而非物理删除，已绑定分身的关系保留，恢复时无需重新勾选 */
  archive(id: string, at = new Date()): SkillRow | null {
    return (
      this.db
        .update(skills)
        .set({ archivedAt: at, updatedAt: at })
        .where(eq(skills.id, id))
        .returning()
        .get() ?? null
    )
  }

  /** 从归档恢复：绑定关系原本就保留，恢复后立即重新生效 */
  restore(id: string, at = new Date()): SkillRow | null {
    return (
      this.db
        .update(skills)
        .set({ archivedAt: null, updatedAt: at })
        .where(eq(skills.id, id))
        .returning()
        .get() ?? null
    )
  }

  /** 永久删除：persona_skills 走外键级联，分身绑定一并清除 */
  remove(id: string): SkillRow | null {
    return (
      this.db.delete(skills).where(eq(skills.id, id)).returning().get() ?? null
    )
  }

  /** 分身实际生效的技能：未归档且已启用 */
  listForPersona(personaId: string): SkillRow[] {
    return this.db
      .select({ skill: skills })
      .from(personaSkills)
      .innerJoin(skills, eq(skills.id, personaSkills.skillId))
      .where(
        and(
          eq(personaSkills.personaId, personaId),
          eq(skills.enabled, true),
          isNull(skills.archivedAt),
        ),
      )
      .orderBy(...byCreation)
      .all()
      .map((row) => row.skill)
  }

  listIdsForPersona(personaId: string): string[] {
    return this.db
      .select({ skillId: personaSkills.skillId })
      .from(personaSkills)
      .where(eq(personaSkills.personaId, personaId))
      .all()
      .map((row) => row.skillId)
  }

  /** 追加绑定：已绑定则保持原样，用于系统技能的自动挂载 */
  bind(personaId: string, skillId: string, at = new Date()): void {
    this.db
      .insert(personaSkills)
      .values({ personaId, skillId, createdAt: at })
      .onConflictDoNothing()
      .run()
  }

  /** 全覆盖式绑定：先清空再写入，空数组即解除全部绑定 */
  setForPersona(personaId: string, skillIds: string[]): void {
    const unique = [...new Set(skillIds)]
    this.db.transaction((tx) => {
      tx.delete(personaSkills).where(eq(personaSkills.personaId, personaId)).run()
      if (unique.length === 0) return
      const now = new Date()
      tx.insert(personaSkills)
        .values(unique.map((skillId) => ({ personaId, skillId, createdAt: now })))
        .run()
    })
  }

  /** 批量取多个分身的生效技能，供列表页一次查询 */
  listForPersonas(personaIds: string[]): Map<string, SkillRow[]> {
    const result = new Map<string, SkillRow[]>()
    if (personaIds.length === 0) return result
    const rows = this.db
      .select({ personaId: personaSkills.personaId, skill: skills })
      .from(personaSkills)
      .innerJoin(skills, eq(skills.id, personaSkills.skillId))
      .where(
        and(
          inArray(personaSkills.personaId, personaIds),
          eq(skills.enabled, true),
          isNull(skills.archivedAt),
        ),
      )
      .orderBy(...byCreation)
      .all()
    for (const row of rows) {
      const list = result.get(row.personaId) ?? []
      list.push(row.skill)
      result.set(row.personaId, list)
    }
    return result
  }
}
