import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { modelConfigs, type ModelConfigKind } from '../schema/index.js'
import type {
  ModelConfigPatch,
  ModelConfigRow,
  NewModelConfig,
  SafeModelConfig,
} from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 剔除密钥字段，供所有对外响应使用 */
export function toSafeModelConfig(row: ModelConfigRow): SafeModelConfig {
  const { apiKeyEncrypted: _omitted, ...safe } = row
  return safe
}

export class ModelConfigRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<NewModelConfig, 'id' | 'createdAt'> & { id?: string }): ModelConfigRow {
    const row: NewModelConfig = {
      id: input.id ?? randomUUID(),
      createdAt: new Date(),
      ...input,
    }
    try {
      return this.db.insert(modelConfigs).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 读取含密文的完整行，仅限服务端内部调用 */
  get(id: string): ModelConfigRow | null {
    return this.db.select().from(modelConfigs).where(eq(modelConfigs.id, id)).get() ?? null
  }

  getSafe(id: string): SafeModelConfig | null {
    const row = this.get(id)
    return row ? toSafeModelConfig(row) : null
  }

  /** 默认只列未归档配置；includeArchived 用于「显示已归档」视图 */
  listByWorkspace(
    workspaceId: string,
    opts: { includeArchived?: boolean } = {},
  ): SafeModelConfig[] {
    const conditions = opts.includeArchived
      ? [eq(modelConfigs.workspaceId, workspaceId)]
      : [eq(modelConfigs.workspaceId, workspaceId), isNull(modelConfigs.archivedAt)]
    return this.db
      .select()
      .from(modelConfigs)
      .where(and(...conditions))
      .orderBy(asc(modelConfigs.createdAt))
      .all()
      .map(toSafeModelConfig)
  }

  update(id: string, patch: ModelConfigPatch): SafeModelConfig | null {
    try {
      const row = this.db
        .update(modelConfigs)
        .set(patch)
        .where(eq(modelConfigs.id, id))
        .returning()
        .get()
      return row ? toSafeModelConfig(row) : null
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /**
   * 把指定配置设为该能力的默认：同事务先清空同工作区、同能力下的其余标记。
   * 按能力分域，避免设默认 ASR 顶掉默认 LLM。
   */
  setDefault(workspaceId: string, id: string): SafeModelConfig | null {
    try {
      const row = this.db.transaction((tx) => {
        // 目标不存在时直接中止事务，不得先清空现有默认
        const target = tx
          .select({ id: modelConfigs.id, kind: modelConfigs.kind })
          .from(modelConfigs)
          .where(and(eq(modelConfigs.id, id), isNull(modelConfigs.archivedAt)))
          .get()
        if (!target) return null
        tx.update(modelConfigs)
          .set({ isDefault: false })
          .where(
            and(eq(modelConfigs.workspaceId, workspaceId), eq(modelConfigs.kind, target.kind)),
          )
          .run()
        return tx
          .update(modelConfigs)
          .set({ isDefault: true })
          .where(eq(modelConfigs.id, id))
          .returning()
          .get()
      })
      return row ? toSafeModelConfig(row) : null
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 取某能力当前可用的默认配置（停用的配置不参与）；无默认时返回 null */
  getDefault(workspaceId: string, kind: ModelConfigKind): ModelConfigRow | null {
    return (
      this.db
        .select()
        .from(modelConfigs)
        .where(
          and(
            eq(modelConfigs.workspaceId, workspaceId),
            eq(modelConfigs.kind, kind),
            eq(modelConfigs.isDefault, true),
            eq(modelConfigs.enabled, true),
            isNull(modelConfigs.archivedAt),
          ),
        )
        .get() ?? null
    )
  }

  /** 工作区某能力下是否已有任何配置（首个配置自动成为该能力的默认） */
  existsInWorkspace(workspaceId: string, kind: ModelConfigKind): boolean {
    const row = this.db
      .select({ one: sql<number>`1` })
      .from(modelConfigs)
      .where(
        and(
          eq(modelConfigs.workspaceId, workspaceId),
          eq(modelConfigs.kind, kind),
          isNull(modelConfigs.archivedAt),
        ),
      )
      .limit(1)
      .get()
    return row !== undefined
  }

  /**
   * 归档而非物理删除：分身与计费记录仍指向历史行。
   * 同时释放该能力的默认位，避免「默认配置已归档」导致解析为空；
   * enabled 保持原值，恢复后回到用户原来的启停状态。
   */
  archive(id: string): boolean {
    const row = this.db
      .update(modelConfigs)
      .set({ archivedAt: new Date(), isDefault: false })
      .where(and(eq(modelConfigs.id, id), isNull(modelConfigs.archivedAt)))
      .returning({ id: modelConfigs.id })
      .get()
    return row !== undefined
  }

  /** 恢复归档配置；默认位不随之恢复，由用户重新设定 */
  restore(id: string): boolean {
    const row = this.db
      .update(modelConfigs)
      .set({ archivedAt: null })
      .where(eq(modelConfigs.id, id))
      .returning({ id: modelConfigs.id })
      .get()
    return row !== undefined
  }
}
