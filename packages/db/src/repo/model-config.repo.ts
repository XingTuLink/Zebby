import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { modelConfigs } from '../schema/index.js'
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

  listByWorkspace(workspaceId: string): SafeModelConfig[] {
    return this.db
      .select()
      .from(modelConfigs)
      .where(eq(modelConfigs.workspaceId, workspaceId))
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
   * 物理删除配置；仍被分身引用时数据库以外键拒绝
   * （分身侧应先改配或归档），归一化为 ForeignKeyViolationError。
   */
  delete(id: string): boolean {
    try {
      return (
        this.db
          .delete(modelConfigs)
          .where(eq(modelConfigs.id, id))
          .returning()
          .get() !== undefined
      )
    } catch (err) {
      rethrowConstraintError(err)
    }
  }
}
