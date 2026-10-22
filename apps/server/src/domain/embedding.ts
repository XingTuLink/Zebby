import {
  embedOne,
  type EmbeddingConnection,
  type FetchLike,
  type SecretCipher,
} from '@zebby/model-gateway'
import type { EmbeddingConfigRow, Repositories, RoomRow } from '@zebby/db'
import { buildRoomRetrievalQuery, type SemanticQuery } from './doc-retrieval.js'

/**
 * 向量检索配置解析与查询向量化。
 * 所有失败都降级为 null：调用方拿不到向量时，检索退回纯关键词。
 */
export class EmbeddingService {
  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly fetchImpl?: FetchLike,
  ) {}

  /** 当前工作区启用中的配置；未配置或已停用时为 null */
  getEnabledConfig(workspaceId: string): EmbeddingConfigRow | null {
    return this.repos.embeddingConfigs.getEnabled(workspaceId)
  }

  /** 解密密钥并转为客户端连接；解密失败返回 null */
  resolveConnection(config: EmbeddingConfigRow): EmbeddingConnection | null {
    let apiKey: string | null = null
    if (config.apiKeyEncrypted) {
      try {
        apiKey = this.cipher.decrypt(config.apiKeyEncrypted)
      } catch {
        return null
      }
    }
    return {
      protocol: config.protocol,
      baseUrl: config.baseUrl,
      modelName: config.modelName,
      apiKey,
    }
  }

  /**
   * 为一次发言预计算查询向量。
   * 没有配置、该房间尚无任何向量、或上游失败时返回 null（关键词兜底）。
   */
  async queryForRoom(room: RoomRow, triggerTs: number): Promise<SemanticQuery | null> {
    const config = this.getEnabledConfig(room.workspaceId)
    if (!config) return null
    // 还没建好向量时不必花一次 embedding 调用，直接用关键词检索
    if (this.repos.docChunkVectors.countByRoom(room.id, config.modelName) === 0) return null
    const query = buildRoomRetrievalQuery(this.repos, room.id, triggerTs)
    if (!query) return null
    const conn = this.resolveConnection(config)
    if (!conn) return null
    try {
      const vector = await embedOne(conn, query, this.fetchImpl ? { fetchImpl: this.fetchImpl } : {})
      return vector.length > 0 ? { modelName: config.modelName, vector } : null
    } catch {
      return null
    }
  }
}
