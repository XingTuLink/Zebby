import { z } from 'zod'

/**
 * 组织与后台协议：权限点、内置角色目录、系统配置项。
 * 部门树与角色行本身由 /api/admin 路由投影，此处只放不随请求变化的常量契约。
 */

/** 权限点：账号直挂角色，鉴权取所挂角色的权限并集 */
export const permissionKeySchema = z.enum([
  'room.create',
  'room.invite',
  'room.export',
  'admin.accounts',
  'admin.org',
  'admin.settings',
])
export type PermissionKey = z.infer<typeof permissionKeySchema>

export const ALL_PERMISSION_KEYS: readonly PermissionKey[] = permissionKeySchema.options

/** 权限点 i18n 键（前端菜单与角色编辑共用） */
export const PERMISSION_LABEL_KEYS: Record<PermissionKey, string> = {
  'room.create': 'permission.roomCreate',
  'room.invite': 'permission.roomInvite',
  'room.export': 'permission.roomExport',
  'admin.accounts': 'permission.adminAccounts',
  'admin.org': 'permission.adminOrg',
  'admin.settings': 'permission.adminSettings',
}

/**
 * 内置角色目录：启动时按此幂等补齐。
 * 组织角色为 admin 的账号恒有全量权限（短路判定），admin 内置角色是它的显式镜像。
 */
export const BUILTIN_ROLES = {
  admin: { name: 'admin', permissions: ALL_PERMISSION_KEYS },
  member: { name: 'member', permissions: ['room.create', 'room.invite', 'room.export'] as const },
} satisfies Record<string, { name: string; permissions: readonly PermissionKey[] }>

export type BuiltinRoleName = keyof typeof BUILTIN_ROLES

/* --------------------------------- 系统配置 --------------------------------- */

export const systemSettingKeySchema = z.enum([
  'registration.selfServeEnabled',
  'invite.defaultTtlMinutes',
  'session.accountTtlDays',
  'room.defaults',
])
export type SystemSettingKey = z.infer<typeof systemSettingKeySchema>

/** 房间默认上限：新建房间表单未指定时套用；null = 不限 */
export const roomDefaultsSchema = z.object({
  budgetTokens: z.number().int().positive().nullable(),
  budgetCost: z.number().positive().nullable(),
  maxRounds: z.number().int().positive().nullable(),
})
export type RoomDefaults = z.infer<typeof roomDefaultsSchema>

/** 邀请链接默认时效钳制区间（与建房者手填同一口径） */
export const INVITE_TTL_MIN_MINUTES = 5
export const INVITE_TTL_MAX_MINUTES = 10_080

export const systemSettingValueSchemas = {
  'registration.selfServeEnabled': z.boolean(),
  'invite.defaultTtlMinutes': z
    .number()
    .int()
    .min(INVITE_TTL_MIN_MINUTES)
    .max(INVITE_TTL_MAX_MINUTES),
  'session.accountTtlDays': z.number().int().min(1).max(365),
  'room.defaults': roomDefaultsSchema,
} satisfies Record<SystemSettingKey, z.ZodTypeAny>

export type SystemSettingValue<K extends SystemSettingKey> = z.infer<
  (typeof systemSettingValueSchemas)[K]
>

/** 缺省配置：库中无该键时按此生效（自助注册默认关闭） */
export const SYSTEM_SETTING_DEFAULTS = {
  'registration.selfServeEnabled': false,
  'invite.defaultTtlMinutes': 1440,
  'session.accountTtlDays': 30,
  'room.defaults': { budgetTokens: null, budgetCost: null, maxRounds: null },
} satisfies { [K in SystemSettingKey]: z.infer<(typeof systemSettingValueSchemas)[K]> }
