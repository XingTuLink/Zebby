import { z } from 'zod'

export const departmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  sortOrder: z.number().int(),
  createdAt: z.number().int(),
})
export type Department = z.infer<typeof departmentSchema>

export const departmentListResponseSchema = z.object({ departments: z.array(departmentSchema) })
export type DepartmentListResponse = z.infer<typeof departmentListResponseSchema>
