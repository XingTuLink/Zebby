/**
 * zebby-server 进程入口。
 * Bun 单进程：Hono HTTP 面 + 静态托管 web/dist。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStatic } from 'hono/bun'
import { createRepositories, openDatabase } from '@zebby/db'
import { loadOrCreateCipher } from '@zebby/model-gateway'
import { DEFAULT_SERVER_PORT } from '@zebby/shared'
import { createApp } from './app.js'
import { installFileLogging, requestStats } from './logging.js'
import {
  ensureAuthBootstrap,
  ensureDefaults,
  ensureOrgBootstrap,
} from './domain.js'
import { seedDefaultSkills } from './domain/default-skills.js'
import { ensureDocChunkIndex } from './domain/doc-index.js'
import { TaskScheduler } from './domain/scheduler.js'
import { TaskRunService } from './domain/task-run.js'
import { TaskProposalStore } from './domain/task-proposal.js'
import { EmbeddingService } from './domain/embedding.js'
import { VectorIndexer } from './domain/vector-index.js'
import { WorkspaceEvents } from './domain/workspace-events.js'
import { assertSafeRemovalPath } from './domain/safe-remove.js'
import { RoomHub } from './ws/room-channel.js'
import { McpClientManager } from './mcp/client-manager.js'
import { ToolRunner } from './mcp/tool-runner.js'
import { BuiltinTools } from './tools/builtin.js'
import { probeCapabilities } from './tools/capabilities.js'
import { InvokeService } from './speech/invoke.js'
import { SummaryService } from './speech/summarize.js'
import { BoundaryAnnouncer } from './speech/boundary.js'
import { DraftService } from './speech/decision.js'
import { AiWriteService } from './speech/ai-writer.js'
import { RoundCloseTagger } from './speech/close-tag.js'

/** 默认监听全部网卡以支持局域网邀请链接；ZEBBY_HOST=127.0.0.1 可收回仅本机 */
const HOST = process.env.ZEBBY_HOST ?? '0.0.0.0'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..', '..')
/**
 * 分发包形态（bun build --compile 时经 --define 注入 ZEBBY_COMPILED=1）：
 * 单 exe 与 web/ 同级放置，数据写在 exe 旁 data/，解压即用、不污染源码树。
 * 开发态仍以仓库根为基准。
 */
const isStandalone = process.env.ZEBBY_COMPILED === '1'
const appDir = isStandalone ? dirname(process.execPath) : repoRoot
/**
 * 去掉 Windows 扩展长度路径前缀（\\?\ 或 \\?\UNC\）。
 * 桌面壳经环境变量传入的资源目录可能带该前缀，而迁移库等下游会以正斜杠拼接子路径；
 * 逐字路径不归一化斜杠，混用会 ENOENT，故在入口处统一还原为普通路径。
 */
const plainPath = (p: string): string => {
  if (p.startsWith('\\\\?\\UNC\\')) return `\\\\${p.slice('\\\\?\\UNC\\'.length)}`
  if (p.startsWith('\\\\?\\')) return p.slice(4)
  return p
}
/** 前端产物目录；桌面壳可经 ZEBBY_WEB_DIST 指向自身资源目录 */
const webDist =
  (process.env.ZEBBY_WEB_DIST ? plainPath(process.env.ZEBBY_WEB_DIST) : undefined) ??
  (isStandalone ? join(appDir, 'web', 'dist') : join(repoRoot, 'apps', 'web', 'dist'))
/** 迁移 SQL 目录；桌面壳可经 ZEBBY_MIGRATIONS_DIR 指向自身资源目录，开发态交由 @zebby/db 默认解析 */
const migrationsDir = process.env.ZEBBY_MIGRATIONS_DIR
  ? plainPath(process.env.ZEBBY_MIGRATIONS_DIR)
  : isStandalone
    ? join(appDir, 'migrations')
    : undefined
const dataDir = process.env.ZEBBY_DATA_DIR
  ? plainPath(process.env.ZEBBY_DATA_DIR)
  : join(appDir, 'data')

/** 日志落盘：桌面端打包后没有控制台，console 输出全靠这里留痕 */
installFileLogging(dataDir)

/**
 * 桌面壳以 sidecar 拉起时经 ZEBBY_PARENT_PID 传入壳进程号。
 * 壳被强杀（未走优雅退出）不会回收子进程，这里轮询父进程存活自行了断，避免残留孤儿服务占用端口与数据库。
 */
const parentPid = Number.parseInt(process.env.ZEBBY_PARENT_PID ?? '', 10)
if (Number.isInteger(parentPid) && parentPid > 0) {
  const watchdog = setInterval(() => {
    try {
      process.kill(parentPid, 0)
    } catch {
      clearInterval(watchdog)
      console.log('[zebby-server] 父进程已退出，服务自行终止')
      process.exit(0)
    }
  }, 2000)
  watchdog.unref()
}

const WS_ROOM_PREFIX = '/ws/room/'

main().catch((err) => {
  console.error('[zebby-server] 启动失败：')
  console.error(err)
  // 绿色包由双击启动，失败时若直接退出窗口会一闪而过看不到原因
  if (isStandalone) {
    console.log('')
    console.log('按回车键退出...')
    void new Promise<void>((resolve) => process.stdin.once('data', () => resolve()))
  }
})

async function main() {
  console.log(`[zebby-server] 启动：数据目录 ${dataDir}；前端产物 ${webDist}`)
  // 数据库（含自动迁移与迁移前备份）；分发包的迁移 SQL 随 exe 同级 migrations/ 分发
  const opened = openDatabase({
    path: join(dataDir, 'meet.db'),
    migrationsFolder: migrationsDir,
  })
  const repos = createRepositories(opened.db)

  // 固定端口：ZEBBY_PORT 覆盖 > 管理后台配置 > 默认 45321；不再自动顺延，避免访问地址漂移
  const envPort = Number.parseInt(process.env.ZEBBY_PORT ?? '', 10)
  const port =
    Number.isInteger(envPort) && envPort > 0 && envPort <= 65_535
      ? envPort
      : repos.systemSettings.get('server.port')

  // 本地主密钥（首次启动生成 data/config/master.key）
  const cipher = loadOrCreateCipher(join(dataDir, 'config', 'master.key'))

  /**
   * 管理后台一键生成的自签证书。存在即启用 HTTPS：
   * 手机端录音要求安全上下文，局域网 http 下浏览器不给麦克风。
   * 读不到或损坏时退回 HTTP，不让证书问题挡住服务启动。
   */
  let tlsOption: { cert: Buffer; key: Buffer } | undefined
  try {
    const certPath = join(dataDir, 'config', 'tls', 'cert.pem')
    const keyPath = join(dataDir, 'config', 'tls', 'key.pem')
    /**
     * 有证书就额外开一个 HTTPS 监听（不替换主监听）：
     * 桌面壳与 localhost 继续走 http，局域网设备走 https，
     * 因此桌面窗口不会因为启用证书而打不开。
     * ZEBBY_TLS=0 可手工彻底关闭 HTTPS。
     */
    if (process.env.ZEBBY_TLS !== '0' && existsSync(certPath) && existsSync(keyPath)) {
      tlsOption = { cert: readFileSync(certPath), key: readFileSync(keyPath) }
    }
  } catch (err) {
    console.warn('[zebby-server] 证书读取失败，回退到 HTTP：', (err as Error).message)
  }

  // 默认工作区与本地用户资料
  ensureDefaults(repos)
  // 既有资料接管为账号（无密码管理员，等待首启设置）
  ensureAuthBootstrap(repos)
  // 幂等补齐内置角色（admin / member）
  ensureOrgBootstrap(repos)
  // 只在首次启动播种默认技能；用户删掉后不再回填
  seedDefaultSkills(repos)

  // 重启恢复：进程已死，残留的 streaming 消息一律复位为 aborted
  const resetMessages = repos.messages.resetStreamingOnBoot()
  if (resetMessages.length > 0) {
    console.log(`[zebby-server] 启动复位 ${resetMessages.length} 条中断消息为 aborted`)
  }

  // 工作区检索索引：旧库升级或中途失败时补建缺失的文档切块
  const chunkIndex = ensureDocChunkIndex(repos)
  if (chunkIndex.indexed > 0) {
    console.log(
      `[zebby-server] 文档索引补建 ${chunkIndex.indexed}/${chunkIndex.checked} 篇`,
    )
  }

  // 向量检索：配置了 embedding 时后台补建存量文档向量，不阻塞启动
  const embeddingService = new EmbeddingService(repos, cipher)
  const vectorIndexer = new VectorIndexer(repos, embeddingService)
  for (const workspace of repos.workspaces.list()) vectorIndexer.bootstrap(workspace.id)

  const avatarsDir = join(dataDir, 'files', 'avatars')
  // 房间工作区文档字节根目录：按房间分目录落盘
  const roomFilesDir = join(dataDir, 'files')
  // 实时枢纽：房间会话注册表 + WS 频道（eventId/事件窗/扇出）
  const hub = new RoomHub(repos)
  // 定时任务草案落库但确认前不写任务表：重启后弹窗仍在，取消只改状态
  const taskProposals = new TaskProposalStore(repos)
  hub.setTaskProposals(taskProposals)
  // 发言边界秘书：进出事件合并后由书记席模型出模板播报（无事件/自由模式不调模型）
  const announcer = new BoundaryAnnouncer(repos, cipher, hub)
  hub.manager.setLifecycleHook((roomId, batch) => {
    void announcer.announce(roomId, batch)
  })
  // 会议压缩器：三段式摘要版本、阈值自动压缩、房主编辑生效
  const summarizer = new SummaryService(repos, cipher, hub)
  // 决议起草：客观收尾条件成立后由起草人模型出草案，进入异议窗口
  const drafter = new DraftService(repos, cipher, hub, undefined, embeddingService, roomFilesDir)
  // 每轮收口后的"无新论点"便宜模型打标（失败不误触）
  const closeTagger = new RoundCloseTagger(repos, cipher)
  // MCP 连接池：账号级常驻，房间中止只取消当次调用
  const mcp = new McpClientManager(repos, cipher)
  // 工作区变更合并器：同一房间 300ms 内的多批改动合并成一次广播
  const workspaceEvents = new WorkspaceEvents((roomId, scope) => {
    hub.sinkFor(roomId).emit('workspace.updated', { roomId, scope })
  })
  // 内置工具：工作表读写与受限脚本执行，产物落盘后广播并补建向量索引
  const builtinTools = new BuiltinTools(repos, roomFilesDir, (room) => {
    workspaceEvents.push(room.id, 'all')
    vectorIndexer.enqueue(room.id)
  }, (room, proposal) => {
    // 配置提案只登记不生效：把审批卡实时推给房间
    hub.sinkFor(room.id).emit('config.proposed', { proposal })
  }, (room, draft, messageId, turnId) => {
    // 任务草案只登记不执行：把确认弹窗实时推给房间
    // 同一轮人工发言里多个分身都提议时，只保留第一条（或已处理过的轮次不再弹）
    const proposal = taskProposals.add(draft, messageId, turnId)
    if (proposal) hub.sinkFor(room.id).emit('task.proposed', { proposal })
  }, cipher, join(dataDir, 'logs'))
  // CLI 执行能力探测：后台跑一次，结果注入提示词；ZEBBY_SHELL=0 时跳过
  void probeCapabilities().catch((err) => console.error('[zebby-server] 执行环境探测失败:', err))
  // 发言主链路：分身流式作答、真中止、用量记账、轮次跟踪、客观收尾闸门
  const invoker = new InvokeService(
    repos,
    cipher,
    hub,
    undefined,
    summarizer,
    closeTagger,
    drafter,
    new ToolRunner(repos, mcp, builtinTools),
    embeddingService,
    {
      // 会议讨论模式下分身写的文档直接落盘，落盘后广播并补建向量索引
      filesDir: roomFilesDir,
      onCommitted: (room) => {
        workspaceEvents.push(room.id, 'all')
        vectorIndexer.enqueue(room.id)
      },
    },
  )
  hub.setInvoker(invoker)
  /**
   * 房间定时任务：调度器每分钟扫描到期任务，执行链只调用固定执行人一次，
   * 不进入接龙；运行记录与任务状态经 WS 推给房间。
   */
  const taskRunService = new TaskRunService(repos, invoker, hub, roomFilesDir)
  // 任务工具手动运行入口：一次性执行，不改 cron 与下次排期
  builtinTools.setTaskRunner((task) => {
    void taskRunService
      .run(task, 'manual', null)
      .catch((err) => console.error('[zebby-server] 手动运行定时任务失败:', err))
  })
  const taskScheduler = new TaskScheduler(repos, {
    runner: (task, trigger, scheduledFor) =>
      taskRunService.run(task, trigger, scheduledFor),
    onError: (err, task) =>
      console.error(`[zebby-server] 定时任务执行失败（${task?.id ?? '未知'}）：`, err),
  })
  taskScheduler.start()
  const aiWriter = new AiWriteService(repos, cipher, undefined, embeddingService, roomFilesDir)
  /**
   * HTTPS 监听句柄：证书生成后要能不停机地换掉它，所以放在闭包外。
   * applyTlsRuntime 在监听启动后被赋值，接口调用时一定已经就绪。
   */
  let httpsServer: { stop: (closeActive?: boolean) => Promise<void> | void } | null = null
  let applyTlsRuntime: (() => Promise<{ httpsPort: number | null }>) | null = null
  /** 当前生效的局域网 HTTPS 端口；/api/network 据此生成分享链接 */
  let currentHttpsPort: number | null = null

  /**
   * 恢复出厂设置：先收线所有房间，再清空业务表与工作区文件，最后按启动流程重新播种。
   * 保留 data/config（主密钥与证书）和数据库迁移记录，因此服务无需重启即可回到首次启动状态。
   */
  const factoryReset = async () => {
    for (const workspace of repos.workspaces.list()) {
      for (const room of repos.rooms.listByWorkspace(workspace.id)) {
        hub.manager.closeRoom(room.id)
      }
    }
    // 关外键后按表清空：不必逐一推导级联顺序，也不会被残留引用挡住
    const tables = [
      'workspaces', 'user_profiles', 'room_tasks', 'room_task_runs', 'task_proposals',
      'room_plans', 'plan_steps',
      'room_docs', 'doc_chunks', 'users', 'sessions', 'invite_links',
      'persona_tags', 'tag_votes', 'persona_signal_totals', 'reactions',
      'skills', 'persona_skills', 'file_assets', 'board_items', 'summary_versions',
      'decisions', 'decision_objections', 'cost_records', 'event_logs',
      'config_proposals', 'messages', 'message_refs', 'rooms', 'room_members',
      'departments', 'roles', 'user_roles', 'system_settings', 'model_configs',
      'personas', 'room_write_proposals', 'embedding_configs', 'doc_chunk_vectors',
      'mcp_servers', 'mcp_tools', 'persona_mcp_tools', 'room_evidences',
    ]
    opened.raw.exec('PRAGMA foreign_keys=OFF')
    try {
      opened.raw.exec('BEGIN')
      for (const table of tables) opened.raw.exec(`DELETE FROM "${table}"`)
      opened.raw.exec('COMMIT')
    } catch (err) {
      opened.raw.exec('ROLLBACK')
      throw err
    } finally {
      opened.raw.exec('PRAGMA foreign_keys=ON')
    }
    rmSync(assertSafeRemovalPath(join(dataDir, 'files'), { sandboxRoots: [dataDir] }), {
      recursive: true,
      force: true,
    })
    rmSync(assertSafeRemovalPath(join(dataDir, 'skills'), { sandboxRoots: [dataDir] }), {
      recursive: true,
      force: true,
    })
    mkdirSync(join(dataDir, 'files', 'avatars'), { recursive: true })
    // 与启动时同一套引导：默认工作区、本地资料、无密码管理员、内置角色与默认技能
    ensureDefaults(repos)
    ensureAuthBootstrap(repos)
    ensureOrgBootstrap(repos)
    seedDefaultSkills(repos)
    console.log('[zebby-server] 已恢复出厂设置，回到首次启动状态')
  }

  const app = createApp({
    repos,
    cipher,
    avatarsDir,
    roomFilesDir,
    taskProposals,
    taskRunner: (task) => {
      void taskRunService
        .run(task, 'manual', null)
        .catch((err) => console.error('[zebby-server] 手动运行定时任务失败:', err))
    },
    skillsDir: join(dataDir, 'skills'),
    logsDir: join(dataDir, 'logs'),
    manager: hub.manager,
    kickConnections: (roomId, memberId) => hub.kickMember(roomId, memberId),
    factoryReset,
    invoker,
    summarizer,
    drafter,
    aiWriter,
    mcp,
    embedding: embeddingService,
    vectorIndexer,
    workspaceEvents,
    serverPort: port,
    applyTls: () => (applyTlsRuntime ? applyTlsRuntime() : Promise.resolve({ httpsPort: null })),
    getServerPort: () => actualPort,
    getHttpsPort: () => currentHttpsPort,
  })

  // 退出前关闭 MCP 子进程，避免 stdio server 变成孤儿
  const shutdownMcp = () => {
    void mcp.closeAll().finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdownMcp)
  process.once('SIGTERM', shutdownMcp)

  // web 构建产物存在时托管入口页、/assets 与前端路由回退
  if (existsSync(webDist)) {
    app.get('/', serveStatic({ root: webDist, path: 'index.html' }))
    app.use('/assets/*', serveStatic({ root: webDist }))
    // public/ 下以固定 URL 访问的根级文件（favicon、站点图标等）
    app.get('/favicon.png', serveStatic({ root: webDist, path: 'favicon.png' }))
    // 提示音等根级音频；Hono 的扩展名映射不含 wav，需补一条类型映射
    app.use('/sounds/*', serveStatic({ root: webDist, mimes: { wav: 'audio/wav' } }))
    app.all('/api/*', (c) =>
      c.json(
        { error: { code: 'not_found', messageKey: 'error.notFound' } },
        404,
      ),
    )
    // 其余路径回退到入口页，交给前端路由
    app.get('*', serveStatic({ root: webDist, path: 'index.html' }))
  } else {
    console.warn(`[zebby-server] 未找到前端产物目录：${webDist}（仅 API 可用）`)
  }

  // 配置端口优先；被占用时自动顺延，避免因端口冲突启动不起来
  const actualPort = listenOnPort(port)

  // 桌面壳据此发现实际端口；后台改端口后重启服务即可生效
  const runtimePortFile = join(dataDir, 'runtime-port')
  const tmpPortFile = `${runtimePortFile}.tmp`
  writeFileSync(tmpPortFile, String(actualPort), 'utf8')
  renameSync(tmpPortFile, runtimePortFile)

  const url = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${actualPort}`
  console.log(`[zebby-server] listening on ${url}`)

  /**
   * 运行期心跳：每 5 分钟记一次内存与在途请求。
   * 「聊一会儿就整页加载不出来」多半是进程侧累积（泄漏）或请求卡死，
   * 这两项能把排查范围直接缩小到一侧。
   */
  const heartbeat = setInterval(() => {
    const mem = process.memoryUsage()
    const mb = (bytes: number): string => `${Math.round(bytes / 1_048_576)}MB`
    const stats = requestStats()
    console.log(
      `[zebby-server] 心跳 rss=${mb(mem.rss)} heap=${mb(mem.heapUsed)}/${mb(mem.heapTotal)} 在途请求=${stats.inFlight} 最久=${Math.round(stats.oldestMs / 1000)}s`,
    )
  }, 5 * 60_000)
  heartbeat.unref()

  // 有证书时另开 HTTPS 端口给局域网（桌面窗口仍走上面的 http）
  const httpsPortFile = join(dataDir, 'runtime-port-tls')

  /** 读证书文件；没有或不合法就返回 null */
  function readCert(): { cert: Buffer; key: Buffer } | null {
    try {
      const certPath = join(dataDir, 'config', 'tls', 'cert.pem')
      const keyPath = join(dataDir, 'config', 'tls', 'key.pem')
      if (!existsSync(certPath) || !existsSync(keyPath)) return null
      return { cert: readFileSync(certPath), key: readFileSync(keyPath) }
    } catch {
      return null
    }
  }

  /**
   * 重启 HTTPS 监听（不必重启进程）：生成或删除证书后调用。
   * 主 HTTP 监听始终不动，所以桌面窗口不会断。
   */
  async function applyTls(): Promise<{ httpsPort: number | null }> {
    if (httpsServer) {
      try {
        await httpsServer.stop(true)
      } catch {
        // 已经停了
      }
      httpsServer = null
    }
    const tls = process.env.ZEBBY_TLS === '0' ? null : readCert()
    if (!tls) {
      currentHttpsPort = null
      try {
        unlinkSync(httpsPortFile)
      } catch {
        // 文件本来就不存在
      }
      return { httpsPort: null }
    }
    const started = listenHttpsOnPort(actualPort + 1, tls)
    if (!started) return { httpsPort: null }
    httpsServer = started.server
    currentHttpsPort = started.port
    writeFileSync(httpsPortFile, String(started.port), 'utf8')
    console.log(`[zebby-server] LAN HTTPS on https://<本机IP>:${started.port}`)
    return { httpsPort: started.port }
  }

  applyTlsRuntime = applyTls
  const initialTls = await applyTls()
  if (!initialTls.httpsPort && tlsOption) {
    console.warn('[zebby-server] HTTPS 未能启动，局域网仍可用 http，但手机端无法录音')
  }
  // 绿色包双击启动后自动打开浏览器；开发态前端在 Vite 端口，不开；
  // 被桌面壳以 sidecar 拉起时（ZEBBY_OPEN_BROWSER=0）由壳的 WebView 承载，不开系统浏览器
  if (isStandalone && process.env.ZEBBY_OPEN_BROWSER !== '0') openBrowser(url)

  /**
   * 额外起一个 HTTPS 监听，供局域网设备访问（手机录音要求安全上下文）。
   * 与主 HTTP 监听并存：桌面壳与本机 localhost 走 http，不受影响。
   */
  function listenHttpsOnPort(
    start: number,
    tls: { cert: Buffer; key: Buffer },
  ): { port: number; server: { stop: (closeActive?: boolean) => Promise<void> | void } } | null {
    for (let offset = 0; offset < 20; offset += 1) {
      const p = start + offset
      if (p > 65_535) break
      try {
        const server = Bun.serve({
          hostname: HOST,
          port: p,
          tls,
          fetch(req, srv) {
            const u = new URL(req.url)
            if (req.method === 'GET' && u.pathname.startsWith(WS_ROOM_PREFIX)) {
              const roomId = decodeURIComponent(
                u.pathname.slice(WS_ROOM_PREFIX.length).split('/')[0] ?? '',
              )
              const upgraded = hub.handleUpgrade(req, srv, roomId)
              if (upgraded === undefined) return undefined
              return upgraded
            }
            return app.fetch(req)
          },
          websocket: hub.handler,
        })
        return { port: p, server }
      } catch (err) {
        if (!isPortInUse(err)) {
          console.warn(`[zebby-server] HTTPS 端口 ${p} 监听失败：${(err as Error).message}`)
          return null
        }
      }
    }
    return null
  }

  /**
   * 从起始端口绑定，遇到占用则逐个 +1 继续尝试（最多 20 个）。
   * 返回实际监听端口，供 runtime-port 与启动日志使用。
   */
  function listenOnPort(start: number): number {
    for (let offset = 0; offset < 20; offset += 1) {
      const p = start + offset
      if (p > 65_535) break
      try {
        // 主监听永远走 HTTP：桌面壳用 http://127.0.0.1 连接，切成 TLS 会直接打不开
        Bun.serve({
          hostname: HOST,
          port: p,
          fetch(req, srv) {
            const u = new URL(req.url)
            if (req.method === 'GET' && u.pathname.startsWith(WS_ROOM_PREFIX)) {
              const roomId = decodeURIComponent(
                u.pathname.slice(WS_ROOM_PREFIX.length).split('/')[0] ?? '',
              )
              const upgraded = hub.handleUpgrade(req, srv, roomId)
              if (upgraded === undefined) return undefined
              return upgraded
            }
            return app.fetch(req)
          },
          websocket: hub.handler,
        })
        if (offset > 0) {
          console.warn(
            `[zebby-server] 端口 ${start} 已被占用，自动改用 ${p}；可在管理后台修改服务端口`,
          )
        }
        return p
      } catch (err) {
        if (!isPortInUse(err)) {
          throw new Error(`端口 ${p} 绑定失败：${(err as Error).message}`, { cause: err })
        }
      }
    }
    throw new Error(
      `从 ${start} 起连续 20 个端口均被占用，无法启动。可在管理后台修改服务端口，或设置 ZEBBY_PORT 覆盖。`,
    )
  }
}

/** 判断绑定失败是否仅因端口被占用（其余错误照常抛出） */
function isPortInUse(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code
  if (code === 'EADDRINUSE') return true
  const message = err instanceof Error ? err.message : String(err)
  return /EADDRINUSE|address already in use|in use/i.test(message)
}

/** 调用系统默认浏览器打开地址；各平台命令不同，失败静默 */
function openBrowser(url: string) {
  const command =
    process.platform === 'win32'
      ? ['cmd', '/c', 'start', '', url]
      : process.platform === 'darwin'
        ? ['open', url]
        : ['xdg-open', url]
  try {
    Bun.spawn(command, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  } catch {
    // 桌面环境缺失等情况下静默，地址已打印在控制台
  }
}
