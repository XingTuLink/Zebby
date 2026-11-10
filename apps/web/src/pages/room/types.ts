import type { EvidenceDto, MessageDto } from '@zebby/shared'
import type { LucideIcon } from 'lucide-react'

export type PresenceMap = Record<string, 'online' | 'offline' | 'typing' | 'reconnecting'>

/** 右侧功能栏可展开的面板 */
export type RightTab =
  | 'workspace'
  | 'members'
  | 'board'
  | 'seats'
  | 'summary'
  | 'decisions'
  | 'config'
  | 'comments'
  | 'usage'
  | 'tasks'

export type SeatRole = 'facilitator' | 'clerk' | 'draftsperson'

/** 发言边界合并后的进出贴条（仅本会话内展示，审计真相在服务端事件流） */
export interface RoomNotice {
  key: string
  at: number
  joins: string[]
  leaves: string[]
}

/** 同一 invoke 的任务组：正文片段按序展示，工具轮收进可折叠过程区 */
export interface InvokeGroup {
  invokeId: string
  rows: MessageDto[]
  contents: MessageDto[]
  tools: MessageDto[]
  anchor: MessageDto
}

export type TimelineNode =
  | { kind: 'msg'; msg: MessageDto }
  | { kind: 'process'; group: InvokeGroup }
  | { kind: 'notice'; notice: RoomNotice }
  | { kind: 'evidence'; evidence: EvidenceDto }

/** 右栏页签定义 */
export interface RailTab {
  key: RightTab
  icon: LucideIcon
  label: string
  badge?: number
}
