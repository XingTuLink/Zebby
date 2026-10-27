import type { ServerEvent } from '@zebby/shared'

/**
 * 核心端口：领域逻辑对外声明的能力边界。
 * core 不直接 import 数据库驱动或发起模型请求，
 * 由基础设施层实现这些端口并注入。
 */

/** 可注入时钟：测试中可换假时钟 */
export interface Clock {
  nowMs(): number
}

/** 房间事件扇出（WS 广播） */
export interface Broadcaster {
  broadcast(roomId: string, event: ServerEvent): void
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  /**
   * 文本消息：纯字符串。多模态消息：content part 数组（兼容 OpenAI vision 格式）。
   * provider 层统一透传；云端端点原生支持，Ollama 等本地端点后续做适配转换。
   */
  content: string | ContentPart[]
}

/** 多模态 content part（OpenAI vision 格式） */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/** 归一化后的模型请求 */
export interface NormalizedChatRequest {
  /** 模型配置上的型号名 */
  model: string
  messages: ChatMessage[]
  temperature?: number
  /** 最大输出 token；连通性试呼传 1 */
  maxTokens?: number
}

/**
 * 流式事件：网关层把各厂商 SSE 归一化成这五种。
 * reasoning 为推理模型的思考增量（如 Ollama thinking、DeepSeek reasoning_content），
 * 与正文 chunk 分流；usage.estimated=true 表示厂商未回 usage，token 数为本地估算，
 * 费用结算需以估算标记区分。
 */
export type StreamEvent =
  | { type: 'chunk'; text: string }
  | { type: 'reasoning'; text: string }
  | {
      type: 'usage'
      tokensIn: number
      tokensOut: number
      /** 厂商回传的缓存命中输入 token 数 */
      cachedIn?: number
      estimated: boolean
    }
  | { type: 'done' }
  | { type: 'error'; errorKey: string }

/** 模型提供商端口 */
export interface ModelProvider {
  /** 配置级标识，如 openai-compatible / ollama */
  readonly id: string
  streamChat(req: NormalizedChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent>
}

/**
 * 持久化端口：各仓储接口在此聚合，
 * 使 core 不依赖具体数据库驱动。
 */
export interface Repository {}
