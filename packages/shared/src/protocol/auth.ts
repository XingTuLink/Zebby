import { z } from 'zod'
import { orgRoleSchema, sessionKindSchema } from './enums.js'
import { NAME_MAX } from './settings.js'
import { permissionKeySchema } from './org.js'

/** 账号对外投影：只含身份与角色，绝不携带任何凭据字段 */
export const authUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  orgRole: orgRoleSchema,
  displayName: z.string(),
  /** 当前头像引用（default:<key> / asset:<id> / null）；null 端侧回落默认头像 */
  avatarRef: z.string().nullable(),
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

/** 修改自己的密码：须校验当前口令，新口令沿用注册强度（至少 8 位） */
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(200),
    newPassword: z.string().min(8).max(200),
  })
  .strict()
  .refine((d) => d.newPassword !== d.currentPassword, {
    message: 'new password must differ from current',
    path: ['newPassword'],
  })
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>

/** 自助注册：仅在系统配置开启注册时放行；账号以 member 角色落地 */
export const registerRequestSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(8).max(200),
    displayName: z.string().trim().min(1).max(NAME_MAX).optional(),
  })
  .strict()
export type RegisterRequest = z.infer<typeof registerRequestSchema>

export const authStatusResponseSchema = z.object({
  /** 尚无任何已设密码的账号：需要先完成首启设置 */
  needsSetup: z.boolean(),
  /** 存在有效账号会话（不含访客会话） */
  authenticated: z.boolean(),
  user: authUserSchema.nullable(),
  /** 会话种类：账号 / 访客；无会话为 null */
  sessionKind: sessionKindSchema.nullable(),
  /** 访客会话绑定的房间 id；账号会话与无会话为 null */
  roomId: z.string().nullable(),
  /** 访客会话绑定的在席席位 id（前端用于识别本人发言）；账号会话与无会话为 null */
  memberId: z.string().nullable(),
  /** 自助注册是否开启（系统配置 registration.selfServeEnabled） */
  selfServeRegistrationEnabled: z.boolean(),
  /** 当前账号生效权限点并集（admin 短路为全量）；访客与无会话为空数组 */
  permissions: z.array(permissionKeySchema),
})
export type AuthStatusResponse = z.infer<typeof authStatusResponseSchema>
