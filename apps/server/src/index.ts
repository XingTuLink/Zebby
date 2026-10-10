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
import { ensureDefaults } from './domain.js'
import { RoomHub } from './ws/room-channel.js'
import { InvokeService } from './speech/invoke.js'
import { SummaryService } from './speech/summarize.js'
import { BoundaryAnnouncer } from './speech/boundary.js'
import { DraftService } from './speech/decision.js'
import { RoundCloseTagger } from './speech/close-tag.js'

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

// 默认工作区与本地用户资料
ensureDefaults(repos)

// 重启恢复：进程已死，残留的 streaming 消息一律复位为 aborted
const resetMessages = repos.messages.resetStreamingOnBoot()
if (resetMessages.length > 0) {
  console.log(`[zebby-server] 启动复位 ${resetMessages.length} 条中断消息为 aborted`)
}

const avatarsDir = join(dataDir, 'files', 'avatars')
// 实时枢纽：房间会话注册表 + WS 频道（eventId/事件窗/扇出）
const hub = new RoomHub(repos)
// 发言边界秘书：进出事件合并后由书记席模型出模板播报（无事件/自由模式不调模型）
const announcer = new BoundaryAnnouncer(repos, cipher, hub)
hub.manager.setLifecycleHook((roomId, batch) => {
  void announcer.announce(roomId, batch)
})
// 会议压缩器：三段式摘要版本、阈值自动压缩、房主编辑生效
const summarizer = new SummaryService(repos, cipher, hub)
// 决议起草：客观收尾条件成立后由起草人模型出草案，进入异议窗口
const drafter = new DraftService(repos, cipher, hub)
// 每轮收口后的"无新论点"便宜模型打标（失败不误触）
const closeTagger = new RoundCloseTagger(repos, cipher)
// 发言主链路：分身流式作答、真中止、用量记账、轮次跟踪、客观收尾闸门
const invoker = new InvokeService(repos, cipher, hub, undefined, summarizer, closeTagger, drafter)
const app = createApp({
  repos,
  cipher,
  avatarsDir,
  manager: hub.manager,
  invoker,
  summarizer,
  drafter,
})

// web 构建产物存在时托管入口页、/assets 与前端路由回退
if (existsSync(webDist)) {
  app.get('/', serveStatic({ root: webDist, path: 'index.html' }))
  app.use('/assets/*', serveStatic({ root: webDist }))
  // public/ 下以固定 URL 访问的根级文件（favicon、站点图标等）
  app.get('/favicon.png', serveStatic({ root: webDist, path: 'favicon.png' }))
  app.all('/api/*', (c) =>
    c.json(
      { error: { code: 'not_found', messageKey: 'error.notFound' } },
      404,
    ),
  )
  // 其余路径回退到入口页，交给前端路由
  app.get('*', serveStatic({ root: webDist, path: 'index.html' }))
}

const WS_ROOM_PREFIX = '/ws/room/'

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  fetch(req, srv) {
    const url = new URL(req.url)
    if (req.method === 'GET' && url.pathname.startsWith(WS_ROOM_PREFIX)) {
      const roomId = decodeURIComponent(url.pathname.slice(WS_ROOM_PREFIX.length).split('/')[0] ?? '')
      const upgraded = hub.handleUpgrade(req, srv, roomId)
      if (upgraded === undefined) return undefined
      return upgraded
    }
    return app.fetch(req)
  },
  websocket: hub.handler,
})

console.log(`[zebby-server] listening on http://${HOST}:${server.port}`)
