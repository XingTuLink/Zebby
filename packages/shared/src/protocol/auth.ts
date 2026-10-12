import { z } from 'zod'
import { orgRoleSchema } from './enums.js'
import { NAME_MAX } from './settings.js'

/** 账号对外投影：只含身份与角色，绝不携带任何凭据字段 */
export const authUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  orgRole: orgRoleSchema,
  displayName: z.string(),
})
export type AuthUser = z.infer<typeof authUserSchema>

export const loginRequestSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(200),
  })
  .strict()
export type LoginRequest = z.infer<typeof loginRequestSchema>

/** 首启设置：给引导管理员设用户名与密码，成功后即登入 */
export const setupRequestSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(8).max(200),
    displayName: z.string().trim().min(1).max(NAME_MAX).optional(),
  })
  .strict()
export type SetupRequest = z.infer<typeof setupRequestSchema>

export const authStatusResponseSchema = z.object({
  /** 尚无任何已设密码的账号：需要先完成首启设置 */
  needsSetup: z.boolean(),
  authenticated: z.boolean(),
  user: authUserSchema.nullable(),
})
export type AuthStatusResponse = z.infer<typeof authStatusResponseSchema>
