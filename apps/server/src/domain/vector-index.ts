/**
 * 房间文档向量索引队列。
 * 单并发串行跑，按房间去重；每批 32 块，失败自动重试一次后记下错误并放弃本轮。
 * 没有启用中的 embedding 配置、密钥解不开时直接跳过，不影响关键词检索。
 */
import { embedTexts, type EmbeddingConnection } from '@zebby/model-gateway'
import type { Repositories } from '@zebby/db'
import type { EmbeddingService } from './embedding.js'

/** 单批向量化文本数：多数端点可接受，也控制超时风险 */
const BATCH_SIZE = 32

export interface VectorIndexStatus {
  roomId: string
  /** 该房间是否正在建向量 */
  indexing: boolean
  /** 队列中是否还有该房间 */
  queued: boolean
  /** 当前模型下已建向量数 */
  indexed: number
  /** 当前模型下仍缺向量的切块数 */
  pending: number
  /** 当前启用的模型名；未配置时为 null */
  modelName: string | null
  /** 最近一次失败信息；成功或未运行时为 null */
  lastError: string | null
}

interface QueueItem {
  roomId: string
  workspaceId: string
}

/** 文档向量索引器：上传/写作落盘后显式入队，启动时补建存量 */
export class VectorIndexer {
  private readonly queue: QueueItem[] = []
  private readonly queued = new Set<string>()
  private readonly errors = new Map<string, string>()
  private running = false
  private activeRoomId: string | null = null

  constructor(
    private readonly repos: Repositories,
    private readonly embedding: EmbeddingService,
  ) {}

  /** 把房间加入队列；无启用配置时什么也不做 */
  enqueue(roomId: string): void {
    const room = this.repos.rooms.get(roomId)
    if (!room) return
    if (!this.embedding.getEnabledConfig(room.workspaceId)) return
    this.push({ roomId, workspaceId: room.workspaceId })
  }

  /** 清掉该房间全部向量后重建 */
  rebuild(roomId: string): void {
    const room = this.repos.rooms.get(roomId)
    if (!room) return
    this.repos.docChunkVectors.deleteByRoom(roomId)
    this.errors.delete(roomId)
    if (!this.embedding.getEnabledConfig(room.workspaceId)) return
    this.push({ roomId, workspaceId: room.workspaceId })
  }

  /** 工作区启动补建：把仍有缺口的房间逐个入队 */
  bootstrap(workspaceId: string): void {
    if (!this.embedding.getEnabledConfig(workspaceId)) return
    for (const room of this.repos.rooms.listByWorkspace(workspaceId)) {
      this.push({ roomId: room.id, workspaceId })
    }
  }

  status(roomId: string): VectorIndexStatus {
    const room = this.repos.rooms.get(roomId)
    if (!room) {
      return {
        roomId,
        indexing: false,
        queued: false,
        indexed: 0,
        pending: 0,
        modelName: null,
        lastError: null,
      }
    }
    const config = this.embedding.getEnabledConfig(room.workspaceId)
    if (!config) {
      return {
        roomId,
        indexing: false,
        queued: false,
        indexed: 0,
        pending: 0,
        modelName: null,
        lastError: null,
      }
    }
    return {
      roomId,
      indexing: this.activeRoomId === roomId,
      queued: this.queued.has(roomId),
      indexed: this.repos.docChunkVectors.countByRoom(roomId, config.modelName),
      pending: this.repos.docChunkVectors.countPending(roomId, config.modelName),
      modelName: config.modelName,
      lastError: this.errors.get(roomId) ?? null,
    }
  }

  private push(item: QueueItem): void {
    if (this.queued.has(item.roomId)) return
    this.queued.add(item.roomId)
    this.queue.push(item)
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const item = this.queue.shift()
        if (!item) break
        this.queued.delete(item.roomId)
        this.activeRoomId = item.roomId
        try {
          await this.runRoom(item)
          this.errors.delete(item.roomId)
        } catch (err) {
          const message = err instanceof Error ? err.message : '向量索引失败'
          this.errors.set(item.roomId, message)
        } finally {
          this.activeRoomId = null
        }
      }
    } finally {
      this.running = false
    }
  }

  /** 逐批把房间内缺失的向量补齐；配置或连接不可用时直接返回 */
  private async runRoom(item: QueueItem): Promise<void> {
    const config = this.embedding.getEnabledConfig(item.workspaceId)
    if (!config) return
    const conn = this.embedding.resolveConnection(config)
    if (!conn) throw new Error('向量配置密钥无法解密')

    for (;;) {
      const pending = this.repos.docChunkVectors.listPending(
        item.roomId,
        config.modelName,
        BATCH_SIZE,
      )
      if (pending.length === 0) return

      const { vectors, dims } = await this.embedWithRetry(
        conn,
        pending.map((p) => p.content),
      )
      if (vectors.length !== pending.length) throw new Error('向量数量与切块数量不一致')

      this.repos.docChunkVectors.replaceForChunks(
        pending.map((p, index) => ({
          chunkId: p.chunkId,
          roomId: p.roomId,
          modelName: config.modelName,
          dims,
          vector: vectors[index]!,
        })),
      )
      // 首次成功时把真实维度记到配置上，供界面展示与排查
      if (config.dims !== dims) {
        this.repos.embeddingConfigs.update(config.id, { dims })
      }
    }
  }

  /** 失败重试一次；第二次仍失败则抛出，由 drain 记录错误 */
  private async embedWithRetry(
    conn: EmbeddingConnection,
    inputs: readonly string[],
  ): Promise<{ vectors: number[][]; dims: number }> {
    try {
      return await embedTexts(conn, inputs)
    } catch {
      return embedTexts(conn, inputs)
    }
  }
}
