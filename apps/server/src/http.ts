import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { ForeignKeyViolationError, UniqueViolationError } from '@zebby/db'

/** 业务错误：状态码 + 机器可读 code + i18n messageKey，由 onError 统一转信封 */
export class ResponseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly messageKey: string,
  ) {
    super(messageKey)
    this.name = 'ResponseError'
  }
}

/** 统一错误信封：前端按 error.messageKey 取文案，detail 仅用于表单字段提示 */
export function errorEnvelope(
  c: Context,
  status: number,
  code: string,
  messageKey: string,
  detail?: unknown,
) {
  const error = detail === undefined ? { code, messageKey } : { code, messageKey, detail }
  return c.json({ error }, status as ContentfulStatusCode)
}

/** 把仓储层的唯一/外键约束错误映射为可直接抛出的业务错误，其余原样返回 */
export function mapConstraint(err: unknown): Error {
  if (err instanceof UniqueViolationError) {
    return new ResponseError(409, 'conflict', 'error.duplicate')
  }
  if (err instanceof ForeignKeyViolationError) {
    return new ResponseError(409, 'reference', 'error.reference')
  }
  return err instanceof Error ? err : new Error(String(err))
}

/** 读取 JSON 请求体；非法 JSON 返回 undefined，交由 zod 统一报 400 */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return undefined
  }
}
