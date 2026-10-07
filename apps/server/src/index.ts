/**
 * zebby-server 进程入口。
 * Bun 单进程：Hono HTTP 面 + 静态托管 web/dist。
 */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'
import { serveStatic } from 'hono/bun'
import { PROTOCOL_VERSION, healthResponseSchema } from '@zebby/shared'

/** 默认仅 loopback；ZEBBY_HOST=0.0.0.0 显式开放局域网 */
const HOST = process.env.ZEBBY_HOST ?? '127.0.0.1'
const PORT = Number(process.env.ZEBBY_PORT ?? 5180)

const here = dirname(fileURLToPath(import.meta.url))
const webDist = join(here, '..', '..', 'web', 'dist')

const app = new Hono()

app.get('/api/health', (c) =>
  c.json(
    healthResponseSchema.parse({
      ok: true as const,
      service: 'zebby-server',
      protocolVersion: PROTOCOL_VERSION,
      ts: Date.now(),
    }),
  ),
)

// web 构建产物存在时托管入口页与 /assets
if (existsSync(webDist)) {
  app.get('/', serveStatic({ root: webDist, path: 'index.html' }))
  app.use('/assets/*', serveStatic({ root: webDist }))
}

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  fetch: app.fetch,
})

console.log(`[zebby-server] listening on http://${HOST}:${server.port}`)
