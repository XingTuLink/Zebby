import { z } from 'zod'

/** 技能名长度上限 */
export const SKILL_NAME_MAX = 60
/** 技能描述长度上限 */
export const SKILL_DESCRIPTION_MAX = 200
/** 技能正文长度上限：命中后整块注入，不做按字符截断 */
export const SKILL_BODY_MAX = 60000
/** 导入文件的内容长度上限（字符） */
export const SKILL_IMPORT_MAX_CHARS = 200000
/** 单个分身可绑定的技能数量上限 */
export const PERSONA_SKILL_MAX = 50
/** 单个技能可声明的依赖工具数量上限 */
export const SKILL_REQUIRES_MAX = 20
/** 单条依赖标识的长度上限 */
export const SKILL_REQUIRE_MAX = 200
/** 技能包 zip 大小上限 */
export const SKILL_PACKAGE_MAX_BYTES = 20 * 1024 * 1024
/** 技能包内文件数量上限 */
export const SKILL_PACKAGE_MAX_FILES = 200
/** 技能包内单文件解压后大小上限 */
export const SKILL_PACKAGE_MAX_FILE_BYTES = 10 * 1024 * 1024
/** 禁止入包的扩展名（小写，不含点）：可执行二进制一律拒绝，其余类型放行 */
export const SKILL_PACKAGE_BLOCKED_EXTENSIONS = [
  'exe',
  'dll',
  'so',
  'dylib',
  'msi',
  'msix',
  'appx',
  'com',
  'scr',
  'cpl',
  'pif',
  'sys',
  'drv',
  'ocx',
  'node',
  'jar',
  'class',
  'apk',
  'ipa',
  'dmg',
  'pkg',
  'deb',
  'rpm',
] as const

/** 技能包元数据：只下发统计信息，不下发本地绝对路径 */
export const skillPackageMetaSchema = z
  .object({
    files: z.number().int().min(0),
    bytes: z.number().int().min(0),
    runtimes: z.array(z.string().max(40)),
  })
  .strict()
export type SkillPackageMeta = z.infer<typeof skillPackageMetaSchema>

/** 解析已落库的包元数据 JSON：损坏或形状不符时降级为 null */
export function parseSkillPackageMeta(json: string | null): SkillPackageMeta | null {
  if (!json) return null
  try {
    const parsed = skillPackageMetaSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** 依赖标识统一写成 server/tool，服务端只做展示与授权比对 */
export const skillRequireSchema = z.string().trim().min(1).max(SKILL_REQUIRE_MAX)

/** 解析已落库的依赖 JSON：损坏或非数组时降级为空，不影响技能注入 */
export function parseSkillRequires(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown
    if (!Array.isArray(value)) return []
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .slice(0, SKILL_REQUIRES_MAX)
  } catch {
    return []
  }
}

/** 提示层技能：一份人写的说明书，发言时注入 system prompt */
export const skillDtoSchema = z
  .object({
    id: z.string(),
    workspaceId: z.string(),
    name: z.string(),
    description: z.string(),
    body: z.string(),
    enabled: z.boolean(),
    /** 常驻：每轮无条件完整注入；否则按描述匹配命中后展开 */
    alwaysInject: z.boolean(),
    /** 依赖的 MCP 工具，格式 server/tool；仅作提示与授权比对，不改变权限 */
    requires: z.array(skillRequireSchema),
    /** 系统内置技能：不可改删，新分身默认绑定 */
    builtin: z.boolean(),
    packageMeta: skillPackageMetaSchema.nullable(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
    archivedAt: z.number().int().nullable(),
  })
  .strict()
export type SkillDto = z.infer<typeof skillDtoSchema>

export const skillListResponseSchema = z
  .object({ skills: z.array(skillDtoSchema) })
  .strict()
export type SkillListResponse = z.infer<typeof skillListResponseSchema>

export const skillCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(SKILL_NAME_MAX),
    description: z.string().trim().max(SKILL_DESCRIPTION_MAX).default(''),
    body: z.string().trim().min(1).max(SKILL_BODY_MAX),
    enabled: z.boolean().default(true),
    alwaysInject: z.boolean().default(false),
    requires: z.array(skillRequireSchema).max(SKILL_REQUIRES_MAX).default([]),
  })
  .strict()
export type SkillCreate = z.infer<typeof skillCreateSchema>

/** 字段缺省即保持不变 */
export const skillPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(SKILL_NAME_MAX).optional(),
    description: z.string().trim().max(SKILL_DESCRIPTION_MAX).optional(),
    body: z.string().trim().min(1).max(SKILL_BODY_MAX).optional(),
    enabled: z.boolean().optional(),
    alwaysInject: z.boolean().optional(),
    requires: z.array(skillRequireSchema).max(SKILL_REQUIRES_MAX).optional(),
  })
  .strict()
export type SkillPatchInput = z.infer<typeof skillPatchSchema>

/** PUT /api/personas/:id/skills：全覆盖式绑定，空数组即解除全部 */
export const personaSkillBindRequestSchema = z
  .object({ skillIds: z.array(z.string().min(1)).max(PERSONA_SKILL_MAX) })
  .strict()
export type PersonaSkillBindRequest = z.infer<typeof personaSkillBindRequestSchema>

/**
 * POST /api/skills/import：按 Agent Skills 的 SKILL.md 习惯解析。
 * fileName 用于缺省命名（去掉扩展名），content 为原始 Markdown。
 */
export const skillImportRequestSchema = z
  .object({
    fileName: z.string().trim().max(200).optional(),
    content: z.string().min(1).max(SKILL_IMPORT_MAX_CHARS),
    /** 导入后直接绑定给工作区内全部分身（追加绑定，不覆盖原有勾选） */
    applyToAllPersonas: z.boolean().optional(),
  })
  .strict()
export type SkillImportRequest = z.infer<typeof skillImportRequestSchema>
