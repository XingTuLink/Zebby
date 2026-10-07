import { z } from 'zod'

/** 协议公共定义：前后端共用的常量与错误结构，所有入站数据经 zod 校验。 */

export const PROTOCOL_VERSION = 1 as const

export const errorPayloadSchema = z.object({
  code: z.string(),
  /** 后端只回 i18n key，文案由前端按语言渲染 */
  messageKey: z.string(),
  detail: z.unknown().optional(),
})
export type ErrorPayload = z.infer<typeof errorPayloadSchema>
