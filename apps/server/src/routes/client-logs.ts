/**
 * 前端错误上报入口：POST /api/client-logs
 *
 * 刻意不要求登录：登录页白屏同样要能查。
 * 代价是端点对局域网开放，所以 body 大小、字段白名单与速率都在服务端收紧；
 * 任何解析失败、超限、写入失败都回 204，前端不需要也不应该处理错误。
 */

import type { Context } from 'hono'
import type { Hono } from 'hono'
import { clientLogReportSchema } from '@zebby/shared'
import type { AuthVariables } from '../auth/middleware.js'
import type { WebLogSink } from '../web-log.js'

/** 单次上报 body 上限：20 条 × 每条上限，留一点 JSON 包装余量 */
const BODY_MAX_BYTES = 64 * 1024

function clientIp(c: Context): string {
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded && forwarded.length > 0 ? forwarded.slice(0, 60) : 'local'
}

export function registerClientLogRoutes(
  app: Hono<{ Variables: AuthVariables }>,
  sink: WebLogSink,
): void {
  app.post('/api/client-logs', async (c) => {
    try {
      const declared = Number(c.req.header('content-length') ?? '0')
      if (Number.isFinite(declared) && declared > BODY_MAX_BYTES) {
        return c.body(null, 204)
      }
      const parsed = clientLogReportSchema.safeParse(await c.req.json())
      if (!parsed.success) return c.body(null, 204)
      sink.accept(parsed.data, { ip: clientIp(c) })
    } catch {
      // 上报失败必须静默：不能因为采集错误而产生新的错误
    }
    return c.body(null, 204)
  })
}
