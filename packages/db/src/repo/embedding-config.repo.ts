import { randomUUID } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { embeddingConfigs } from '../schema/index.js'
import type {
  EmbeddingConfigPatch,
  EmbeddingConfigRow,
  NewEmbeddingConfig,
  SafeEmbeddingConfig,
} from './types.js'
import { rethrowConstraintError } from './errors.js'

/** 剔除密钥字段，供所有对外响应使用 */
export function toSafeEmbeddingConfig(row: EmbeddingConfigRow): SafeEmbeddingConfig {
  const { apiKeyEncrypted: _omitted, ...safe } = row
  return safe
}

/** 向量检索配置仓储：工作区级，至多一个启用中配置 */
export class EmbeddingConfigRepository {
  constructor(private readonly db: Db) {}

  create(
    input: Omit<NewEmbeddingConfig, 'id' | 'createdAt'> & { id?: string },
  ): EmbeddingConfigRow {
    const row: NewEmbeddingConfig = {
      id: input.id ?? randomUUID(),
      createdAt: new Date(),
      ...input,
    }
    try {
      return this.db.insert(embeddingConfigs).values(row).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 读取含密文的完整行，仅限服务端内部调用 */
  get(id: string): EmbeddingConfigRow | null {
    return this.db.select().from(embeddingConfigs).where(eq(embeddingConfigs.id, id)).get() ?? null
  }

  getSafe(id: string): SafeEmbeddingConfig | null {
    const row = this.get(id)
    return row ? toSafeEmbeddingConfig(row) : null
  }

  /** 当前启用中的配置；无配置或已停用时为 null */
  getEnabled(workspaceId: string): EmbeddingConfigRow | null {
    return (
      this.db
        .select()
        .from(embeddingConfigs)
        .where(
          sql`${embeddingConfigs.workspaceId} = ${workspaceId} and ${embeddingConfigs.enabled} = 1`,
        )
        .limit(1)
        .get() ?? null
    )
  }

  listByWorkspace(workspaceId: string): SafeEmbeddingConfig[] {
    return this.db
      .select()
      .from(embeddingConfigs)
      .where(eq(embeddingConfigs.workspaceId, workspaceId))
      .orderBy(asc(embeddingConfigs.createdAt))
      .all()
      .map(toSafeEmbeddingConfig)
  }

  update(id: string, patch: EmbeddingConfigPatch): SafeEmbeddingConfig | null {
    try {
      const row = this.db
        .update(embeddingConfigs)
        .set(patch)
        .where(eq(embeddingConfigs.id, id))
        .returning()
        .get()
      return row ? toSafeEmbeddingConfig(row) : null
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /**
   * 启用指定配置：同事务先停用同工作区其余配置，
   * 保证「至多一个启用中」的不变量。
   */
  setEnabled(workspaceId: string, id: string): SafeEmbeddingConfig | null {
    try {
      const row = this.db.transaction((tx) => {
        const target = tx
          .select({ id: embeddingConfigs.id })
          .from(embeddingConfigs)
          .where(eq(embeddingConfigs.id, id))
          .get()
        if (!target) return null
        tx.update(embeddingConfigs)
          .set({ enabled: false })
          .where(eq(embeddingConfigs.workspaceId, workspaceId))
          .run()
        return tx
          .update(embeddingConfigs)
          .set({ enabled: true })
          .where(eq(embeddingConfigs.id, id))
          .returning()
          .get()
      })
      return row ? toSafeEmbeddingConfig(row) : null
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  delete(id: string): boolean {
    try {
      return (
        this.db
          .delete(embeddingConfigs)
          .where(eq(embeddingConfigs.id, id))
          .returning()
          .get() !== undefined
      )
    } catch (err) {
      rethrowConstraintError(err)
    }
  }
}
