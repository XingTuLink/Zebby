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
}
