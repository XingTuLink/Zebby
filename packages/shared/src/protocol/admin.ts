import { z } from 'zod'
import {
  orgRoleSchema,
  roomModeSchema,
  roomStatusSchema,
  userStatusSchema,
} from './enums.js'
import { NAME_MAX } from './settings.js'
import { permissionKeySchema, roomDefaultsSchema } from './org.js'

/**
 * 管理后台协议：账号、部门树、角色、房间只读列表、系统配置。
 * 常量契约（权限点/内置角色/配置缺省）在 org.ts，此处只放 /api/admin/* 的请求与投影。
 */

/* --------------------------------- 账号 --------------------------------- */

/** 后台账号投影：带上所属部门与所挂角色；不含任何凭据字段 */
export const adminAccountSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  orgRole: orgRoleSchema,
  status: userStatusSchema,
  departmentId: z.string().nullable(),
  roleIds: z.array(z.string()),
  createdAt: z.number().int(),
})
export type AdminAccount = z.infer<typeof adminAccountSchema>

export const adminAccountListResponseSchema = z.object({ accounts: z.array(adminAccountSchema) })
export type AdminAccountListResponse = z.infer<typeof adminAccountListResponseSchema>

export const adminAccountCreateRequestSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(8).max(200),
    displayName: z.string().trim().min(1).max(NAME_MAX).optional(),
    orgRole: orgRoleSchema.default('member'),
    departmentId: z.string().nullable().default(null),
    roleIds: z.array(z.string()).default([]),
  })
  .strict()
export type AdminAccountCreateRequest = z.infer<typeof adminAccountCreateRequestSchema>

/** 账号更新：字段缺省即保持；departmentId 传 null 表示清空归属；roleIds 给出即整体覆盖 */
export const adminAccountPatchRequestSchema = z
  .object({
    username: z.string().trim().min(1).max(64).optional(),
    displayName: z.string().trim().min(1).max(NAME_MAX).optional(),
    orgRole: orgRoleSchema.optional(),
    status: userStatusSchema.optional(),
    departmentId: z.string().nullable().optional(),
    roleIds: z.array(z.string()).optional(),
  })
  .strict()
export type AdminAccountPatchRequest = z.infer<typeof adminAccountPatchRequestSchema>

export const adminPasswordResetRequestSchema = z
  .object({ password: z.string().min(8).max(200) })
  .strict()
export type AdminPasswordResetRequest = z.infer<typeof adminPasswordResetRequestSchema>

/* --------------------------------- 部门 --------------------------------- */

export const departmentCreateRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX),
    parentId: z.string().nullable().default(null),
    sortOrder: z.number().int().default(0),
  })
  .strict()
export type DepartmentCreateRequest = z.infer<typeof departmentCreateRequestSchema>

export const departmentPatchRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX).optional(),
    parentId: z.string().nullable().optional(),
    sortOrder: z.number().int().optional(),
  })
  .strict()
export type DepartmentPatchRequest = z.infer<typeof departmentPatchRequestSchema>

/* --------------------------------- 角色 --------------------------------- */

export const roleSchema = z.object({
  id: z.string(),
  name: z.string(),
  isBuiltin: z.boolean(),
  permissions: z.array(permissionKeySchema),
  createdAt: z.number().int(),
})
export type Role = z.infer<typeof roleSchema>

export const roleListResponseSchema = z.object({ roles: z.array(roleSchema) })
export type RoleListResponse = z.infer<typeof roleListResponseSchema>

export const roleCreateRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX),
    permissions: z.array(permissionKeySchema).default([]),
  })
  .strict()
export type RoleCreateRequest = z.infer<typeof roleCreateRequestSchema>

export const rolePatchRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX).optional(),
    permissions: z.array(permissionKeySchema).optional(),
  })
  .strict()
export type RolePatchRequest = z.infer<typeof rolePatchRequestSchema>

/* ------------------------------ 房间（只读） ------------------------------ */

/** 后台房间只读投影：仅用于列表核对归属与状态 */
export const adminRoomSchema = z.object({
  id: z.string(),
  title: z.string(),
  mode: roomModeSchema,
  status: roomStatusSchema,
  departmentId: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.number().int(),
  closedAt: z.number().int().nullable(),
})
export type AdminRoom = z.infer<typeof adminRoomSchema>

export const adminRoomListResponseSchema = z.object({ rooms: z.array(adminRoomSchema) })
export type AdminRoomListResponse = z.infer<typeof adminRoomListResponseSchema>

/* -------------------------------- 系统配置 -------------------------------- */

/** 全量生效配置（含未落库项的缺省值） */
export const systemSettingsSnapshotSchema = z.object({
  'registration.selfServeEnabled': z.boolean(),
  'invite.defaultTtlMinutes': z.number().int(),
  'session.accountTtlDays': z.number().int(),
  'room.defaults': roomDefaultsSchema,
  'server.port': z.number().int(),
})
export type SystemSettingsSnapshot = z.infer<typeof systemSettingsSnapshotSchema>

export const systemSettingsResponseSchema = z.object({ settings: systemSettingsSnapshotSchema })
export type SystemSettingsResponse = z.infer<typeof systemSettingsResponseSchema>

/** 配置更新：逐键可选，仅写入给出的键（值不合该键 schema 由路由 400 拒绝） */
export const systemSettingsPatchRequestSchema = z
  .object({
    'registration.selfServeEnabled': z.boolean().optional(),
    'invite.defaultTtlMinutes': z.number().int().min(5).max(10_080).optional(),
    'session.accountTtlDays': z.number().int().min(1).max(365).optional(),
    'room.defaults': roomDefaultsSchema.optional(),
    'server.port': z.number().int().min(1).max(65_535).optional(),
  })
  .strict()
export type SystemSettingsPatchRequest = z.infer<typeof systemSettingsPatchRequestSchema>

/**
 * 恢复出厂设置：必须显式提交确认词，避免误触。
 * 清空后回到首次启动状态（无账号、无房间、无文件）。
 */
export const adminFactoryResetRequestSchema = z.object({ confirm: z.literal('RESET') }).strict()
export type AdminFactoryResetRequest = z.infer<typeof adminFactoryResetRequestSchema>

export const adminFactoryResetResponseSchema = z.object({ ok: z.literal(true) })
export type AdminFactoryResetResponse = z.infer<typeof adminFactoryResetResponseSchema>
