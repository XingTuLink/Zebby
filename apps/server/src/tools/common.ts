import type { RoomRow } from '@zebby/db'
import type { ArtifactRef } from '@zebby/shared'

/** 工具产物统一落在房间目录下的这个子目录 */
export const ARTIFACT_DIR = '工具产物'

export interface BuiltinToolResult {
  text: string
  isError: boolean
  /** 本轮新登记的工作区产物，挂到工具消息的气泡产物卡 */
  artifacts?: ArtifactRef[]
}

export interface BuiltinToolContext {
  room: RoomRow
  /** 发起调用的分身；产物按分身记账 */
  personaId: string
  /** 触发本次工具调用的消息 id；配置提案按消息去重与留档 */
  messageId?: string
  /** 触发本轮发言的真人消息 id：同一轮多个分身只保留一条任务草案 */
  turnId?: string
  /** 管理员发言触发时放行全局配置工具；其他来源一律拒绝 */
  configAccess?: boolean
  /** 发言中止信号：shell.run 命中后整组杀掉子进程 */
  signal?: AbortSignal
  /** 执行中实时输出回调（目前只有 shell.run 使用），用于前端进度回显 */
  onOutput?: (stream: 'stdout' | 'stderr', text: string) => void
  /** 转派任务给另一个分身：由发言链路注入；未注入时 room.delegate 不可用 */
  delegate?: (target: string, task: string) => BuiltinToolResult
}

/** 工具失败：统一收敛成模型可读的一行说明 */
export function builtinError(message: string): BuiltinToolResult {
  return { text: `（内置工具失败：${message}）`, isError: true }
}
