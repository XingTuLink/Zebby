/**
 * zebby-server 进程入口。
 * Bun 单进程：Hono HTTP 面 + 静态托管 web/dist。
 */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStatic } from 'hono/bun'
import { createRepositories, openDatabase } from '@zebby/db'
import { loadOrCreateCipher } from '@zebby/model-gateway'
import { createApp } from './app.js'

/** 默认仅 loopback；ZEBBY_HOST=0.0.0.0 显式开放局域网 */
const HOST = process.env.ZEBBY_HOST ?? '127.0.0.1'
const PORT = Number(process.env.ZEBBY_PORT ?? 5180)

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..', '..')
const webDist = join(repoRoot, 'apps', 'web', 'dist')
const dataDir = process.env.ZEBBY_DATA_DIR ?? join(repoRoot, 'data')

// 数据库（含自动迁移与迁移前备份）
const opened = openDatabase({ path: join(dataDir, 'meet.db') })
const repos = createRepositories(opened.db)

// 本地主密钥（首次启动生成 data/config/master.key）
const cipher = loadOrCreateCipher(join(dataDir, 'config', 'master.key'))

const app = createApp({ repos, cipher })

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
