import { z } from 'zod'

/** 会议待办事项状态（pending/in_progress/suspended 在界面统一展示为待办，decided 为已处理） */
export const boardStatusSchema = z.enum(['pending', 'in_progress', 'suspended', 'decided'])
export type BoardStatus = z.infer<typeof boardStatusSchema>

/** 会议待办事项 DTO */
export const boardItemDtoSchema = z
  .object({
    id: z.string(),
    content: z.string(),
    sourceMessageId: z.string().nullable(),
    /** 提出者席位 id */
    raisedBy: z.string(),
    raisedAt: z.number().int(),
    status: boardStatusSchema,
    assigneeKind: z.enum(['account', 'seat_role']).nullable(),
    assigneeRef: z.string().nullable(),
    decidedAt: z.number().int().nullable(),
    /** 处理人展示名：从房间审计事件回读，旧数据可能为空 */
    decidedBy: z.string().nullable(),
    note: z.string(),
  })
  .strict()
export type BoardItemDto = z.infer<typeof boardItemDtoSchema>

/** 创建看板事项请求 */
export const boardCreateRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(500),
    sourceMessageId: z.string().min(1).optional(),
    assigneeKind: z.enum(['account', 'seat_role']).optional(),
    assigneeRef: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (d) => (d.assigneeKind === undefined) === (d.assigneeRef === undefined),
    { message: 'assigneeKind and assigneeRef must be provided together' },
  )
export type BoardCreateRequest = z.infer<typeof boardCreateRequestSchema>

/** 更新看板事项请求 */
export const boardPatchRequestSchema = z
  .object({
    status: boardStatusSchema.optional(),
    note: z.string().trim().max(2000).optional(),
    assigneeKind: z.enum(['account', 'seat_role']).nullable().optional(),
    assigneeRef: z.string().nullable().optional(),
  })
  .strict()
  .refine(
    (d) => {
      // 都缺省=不改；都非空=指派；都显式 null=解除指派；其余组合非法
      if (d.assigneeKind === undefined && d.assigneeRef === undefined) return true
      return (
        (d.assigneeKind === null && d.assigneeRef === null) ||
        (d.assigneeKind !== null &&
          d.assigneeKind !== undefined &&
          d.assigneeRef !== null &&
          d.assigneeRef !== undefined)
      )
    },
    { message: 'assigneeKind and assigneeRef must both be set, both null, or both omitted' },
  )
export type BoardPatchRequest = z.infer<typeof boardPatchRequestSchema>
