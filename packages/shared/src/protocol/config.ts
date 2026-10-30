import { z } from 'zod'

/**
 * 全局配置提案：分身只能"提议"，管理员确认后由服务端执行。
 * 变更逐字段给出前后值，前端按 field 取 i18n 文案渲染审批卡。
 */
export const configChangeSchema = z
  .object({
    /** 字段标识（前端 i18n: config.field.<field>） */
    field: z.string().min(1).max(80),
    /** 变更前的人类可读值；null 表示新增/无 */
    before: z.string().max(2000).nullable(),
    /** 变更后的人类可读值；null 表示清空 */
    after: z.string().max(2000).nullable(),
  })
  .strict()
export type ConfigChange = z.infer<typeof configChangeSchema>

export const configProposalStatusSchema = z.enum(['pending', 'confirmed', 'cancelled', 'failed'])
export type ConfigProposalStatus = z.infer<typeof configProposalStatusSchema>

export const configProposalDtoSchema = z
  .object({
    id: z.string(),
    roomId: z.string(),
    /** 触发提议的分身消息 */
    messageId: z.string(),
    personaId: z.string(),
    /** 动作 id（前端 i18n: config.action.<action>） */
    action: z.string(),
    changes: z.array(configChangeSchema),
    createdAt: z.number().int(),
  })
  .strict()
export type ConfigProposalDto = z.infer<typeof configProposalDtoSchema>
