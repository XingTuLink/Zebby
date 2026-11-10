import { z } from 'zod'

/** 消息发送者种类：真人 / AI 分身 / 系统 */
export const senderKindSchema = z.enum(['human', 'persona', 'system'])
export type SenderKind = z.infer<typeof senderKindSchema>

/**
 * 消息类型：前端渲染管线按此分发，扩展时直接加枚举。
 * tool 为外部工具调用记录（宿主落账，不进入模型上下文）。
 * comment 为议事模式的旁观批注：不进时间线，只作为参考注入上下文。
 * artifact 为纯产物输出（无正文，定时任务报告使用）。
 * task_run 为定时任务运行卡：只放摘要与状态，完整报告走产物目录。
 * plan 为群聊任务计划卡：随执行进度更新，任务结束/中止后保留可回看。
 */
export const messageTypeSchema = z.enum([
  'text',
  'image',
  'quote',
  'system',
  'status',
  'tool',
  'comment',
  'artifact',
  'task_run',
  'plan',
])
export type MessageType = z.infer<typeof messageTypeSchema>

export const messageStatusSchema = z.enum(['streaming', 'done', 'aborted', 'failed'])
export type MessageStatus = z.infer<typeof messageStatusSchema>

export const roomModeSchema = z.enum(['free', 'meeting'])
export type RoomMode = z.infer<typeof roomModeSchema>

export const roomStatusSchema = z.enum(['open', 'closed', 'archived'])
export type RoomStatus = z.infer<typeof roomStatusSchema>

export const reactionKindSchema = z.enum(['flower', 'tomato'])
export type ReactionKind = z.infer<typeof reactionKindSchema>

/** 组织级角色：管理员可维护全局配置，成员仅参与房间 */
export const orgRoleSchema = z.enum(['admin', 'member'])
export type OrgRole = z.infer<typeof orgRoleSchema>

export const userStatusSchema = z.enum(['active', 'disabled'])
export type UserStatus = z.infer<typeof userStatusSchema>

/** 会话种类：账号会话绑定用户，访客会话绑定房间内临时席位 */
export const sessionKindSchema = z.enum(['account', 'visitor'])
export type SessionKind = z.infer<typeof sessionKindSchema>

/** 邀请链接时效：one_time 用一次即废，ttl 到期前可多次使用 */
export const inviteLinkKindSchema = z.enum(['one_time', 'ttl'])
export type InviteLinkKind = z.infer<typeof inviteLinkKindSchema>
