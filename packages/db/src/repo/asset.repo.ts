import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { fileAssets } from '../schema/index.js'
import { rethrowConstraintError } from './errors.js'

export type FileAssetRow = typeof fileAssets.$inferSelect

export type NewFileAsset = {
  workspaceId: string
  roomId?: string | null
  path: string
  kind: string
  size: number
  sha256: string
  status?: 'uploading' | 'ready' | 'failed'
}

export class FileAssetRepository {
  constructor(private readonly db: Db) {}

  create(input: NewFileAsset & { id?: string }): FileAssetRow {
    try {
      return this.db
        .insert(fileAssets)
        .values({
          id: input.id ?? randomUUID(),
          workspaceId: input.workspaceId,
          roomId: input.roomId ?? null,
          path: input.path,
          kind: input.kind,
          size: input.size,
          sha256: input.sha256,
          status: input.status ?? 'ready',
          uploadedAt: new Date(),
        })
        .returning()
        .get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): FileAssetRow | null {
    return this.db.select().from(fileAssets).where(eq(fileAssets.id, id)).get() ?? null
  }

  /** 按存储路径查资产：同名覆盖时复用既有记录 */
  findByPath(path: string): FileAssetRow | null {
    return this.db.select().from(fileAssets).where(eq(fileAssets.path, path)).get() ?? null
  }

  /** 覆盖写入后刷新类型、大小与摘要 */
  updateMeta(
    id: string,
    meta: { kind: string; size: number; sha256: string },
  ): FileAssetRow | null {
    return this.db
      .update(fileAssets)
      .set(meta)
      .where(eq(fileAssets.id, id))
      .returning()
      .get() ?? null
  }

  /** 落盘后回填存储路径 */
  updatePath(id: string, path: string): FileAssetRow | null {
    return this.db
      .update(fileAssets)
      .set({ path })
      .where(eq(fileAssets.id, id))
      .returning()
      .get()
  }

  delete(id: string): boolean {
    return this.db.delete(fileAssets).where(eq(fileAssets.id, id)).returning().get() !== undefined
  }

  /** 房间删除前清掉其资产行：room_id 外键是 set null，不清会留下无主记录 */
  deleteByRoom(roomId: string): void {
    this.db.delete(fileAssets).where(eq(fileAssets.roomId, roomId)).run()
  }
}
