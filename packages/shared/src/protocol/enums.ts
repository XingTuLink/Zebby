import { z } from 'zod'

/** 消息发送者种类：真人 / AI 分身 / 系统 */
export const senderKindSchema = z.enum(['human', 'persona', 'system'])
export type SenderKind = z.infer<typeof senderKindSchema>

/**
 * 消息类型：前端渲染管线按此分发，扩展时直接加枚举。
 * text / quote / system / status 为当前全量。
 */
export const messageTypeSchema = z.enum(['text', 'quote', 'system', 'status'])
export type MessageType = z.infer<typeof messageTypeSchema>

export const messageStatusSchema = z.enum(['streaming', 'done', 'aborted', 'failed'])
export type MessageStatus = z.infer<typeof messageStatusSchema>

export const roomModeSchema = z.enum(['free', 'meeting'])
export type RoomMode = z.infer<typeof roomModeSchema>

/** v0.1 内置讨论模板；null=不使用模板 */
export const roomTemplateSchema = z.enum(['debate', 'compare', 'code_review', 'red_team'])
export type RoomTemplate = z.infer<typeof roomTemplateSchema>

export const roomStatusSchema = z.enum(['open', 'closed', 'archived'])
export type RoomStatus = z.infer<typeof roomStatusSchema>

export const reactionKindSchema = z.enum(['flower', 'tomato'])
export type ReactionKind = z.infer<typeof reactionKindSchema>
