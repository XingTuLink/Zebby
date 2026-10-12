import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { ForeignKeyViolationError, UniqueViolationError } from '@zebby/db'

export type EnvelopeDetail = unknown

/** 统一错误信封：所有错误响应都走这一形状，前端按 messageKey 渲染文案 */
export function errorEnvelope(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  messageKey: string,
  detail?: EnvelopeDetail,
) {
  return c.json(
    { error: { code, messageKey, ...(detail === undefined ? {} : { detail }) } },
    status,
  )
}

/** 业务可预期的响应错误：由 onError 统一转成错误信封 */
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

/** 读取请求 JSON；非 JSON 体一律返回 null，交由 zod 报 400 */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

/** 唯一键/外键冲突映射为语义化 409，其余错误原样上抛 */
export function mapConstraint(err: unknown): Error {
  if (err instanceof UniqueViolationError) {
    return new ResponseError(409, 'conflict', 'error.duplicate')
  }
  if (err instanceof ForeignKeyViolationError) {
    return new ResponseError(409, 'reference', 'error.reference')
  }
  return err instanceof Error ? err : new Error(String(err))
}
