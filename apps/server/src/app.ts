import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import {
  DEFAULT_SERVER_PORT,
  HISTORY_LIMIT_DEFAULT,
  PROTOCOL_VERSION,
  aiWriteRequestSchema,
  avatarAssetSchema,
  boardCreateRequestSchema,
  boardPatchRequestSchema,
  closeCriteriaStateSchema,
  ROOM_USAGE_WINDOW_DEFAULT,
  roomUsageQuerySchema,
  roomUsageResponseSchema,
  decisionListResponseSchema,
  decisionObjectionRequestSchema,
  departmentListResponseSchema,
  embeddingConfigCreateSchema,
  embeddingConfigPatchSchema,
  embeddingProbeResultSchema,
  vectorIndexStatusSchema,
  type WorkspaceScope,
  healthResponseSchema,
  networkInfoResponseSchema,
  historyQuerySchema,
  abortRequestSchema,
  invokeRequestSchema,
  messageCreateSchema,
  messagePinRequestSchema,
  commentCreateSchema,
  MCP_SERVERS_MAX,
  mcpServerSchema,
  mcpServerCreateSchema,
  mcpServerListResponseSchema,
  mcpServerPatchSchema,
  mcpProbeResultSchema,
  MESSAGE_SEARCH_LIMIT_DEFAULT,
  messageSearchQuerySchema,
  personaMcpBindRequestSchema,
  personaMcpBindingsResponseSchema,
  modelConfigCreateSchema,
  modelConfigPatchSchema,
  modelProbeResultSchema,
  defaultInputModalities,
  SECRET_MASK,
  personaCreateSchema,
  personaRefineSchema,
  personaPatchSchema,
  personaSignalsResponseSchema,
  personaSkillBindRequestSchema,
  profileUpdateSchema,
  reactionCreateRequestSchema,
  reactionKindQuerySchema,
  roomCreateSchema,
  roomDocListResponseSchema,
  roomDocPatchRequestSchema,
  roomDocSheetPreviewSchema,
  roomDocTextRequestSchema,
  roomDocUploadResponseSchema,
  type MediaAttachment,
  ROOM_DOC_MAX_BYTES_BINARY,
  ROOM_DOC_MAX_COUNT,
  ROOM_DOC_TITLE_MAX,
  XLSX_MIME,
  roomMemberSeatPatchSchema,
  roomPatchSchema,
  roomPersonaAddSchema,
  roomPasswordVerifySchema,
  roomWorkspaceBindSchema,
  roomDetailDtoSchema,
  explorerCreateRequestSchema,
  explorerMoveRequestSchema,
  explorerTreeResponseSchema,
  explorerMutationResponseSchema,
  explorerTextResponseSchema,
  explorerWriteTextRequestSchema,
  dirListingSchema,
  skillCreateSchema,
  skillImportRequestSchema,
  skillListResponseSchema,
  skillPatchSchema,
  SKILL_BODY_MAX,
  PERSONA_SKILL_MAX,
  SKILL_PACKAGE_MAX_BYTES,
  summaryManualEditRequestSchema,
  tagCreateRequestSchema,
  taskListQuerySchema,
  taskRunHistoryQuerySchema,
  taskRunReviewSchema,
  taskProposalConfirmSchema,
  taskCreateInputSchema,
  taskUpdateInputSchema,
  taskOutputSpecSchema,
  type TaskCreateInput,
  type TaskOutputSpec,
  modelListResultSchema,
  type MessageRef,
} from '@zebby/shared'
import {
  type EmbeddingConfigPatch,
  type McpServerPatch,
  type McpServerRow,
  type McpToolRow,
  type ModelConfigPatch,
  type Repositories,
  type RoomDocRow,
  type RoomRow,
  type RoomTaskRow,
} from '@zebby/db'
import {
  listModels,
  probeConnection,
  probeEmbedding,
  probeSpeech,
  speak,
  speakStream,
  transcribeAudio,
  GatewayError,
  type SecretCipher,
} from '@zebby/model-gateway'
import {
  AUDIO_MAX_BYTES,
  AVATAR_MAX_BYTES,
  CHAT_IMAGE_MAX_BYTES,
  saveAvatarFile,
  saveMediaFile,
  saveRoomDocFile,
  sha256Hex,
  sniffAudio,
  sniffImage,
  sniffVideo,
  VIDEO_MAX_BYTES,
} from './assets.js'
import { DEFAULT_WORKSPACE_ID } from './domain.js'
import { bindDefaultSkillsToPersona } from './domain/default-skills.js'
import { beginRequest, endRequest, createRotatingLog } from './logging.js'
import { createWebLogSink } from './web-log.js'
import { ResponseError, errorEnvelope, mapConstraint, readJson } from './http.js'
import {
  attachSession,
  requireSession,
  requireUserId,
  type AuthVariables,
} from './auth/middleware.js'
import { hashPassword, verifyPassword } from './auth/session.js'
import { registerAuthRoutes } from './routes/auth.js'
import { registerClientLogRoutes } from './routes/client-logs.js'
import { registerInviteRoutes } from './routes/invite.js'
import { registerAdminRoutes } from './routes/admin.js'
import {
  accountOnly,
  filterVisibleRooms,
  hasPermission,
  requireAccountUser,
  requirePermission,
  requireRoomHost,
  requireRoomPermission,
  requireRoomUnlocked,
  requireRoomVisible,
  requireRoomWriter,
  resolveRoomActor,
  visitorRoomScope,
} from './domain/access.js'
import { indexRoomDoc } from './domain/doc-index.js'
import { parseStepDependsOn } from './domain/plan.js'
import { ConfigActionError, applyConfigProposal } from './domain/config-center.js'
import { validateSchedule } from './domain/scheduler.js'
import type { TaskProposalStore } from './domain/task-proposal.js'
import { maxSpeechChars, pickVoice, toSpeechConnection } from './domain/voice.js'
import {
  NotTextDocumentError,
  pickConverter,
  type ConvertedDoc,
} from './domain/doc-parse.js'
import {
  deriveAiWriteTarget,
  persistAiDocument,
  type AiWriteError,
} from './domain/ai-write.js'
import { isAbusiveTag, normalizeTagText, selectTopTags, tagKeyOf } from './domain/signal-rules.js'
import { readXlsx, xlsxPreview } from './domain/xlsx.js'
import { resolveRoomWorkspace, validateProjectDir } from './tools/workspace.js'
import {
  copyWorkspaceEntry,
  createWorkspaceEntry,
  deleteWorkspaceEntry,
  listWorkspaceTree,
  mimeOfFileName,
  moveWorkspaceEntry,
  readWorkspaceText,
  resolveDownloadTarget,
  writeWorkspaceText,
} from './tools/fs/explorer.js'
import { listHostDirectories } from './tools/fs/dir-picker.js'
import { generateSelfSignedCertificate } from './tls.js'
import { X509Certificate } from 'node:crypto'
import { parseSkillMarkdown } from './domain/skill-markdown.js'
import { SkillPackageError, parseSkillPackage, writeSkillPackage } from './domain/skill-package.js'
import { renderRoomMinutesMarkdown } from './export/markdown.js'
import {
  toBoardItemDto,
  toDepartmentDto,
  toEmbeddingConfigDto,
  loadDecisionDto,
  messageSearchSnippet,
  toMessageDto,
  toModelConfigDto,
  toPersonaDto,
  toProfileDto,
  toRoomDto,
  toRoomMemberDto,
  toRoomDocDto,
  toRoomSummaryDto,
  toSkillDto,
  toSummaryVersionDto,
  toTaskDto,
  toTaskRunDto,
  parseRoomSettingsJson,
} from './serializers.js'
import type { RoomSessionManager } from './session/room-session.js'
import { McpRuntimeError, type McpClientManager } from './mcp/client-manager.js'
import { parseArgs, sealSecrets, secretKeys } from './mcp/secrets.js'
import type { InvokeService, InvokeTarget } from './speech/invoke.js'
import type { TaskContextOptions } from './speech/context.js'
import { PersonalityRefiner, RefinerError } from './speech/refine-personality.js'
import { AiWriteService } from './speech/ai-writer.js'
import type { SummaryService } from './speech/summarize.js'
import type { RoomTitleService } from './speech/title.js'
import type { DraftService } from './speech/decision.js'
import { evaluateCloseCriteria } from './speech/close-criteria.js'
import type { EmbeddingService } from './domain/embedding.js'
import type { VectorIndexer } from './domain/vector-index.js'
import type { WorkspaceEvents } from './domain/workspace-events.js'
import { assertSafeRemovalPath } from './domain/safe-remove.js'

export interface AppDeps {
  repos: Repositories
  cipher: SecretCipher
  avatarsDir: string
  /** 房间工作区文档的字节落盘根目录（data/files），服务端按房间分子目录；缺省取头像目录的父级 */
  roomFilesDir?: string
  /** 技能包解包根目录（data/skills）；缺省取文档目录下的 skills */
  skillsDir?: string
  /** 运行日志目录（data/logs）；缺省取文档目录的上一级 logs */
  logsDir?: string
  /** WS 枢纽提供时，房间关闭/变更走会话管理器以联动实时层 */
  manager?: RoomSessionManager
  /** WS 枢纽提供时，移出席位可即时收线对应连接 */
  kickConnections?: (roomId: string, memberId: string) => void
  /** 恢复出厂设置：清库、清文件并重新播种默认数据；缺失时后台接口返回 503 */
  factoryReset?: () => Promise<void> | void
  /** 发言主链路服务；缺失时 invoke 路由返回 503 */
  invoker?: InvokeService
  /** 会议压缩服务；缺失时摘要触发返回 503 */
  summarizer?: SummaryService
  /** 房间自动命名：房间名留空时按首轮对话起名；缺失时不做自动命名 */
  titleService?: RoomTitleService
  /** 决议起草服务；缺失时起草路由返回 503 */
  drafter?: DraftService
  /** 性格优化表达服务；缺省时内部用默认 fetch 构造 */
  refiner?: PersonalityRefiner
  /** AI 写作生成服务；缺省时内部用默认 fetch 构造 */
  aiWriter?: AiWriteService
  /** MCP 连接池；缺失时 MCP 路由与工具调用不可用 */
  mcp?: McpClientManager
  /** 向量检索配置服务；缺失时向量检索配置路由返回 503，检索退回关键词 */
  embedding?: EmbeddingService
  /** 文档向量索引器；缺失时上传/写作后不建向量 */
  vectorIndexer?: VectorIndexer
  /** 工作区变更合并器；缺失时直接广播（精简启动与测试） */
  workspaceEvents?: WorkspaceEvents
  /** 实际监听端口，用于邀请链接基址；缺省取默认 45321 */
  serverPort?: number
  /** 重启 HTTPS 监听（证书生成/删除后调用），不必重启进程 */
  applyTls?: () => Promise<{ httpsPort: number | null }>
  /** 实际监听端口（端口被占用时会顺延，不能拿配置值当实际值） */
  getServerPort?: () => number
  /** 当前局域网 HTTPS 端口；null = 未启用 */
  getHttpsPort?: () => number | null
  /** 待真人确认的定时任务提案；缺失时确认/取消路由返回 503 */
  taskProposals?: TaskProposalStore
  /** 手动运行入口：立即执行一次任务，不改 cron 与下次排期 */
  taskRunner?: (task: RoomTaskRow) => void
}

export type AppType = Hono<{ Variables: AuthVariables }>

/** 免鉴权路径：健康检查、认证入口、邀请链接预览与进场、前端错误上报 */
function isPublicApiPath(path: string): boolean {
  return (
    path === '/api/health' ||
    path === '/api/client-logs' ||
    path.startsWith('/api/auth/') ||
    path.startsWith('/api/invite/')
  )
}

/** 本机可分享的局域网 IPv4：跳过回环与内部接口，邀请链接默认用它而非 127.0.0.1 */
function lanIPv4Addresses(): string[] {
  const found = new Set<string>()
  for (const items of Object.values(networkInterfaces())) {
    for (const item of items ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue
      const [a = 0, b = 0] = item.address.split('.').map(Number)
      // 排除链路本地、CGNAT 与 Clash 等虚拟网卡的 fake-ip 段，避免默认地址不可达
      if (a === 169 && b === 254) continue
      if (a === 198 && (b === 18 || b === 19)) continue
      if (a === 100 && b >= 64 && b <= 127) continue
      found.add(item.address)
    }
  }
  // 家里/公司常见的 192.168 优先，其次 10.x，再是 172.16–31；虚拟网卡排到最后
  const rank = (address: string): number => {
    const [a = 0, b = 0] = address.split('.').map(Number)
    if (a === 192 && b === 168) return 0
    if (a === 10) return 1
    if (a === 172 && b >= 16 && b <= 31) return 2
    return 3
  }
  return [...found].sort((left, right) => rank(left) - rank(right))
}

/**
 * 审批卡结算回执文案：卡片只改库与广播时，时间线里没有任何"结果已生效"的记录，
 * 分身得等真人再开口才感知。回执写成一条系统消息后，分身下一次发言就能看到。
 */
function describeProposalOutcome(
  action: string,
  changesJson: string,
  status: 'confirmed' | 'cancelled' | 'failed',
): string {
  if (status === 'cancelled') {
    return `【审批结果】管理员取消了配置变更（${action}），本次没有任何修改。`
  }
  if (status === 'failed') {
    return `【审批结果】配置变更（${action}）执行失败：目标可能已被删除或参数已变化，本次未生效。`
  }
  let changes: Array<{ field?: unknown; before?: unknown; after?: unknown }> = []
  try {
    const parsed: unknown = JSON.parse(changesJson)
    if (Array.isArray(parsed)) {
      changes = parsed as Array<{ field?: unknown; before?: unknown; after?: unknown }>
    }
  } catch {
    changes = []
  }
  const summary = changes
    .slice(0, 6)
    .filter((c) => typeof c.field === 'string')
    .map((c) => `${String(c.field)}：${String(c.before ?? '')} → ${String(c.after ?? '')}`)
    .join('；')
  return `【审批结果】管理员已确认配置变更（${action}），变更已生效${summary ? `：${summary}` : ''}。`
}

export function createApp({ repos, cipher, avatarsDir, manager, kickConnections, invoker, summarizer, titleService, drafter, refiner, aiWriter, mcp, roomFilesDir, skillsDir, logsDir, embedding, vectorIndexer, workspaceEvents, serverPort, applyTls, getServerPort, getHttpsPort, taskProposals, taskRunner, factoryReset }: AppDeps): AppType {
  const personalityRefiner = refiner ?? new PersonalityRefiner(repos, cipher)
  const aiWriterService = aiWriter ?? new AiWriteService(repos, cipher)
  /** 工作区文档落盘根目录：默认与头像同级的 data/files */
  const docsDir = roomFilesDir ?? dirname(avatarsDir)
  /** 技能包解包根目录：默认与文档目录同级，便于整目录备份 */
  const skillsRoot = skillsDir ?? join(docsDir, 'skills')
  /** 运行日志目录：默认与 data/files 同级的 data/logs */
  const logsRoot = logsDir ?? join(dirname(docsDir), 'logs')
  const app = new Hono<{ Variables: AuthVariables }>()

  /**
   * 把分身 id 列表解析为可发言目标：必须在席、分身存在未归档、绑定配置启用。
   * 任一 id 不满足即 400（@ 点名与手动 invoke 共用同一套校验）。
   */
  const resolveInvokeTargets = (room: RoomRow, personaIds: string[]): InvokeTarget[] => {
    const seats = repos.roomMembers
      .listByRoom(room.id)
      .filter((m) => m.memberKind === 'persona' && m.personaId !== null)
    const targets: InvokeTarget[] = []
    for (const personaId of dedupe(personaIds)) {
      const persona = repos.personas.get(personaId)
      const seat = seats.find((m) => m.personaId === personaId)
      if (!persona || !seat || persona.archivedAt) {
        throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
      }
      const config = persona.modelConfigId ? repos.modelConfigs.get(persona.modelConfigId) : null
      if (!config || !config.enabled) {
        throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
      }
      targets.push({ persona, config })
    }
    return targets
  }

  /**
   * 配置审批卡结算回执：把结果写成一条系统消息进时间线（气泡可见、也进分身上下文），
   * 并在闲聊模式自动让发起人接着说一轮，它就能立刻做下一步（如把新建的分身拉进房间）。
   * 会议模式只留回执不自动发言，避免打乱议程。
   */
  const recordProposalOutcome = (
    room: RoomRow,
    proposal: { personaId: string; action: string; changesJson: string },
    status: 'confirmed' | 'cancelled' | 'failed',
  ): void => {
    let message
    try {
      message = repos.messages.create({
        roomId: room.id,
        senderKind: 'system',
        senderId: null,
        // 发起人已不存在时置空，避免外键报错把回执整条丢掉
        personaId: repos.personas.get(proposal.personaId) ? proposal.personaId : null,
        modelConfigId: null,
        type: 'system',
        status: 'done',
        payloadJson: JSON.stringify({
          type: 'system',
          kind: 'config_receipt',
          text: describeProposalOutcome(proposal.action, proposal.changesJson, status),
        }),
        searchText: null,
      })
    } catch (err) {
      console.error('[zebby-server] 审批回执落库失败:', err)
      return
    }
    manager?.sink(room.id).emit('message.created', { message: toMessageDto(message) })
    if (status !== 'confirmed' || room.mode !== 'free' || !invoker) return
    let target: InvokeTarget | undefined
    try {
      target = resolveInvokeTargets(room, [proposal.personaId])[0]
    } catch {
      // 发起人已被移出房间或配置被停用：只留回执，不再自动发言
      target = undefined
    }
    if (!target) return
    invoker.start(room, [target], 'facilitator_call_on')
  }

  app.onError((err, c) => {
    if (err instanceof ResponseError) {
      return errorEnvelope(c, err.status as ContentfulStatusCode, err.code, err.messageKey)
    }
    console.error('[zebby-server] unhandled:', err)
    return errorEnvelope(c, 500, 'internal_error', 'error.internal')
  })

  /**
   * 请求观测：慢请求、5xx 与抛异常的请求一律留痕。
   * 桌面端出问题的表现是「整页加载不出来」，没有这些行只能猜是哪个端点卡住；
   * 配合心跳里的在途请求数，能区分是请求卡死还是进程内存累积。
   */
  const SLOW_REQUEST_MS = 1500
  app.use('/api/*', async (c, next) => {
    const startedAt = beginRequest()
    try {
      await next()
    } catch (err) {
      const ms = Math.round(performance.now() - startedAt)
      console.error(`[http] 异常 ${c.req.method} ${c.req.path} ${ms}ms`, err)
      throw err
    } finally {
      endRequest(startedAt)
    }
    const ms = Math.round(performance.now() - startedAt)
    const status = c.res.status
    if (status >= 500) {
      console.error(`[http] ${status} ${c.req.method} ${c.req.path} ${ms}ms`)
    } else if (ms >= SLOW_REQUEST_MS) {
      console.warn(`[http] 慢请求 ${ms}ms ${status} ${c.req.method} ${c.req.path}`)
    }
  })

  // 会话解析 + 全站准入闸：必须先于业务路由注册
  app.use('/api/*', attachSession(repos))
  app.use('/api/*', requireSession(isPublicApiPath))
  registerAuthRoutes(app, repos)

  // 前端错误上报：公开端点，写独立 web.log，不混进 server.log
  const webLog = createWebLogSink({
    write: createRotatingLog(join(logsRoot, 'web.log')).write,
  })
  registerClientLogRoutes(app, webLog)

  // 组织级资源仅账号可达（访客会话一律 403）
  app.use('/api/profile', accountOnly())
  app.use('/api/profile/*', accountOnly())
  app.use('/api/model-configs', accountOnly())
  app.use('/api/model-configs/*', accountOnly())
  app.use('/api/embedding-configs', accountOnly())
  app.use('/api/embedding-configs/*', accountOnly())
  app.use('/api/personas', accountOnly())
  app.use('/api/personas/*', accountOnly())
  app.use('/api/skills', accountOnly())
  app.use('/api/skills/*', accountOnly())
  app.use('/api/mcp-servers', accountOnly())
  app.use('/api/mcp-servers/*', accountOnly())
  // 工作区共享资源按权限点分权：模型、分身、技能、外部工具
  app.use('/api/model-configs', requirePermission(repos, 'workspace.models'))
  app.use('/api/model-configs/*', requirePermission(repos, 'workspace.models'))
  app.use('/api/embedding-configs', requirePermission(repos, 'workspace.models'))
  app.use('/api/embedding-configs/*', requirePermission(repos, 'workspace.models'))
  app.use('/api/personas', requirePermission(repos, 'workspace.personas'))
  app.use('/api/personas/*', requirePermission(repos, 'workspace.personas'))
  app.use('/api/skills', requirePermission(repos, 'workspace.skills'))
  app.use('/api/skills/*', requirePermission(repos, 'workspace.skills'))
  app.use('/api/mcp-servers', requirePermission(repos, 'workspace.mcp'))
  app.use('/api/mcp-servers/*', requirePermission(repos, 'workspace.mcp'))
  // 部门简表仅供账号会话（建房归属选择等）
  app.use('/api/departments', accountOnly())
  // 访客会话只能访问自己绑定的房间
  app.use('/api/rooms/:id', visitorRoomScope())
  app.use('/api/rooms/:id/*', visitorRoomScope())
  // 房间存在性与部门可见范围统一闸：不可见一律 404
  app.use('/api/rooms/:id', requireRoomVisible(repos))
  app.use('/api/rooms/:id/*', requireRoomVisible(repos))
  // 房间入口口令闸：账号会话未解锁时 403（验密端点与房主、访客自行豁免）
  app.use('/api/rooms/:id', requireRoomUnlocked(repos))
  app.use('/api/rooms/:id/*', requireRoomUnlocked(repos))

  const requireRoom = (id: string): RoomRow => {
    const room = repos.rooms.get(id)
    if (!room) throw new ResponseError(404, 'not_found', 'error.notFound')
    return room
  }

  const detailMembers = (roomId: string) =>
    repos.roomMembers.listByRoom(roomId).map(toRoomMemberDto)

  registerInviteRoutes(app, repos, requireRoom, manager)
  registerAdminRoutes(app, repos, {
    roomFilesDir: docsDir,
    closeRoom: (roomId) => {
      if (manager) manager.closeRoom(roomId)
    },
    kickConnections,
    factoryReset,
  })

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

  /* ------------------------------- 本人资料 ------------------------------- */

  app.get('/api/profile', (c) => {
    return c.json(toProfileDto(repos.userProfiles.upsert(requireUserId(c))))
  })

  /* ------------------------------- 网络信息 ------------------------------- */

  // 邀请链接需要把基址从 127.0.0.1 换成局域网地址；仅登录账号可读
  app.get('/api/network', (c) => {
    requireUserId(c)
    return c.json(
      networkInfoResponseSchema.parse({
        ipv4: lanIPv4Addresses(),
        // 必须用实际监听端口：配置端口被占用时实际会顺延，用错会让分享链接落到别的实例
        port: getServerPort ? getServerPort() : (serverPort ?? DEFAULT_SERVER_PORT),
        httpsPort: getHttpsPort ? getHttpsPort() : null,
      }),
    )
  })

  app.put('/api/profile', async (c) => {
    const parsed = profileUpdateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    return c.json(toProfileDto(repos.userProfiles.upsert(requireUserId(c), parsed.data)))
  })

  /* ------------------------------- 模型配置 ------------------------------- */

  app.get('/api/model-configs', (c) => {
    // listByWorkspace 已剔除密钥字段；归档行默认不列，按需显式索取
    const includeArchived = c.req.query('includeArchived') === '1'
    return c.json(
      repos.modelConfigs
        .listByWorkspace(DEFAULT_WORKSPACE_ID, { includeArchived })
        .map(toModelConfigDto),
    )
  })

  app.post('/api/model-configs', async (c) => {
    const parsed = modelConfigCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    try {
      // 每种能力的首个配置自动成为该能力的默认；显式指定时以指定值为准
      const makeDefault =
        d.isDefault ?? !repos.modelConfigs.existsInWorkspace(DEFAULT_WORKSPACE_ID, d.kind)
      const { apiKeyEncrypted: _omit, ...safe } = repos.modelConfigs.create({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: d.name,
        kind: d.kind,
        capability: d.capability ? JSON.stringify(d.capability) : null,
        protocol: d.protocol,
        baseUrl: d.baseUrl,
        modelName: d.modelName,
        apiKeyEncrypted: d.apiKey ? cipher.encrypt(d.apiKey) : null,
        keyEncVersion: d.apiKey ? cipher.version : 0,
        priceInputPerMtok: d.priceInputPerMtok,
        priceOutputPerMtok: d.priceOutputPerMtok,
        numCtx: d.numCtx ?? null,
        contextBudget: d.contextBudget ?? null,
        providerPreset: d.providerPreset ?? null,
        inputModalities: JSON.stringify(
          d.inputModalities ?? defaultInputModalities(d.kind),
        ),
        supportsTools: d.supportsTools ?? false,
        supportsReasoning: d.supportsReasoning ?? false,
        enabled: d.enabled,
        isDefault: makeDefault,
      })
      if (makeDefault) {
        const row = repos.modelConfigs.setDefault(DEFAULT_WORKSPACE_ID, safe.id)
        if (row) return c.json(toModelConfigDto(row), 201)
      }
      return c.json(toModelConfigDto(safe), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  /**
   * 用「表单里还没保存的值」做一次连通性探测：
   * 用户改完地址/模型/Key 就能当场验证，不用先保存再退出去点测试。
   * 编辑态未填 Key 时沿用库里已存的密钥。
   */
  app.post('/api/model-configs/probe', async (c) => {
    const body = (await readJson(c)) as {
      id?: unknown
      kind?: unknown
      protocol?: unknown
      baseUrl?: unknown
      modelName?: unknown
      apiKey?: unknown
      capability?: unknown
    }
    const kind =
      body.kind === 'asr' ||
      body.kind === 'tts' ||
      body.kind === 'image' ||
      body.kind === 'video'
        ? body.kind
        : 'llm'
    const protocol = typeof body.protocol === 'string' ? body.protocol : ''
    const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : ''
    const modelName = typeof body.modelName === 'string' ? body.modelName.trim() : ''
    if (!protocol || !baseUrl || !modelName) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }

    let apiKey =
      typeof body.apiKey === 'string' && body.apiKey.length > 0 ? (body.apiKey as string) : null
    if (!apiKey && typeof body.id === 'string') {
      const existing = repos.modelConfigs.get(body.id)
      if (existing?.apiKeyEncrypted) {
        try {
          apiKey = cipher.decrypt(existing.apiKeyEncrypted)
        } catch {
          return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
        }
      }
    }

    // 生成类模型按次计费且耗时不可控：不做真实试呼，避免用户点一次"测试"就扣一次钱
    if (kind === 'image' || kind === 'video') {
      return c.json(
        modelProbeResultSchema.parse({
          ok: true,
          latencyMs: 0,
          detail: '生成类模型不做连通性试呼，保存后可在实际生成时验证',
        }),
      )
    }

    if (kind === 'llm') {
      const result = await probeConnection({ protocol, baseUrl, modelName, apiKey })
      return c.json(modelProbeResultSchema.parse(result))
    }

    const options =
      body.capability && typeof body.capability === 'object'
        ? (body.capability as Record<string, unknown>)
        : null
    const outcome = await probeSpeech({ protocol, baseUrl, modelName, apiKey, options }, kind)
    return c.json(modelProbeResultSchema.parse(outcome))
  })

  /**
   * 拉取供应商模型清单：选中供应商、填好地址与 Key 后，
   * 由服务端去请求 /models（OpenAI 兼容）或 /api/tags（Ollama），避免浏览器跨域。
   */
  app.post('/api/model-configs/probe-models', async (c) => {
    const body = (await readJson(c)) as {
      id?: unknown
      protocol?: unknown
      baseUrl?: unknown
      apiKey?: unknown
    }
    const protocol = typeof body.protocol === 'string' ? body.protocol : ''
    const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : ''
    if (!protocol || !baseUrl) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }

    let apiKey =
      typeof body.apiKey === 'string' && body.apiKey.length > 0 ? (body.apiKey as string) : null
    if (!apiKey && typeof body.id === 'string') {
      const existing = repos.modelConfigs.get(body.id)
      if (existing?.apiKeyEncrypted) {
        try {
          apiKey = cipher.decrypt(existing.apiKeyEncrypted)
        } catch {
          return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
        }
      }
    }

    const result = await listModels({ protocol, baseUrl, apiKey })
    return c.json(modelListResultSchema.parse(result))
  })

  app.patch('/api/model-configs/:id', async (c) => {
    const parsed = modelConfigPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const current = repos.modelConfigs.get(c.req.param('id'))
    if (!current) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    const d = parsed.data
    const patch: ModelConfigPatch = {
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(d.protocol !== undefined ? { protocol: d.protocol } : {}),
      ...(d.baseUrl !== undefined ? { baseUrl: d.baseUrl } : {}),
      ...(d.modelName !== undefined ? { modelName: d.modelName } : {}),
      ...(d.priceInputPerMtok !== undefined ? { priceInputPerMtok: d.priceInputPerMtok } : {}),
      ...(d.priceOutputPerMtok !== undefined ? { priceOutputPerMtok: d.priceOutputPerMtok } : {}),
      ...(d.numCtx !== undefined ? { numCtx: d.numCtx } : {}),
      ...(d.contextBudget !== undefined ? { contextBudget: d.contextBudget } : {}),
      ...(d.capability !== undefined
        ? { capability: d.capability ? JSON.stringify(d.capability) : null }
        : {}),
      ...(d.providerPreset !== undefined ? { providerPreset: d.providerPreset } : {}),
      ...(d.inputModalities !== undefined
        ? { inputModalities: JSON.stringify(d.inputModalities) }
        : {}),
      ...(d.supportsTools !== undefined ? { supportsTools: d.supportsTools } : {}),
      ...(d.supportsReasoning !== undefined
        ? { supportsReasoning: d.supportsReasoning }
        : {}),
      ...(d.enabled !== undefined ? { enabled: d.enabled } : {}),
      // false 只清本行；true 在事务段统一处理（需连带清除其余配置）
      ...(d.isDefault === false ? { isDefault: false } : {}),
    }
    // apiKey：缺省=保持；null/空串=清除；非空=更换并重新加密
    if (d.apiKey !== undefined) {
      if (d.apiKey) {
        patch.apiKeyEncrypted = cipher.encrypt(d.apiKey)
        patch.keyEncVersion = cipher.version
      } else {
        patch.apiKeyEncrypted = null
        patch.keyEncVersion = 0
      }
    }
    try {
      const id = c.req.param('id')
      // 设为默认：同事务清除同工作区其余标记，保证唯一。
      // 目标已归档时忽略该字段（归档配置不能被设为默认，由 setDefault 拒绝）
      if (d.isDefault === true && !current.archivedAt) {
        const row = repos.modelConfigs.setDefault(DEFAULT_WORKSPACE_ID, id)
        if (!row) throw new ResponseError(404, 'not_found', 'error.notFound')
        // setDefault 只翻转默认位；其余字段存在时才再发一次 update
        if (Object.keys(patch).length === 0) return c.json(toModelConfigDto(row))
        return c.json(toModelConfigDto(repos.modelConfigs.update(id, patch)!))
      }
      // 无任何实际字段（如空对象）：不发 update，原样回当前行
      if (Object.keys(patch).length === 0) {
        return c.json(toModelConfigDto(repos.modelConfigs.getSafe(id)!))
      }
      return c.json(toModelConfigDto(repos.modelConfigs.update(id, patch)!))
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.delete('/api/model-configs/:id', (c) => {
    const id = c.req.param('id')
    // 归档不会解除外键：仍有未归档分身绑着它时拒绝，避免活跃分身指向不可用配置
    if (repos.personas.countByModelConfig(id) > 0) {
      return errorEnvelope(c, 409, 'in_use', 'model.configInUse')
    }
    return c.body(null, repos.modelConfigs.archive(id) ? 204 : 404)
  })

  app.post('/api/model-configs/:id/restore', (c) => {
    return c.body(null, repos.modelConfigs.restore(c.req.param('id')) ? 204 : 404)
  })

  // 连通性 + 计费探测
  app.post('/api/model-configs/:id/test', async (c) => {
    const row = repos.modelConfigs.get(c.req.param('id'))
    if (!row) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    let apiKey: string | null = null
    if (row.apiKeyEncrypted) {
      try {
        apiKey = cipher.decrypt(row.apiKeyEncrypted)
      } catch {
        return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
      }
    }
    // 生成类模型按次计费且耗时不可控：不做真实试呼
    if (row.kind === 'image' || row.kind === 'video') {
      return c.json(
        modelProbeResultSchema.parse({
          ok: true,
          latencyMs: 0,
          detail: '生成类模型不做连通性试呼，保存后可在实际生成时验证',
        }),
      )
    }
    // 语音配置不能用 chat 接口探测，必须真的合成/识别一次
    if (row.kind !== 'llm') {
      let conn
      try {
        conn = toSpeechConnection(row, cipher)
      } catch {
        return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
      }
      const outcome = await probeSpeech(conn, row.kind === 'asr' ? 'asr' : 'tts')
      return c.json(modelProbeResultSchema.parse(outcome))
    }
    const result = await probeConnection({
      protocol: row.protocol,
      baseUrl: row.baseUrl,
      modelName: row.modelName,
      apiKey,
      numCtx: row.numCtx,
    })
    return c.json(modelProbeResultSchema.parse(result))
  })

  // 音色试听：用默认 TTS 配置合成一句样例，直接把音频字节返回（不落库）
  app.post('/api/voice-preview', async (c) => {
    requireAccountUser(c)
    let voice = ''
    try {
      const body = (await readJson(c)) as { voice?: unknown }
      voice = typeof body?.voice === 'string' ? body.voice.trim() : ''
    } catch {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    if (!voice) return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')

    const tts = repos.modelConfigs.getDefault(DEFAULT_WORKSPACE_ID, 'tts')
    if (!tts) return errorEnvelope(c, 409, 'tts_not_configured', 'error.badRequest')
    let conn
    try {
      conn = toSpeechConnection(tts, cipher)
    } catch {
      return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
    }
    try {
      const out = await speak(conn, {
        text: '你好，这是当前音色的试听效果。',
        voice,
        format: 'mp3',
      })
      // 直接回原生 Response：Hono 的 c.body 类型不接受二进制体
      return new Response(out.bytes, {
        status: 200,
        headers: { 'content-type': out.mime, 'cache-control': 'no-store' },
      })
    } catch (err) {
      const key = err instanceof GatewayError ? err.errorKey : 'model.upstream_error'
      return errorEnvelope(c, 502, key, 'model.upstream_error')
    }
  })

  /* ----------------------------- 向量检索配置 ----------------------------- */

  const requireEmbedding = (): EmbeddingService => {
    if (!embedding) throw new ResponseError(503, 'embedding_unavailable', 'error.internal')
    return embedding
  }

  app.get('/api/embedding-configs', (c) => {
    return c.json(
      repos.embeddingConfigs.listByWorkspace(DEFAULT_WORKSPACE_ID).map(toEmbeddingConfigDto),
    )
  })

  app.post('/api/embedding-configs', async (c) => {
    const parsed = embeddingConfigCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    try {
      // 先以停用状态落库，再走 setEnabled 停用同工作区其余配置，保证「至多一个启用中」
      const created = repos.embeddingConfigs.create({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: d.name,
        protocol: d.protocol,
        baseUrl: d.baseUrl,
        modelName: d.modelName,
        apiKeyEncrypted: d.apiKey ? cipher.encrypt(d.apiKey) : null,
        keyEncVersion: d.apiKey ? cipher.version : 0,
        dims: 0,
        enabled: false,
      })
      if (d.enabled) {
        repos.embeddingConfigs.setEnabled(DEFAULT_WORKSPACE_ID, created.id)
        // 启用后后台补建全部房间的存量文档向量
        vectorIndexer?.bootstrap(DEFAULT_WORKSPACE_ID)
      }
      return c.json(toEmbeddingConfigDto(repos.embeddingConfigs.getSafe(created.id)!), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.patch('/api/embedding-configs/:id', async (c) => {
    const parsed = embeddingConfigPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const id = c.req.param('id')
    const row = repos.embeddingConfigs.get(id)
    if (!row) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    const d = parsed.data
    const patch: EmbeddingConfigPatch = {
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(d.protocol !== undefined ? { protocol: d.protocol } : {}),
      ...(d.baseUrl !== undefined ? { baseUrl: d.baseUrl } : {}),
      ...(d.modelName !== undefined ? { modelName: d.modelName } : {}),
    }
    // apiKey：缺省=保持；null/空串=清除；非空=更换并重新加密
    if (d.apiKey !== undefined) {
      if (d.apiKey) {
        patch.apiKeyEncrypted = cipher.encrypt(d.apiKey)
        patch.keyEncVersion = cipher.version
      } else {
        patch.apiKeyEncrypted = null
        patch.keyEncVersion = 0
      }
    }
    // 换了模型/端点后旧向量不再可比，重置维度并触发全工作区补建
    const modelChanged =
      (d.protocol !== undefined && d.protocol !== row.protocol) ||
      (d.baseUrl !== undefined && d.baseUrl !== row.baseUrl) ||
      (d.modelName !== undefined && d.modelName !== row.modelName)
    if (modelChanged) patch.dims = 0
    try {
      if (Object.keys(patch).length > 0) repos.embeddingConfigs.update(id, patch)
      if (d.enabled === true) repos.embeddingConfigs.setEnabled(DEFAULT_WORKSPACE_ID, id)
      else if (d.enabled === false) repos.embeddingConfigs.update(id, { enabled: false })
      if (modelChanged) vectorIndexer?.bootstrap(DEFAULT_WORKSPACE_ID)
      return c.json(toEmbeddingConfigDto(repos.embeddingConfigs.getSafe(id)!))
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.delete('/api/embedding-configs/:id', (c) => {
    try {
      return c.body(null, repos.embeddingConfigs.delete(c.req.param('id')) ? 204 : 404)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  // 连通性探测：发一条短文本确认端点可用，成功后顺手回填维度
  app.post('/api/embedding-configs/:id/test', async (c) => {
    const svc = requireEmbedding()
    const row = repos.embeddingConfigs.get(c.req.param('id'))
    if (!row) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    const conn = svc.resolveConnection(row)
    if (!conn) return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
    const result = await probeEmbedding(conn)
    if (result.ok && result.dims && result.dims !== row.dims) {
      repos.embeddingConfigs.update(row.id, { dims: result.dims })
    }
    return c.json(embeddingProbeResultSchema.parse(result))
  })

  /* --------------------------------- 分身 --------------------------------- */

  app.get('/api/personas', (c) => {
    return c.json(repos.personas.list(DEFAULT_WORKSPACE_ID).map(toPersonaDto))
  })

  /** 默认席位角色全局唯一：同一角色只能有一个未归档分身 */
  const assertSeatRoleFree = (
    role: 'facilitator' | 'clerk' | 'draftsperson' | null | undefined,
    selfId?: string,
  ) => {
    if (!role) return
    const holder = repos.personas.findByDefaultSeatRole(DEFAULT_WORKSPACE_ID, role)
    if (holder && holder.id !== selfId) {
      throw new ResponseError(409, 'seat_role_taken', 'persona.seatRoleTaken')
    }
  }

  /**
   * 分身只能绑定对话模型：生图/语音等配置会让发言时的 provider 构造直接失败，
   * 因此在写入前拦截，返回统一错误信封而不是留下一条不可用的分身记录。
   * 不存在的配置不在这里判，沿用外键冲突的 409 语义。
   */
  const assertPersonaModelUsable = (modelConfigId: string) => {
    const config = repos.modelConfigs.get(modelConfigId)
    if (config && config.kind !== 'llm') {
      throw new ResponseError(400, 'invalid_model_kind', 'persona.modelKindInvalid')
    }
  }

  app.post('/api/personas', async (c) => {
    const parsed = personaCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    assertPersonaModelUsable(parsed.data.modelConfigId)
    assertSeatRoleFree(parsed.data.defaultSeatRole)
    try {
      const row = repos.personas.create({ workspaceId: DEFAULT_WORKSPACE_ID, ...parsed.data })
      // 新分身默认带上系统预置技能；用户之后仍可自行增删
      bindDefaultSkillsToPersona(repos, row.id)
      return c.json(toPersonaDto(row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  // 一键议事班底：已有对应默认角色的分身直接复用，缺失的用默认模型补齐
  app.post('/api/personas/meeting-crew', (c) => {
    const crewSpecs = [
      {
        role: 'facilitator' as const,
        name: '主持人',
        personality: '你把控议程与节奏，点名未表态的人，只推进流程，不站队、不替他人下结论。',
      },
      {
        role: 'clerk' as const,
        name: '秘书',
        personality: '你只做客观记录：维护看板与议事摘要，不表达立场，不评价观点对错。',
      },
      {
        role: 'draftsperson' as const,
        name: '起草人',
        personality: '你把讨论忠实整理成决议草案，保留异议与未表态，不擅自替任何人表态。',
      },
    ]
    const missing = crewSpecs.filter(
      (spec) => !repos.personas.findByDefaultSeatRole(DEFAULT_WORKSPACE_ID, spec.role),
    )
    if (missing.length > 0) {
      const enabled = repos.modelConfigs
        .listByWorkspace(DEFAULT_WORKSPACE_ID)
        .filter((m) => m.enabled)
      const preferred = enabled.find((m) => m.isDefault) ?? enabled[0]
      if (!preferred) {
        throw new ResponseError(409, 'model_not_configured', 'rooms.crewNeedModel')
      }
      const activeNames = new Set(
        repos.personas.list(DEFAULT_WORKSPACE_ID).map((p) => p.nameKey),
      )
      for (const spec of missing) {
        let name = spec.name
        for (let i = 2; activeNames.has(name.toLowerCase()); i += 1) name = `${spec.name} ${i}`
        activeNames.add(name.toLowerCase())
        const row = repos.personas.create({
          workspaceId: DEFAULT_WORKSPACE_ID,
          modelConfigId: preferred.id,
          name,
          personality: spec.personality,
          defaultSeatRole: spec.role,
        })
        bindDefaultSkillsToPersona(repos, row.id)
      }
    }
    const crew = crewSpecs
      .map((spec) => repos.personas.findByDefaultSeatRole(DEFAULT_WORKSPACE_ID, spec.role))
      .filter((row): row is NonNullable<typeof row> => row !== null)
    return c.json({ personas: crew.map(toPersonaDto) }, missing.length > 0 ? 201 : 200)
  })

  // 性格优化表达：用所选模型把草稿/名字扩写为完整性格档，不落库、不计房间账
  app.post('/api/personas/refine-personality', async (c) => {
    const parsed = personaRefineSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    try {
      const personality = await personalityRefiner.refine(
        parsed.data.modelConfigId,
        parsed.data.name,
        parsed.data.personality,
      )
      return c.json({ personality })
    } catch (err) {
      if (err instanceof RefinerError) {
        if (err.errorKey === 'model.not_found') {
          throw new ResponseError(404, 'not_found', 'error.notFound')
        }
        if (err.errorKey === 'model.config_disabled') {
          throw new ResponseError(409, 'config_disabled', 'model.configDisabled')
        }
        throw new ResponseError(502, err.errorKey, err.errorKey)
      }
      throw err
    }
  })

  app.patch('/api/personas/:id', async (c) => {
    const parsed = personaPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const existing = repos.personas.get(c.req.param('id'))
    if (!existing) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    if (parsed.data.defaultSeatRole !== undefined) {
      assertSeatRoleFree(parsed.data.defaultSeatRole, existing.id)
    }
    if (parsed.data.modelConfigId !== undefined) {
      assertPersonaModelUsable(parsed.data.modelConfigId)
    }
    try {
      return c.json(toPersonaDto(repos.personas.update(existing.id, parsed.data)!))
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.delete('/api/personas/:id', (c) => {
    // 归档而非物理删除：历史消息外键与花茄累计保留，归档后同名可重建
    return c.body(null, repos.personas.archive(c.req.param('id')) ? 204 : 404)
  })

  /* ----------------------------- 分身信号：花茄/标签 ----------------------------- */

  /** 组装分身名片信号：跨房间花茄累计 + Top5 标签（票数 desc、时间 asc） */
  const personaSignalsPayload = (personaId: string, viewerId: string) => {
    const totalsRow = repos.signals.totalsForPersonas([personaId])[personaId]
    const tags = selectTopTags(
      repos.signals.listActiveTags(personaId, viewerId),
      (t) => ({ votes: t.votes, createdAt: t.tag.createdAt.getTime() }),
    ).map((t) => ({
      id: t.tag.id,
      text: t.tag.tagText,
      votes: t.votes,
      mine: t.mine,
      createdAt: t.tag.createdAt.getTime(),
    }))
    return personaSignalsResponseSchema.parse({
      personaId,
      flowers: totalsRow?.flowers ?? 0,
      tomatoes: totalsRow?.tomatoes ?? 0,
      tags,
    })
  }

  app.get('/api/personas/:id/signals', (c) => {
    if (!repos.personas.get(c.req.param('id'))) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    return c.json(personaSignalsPayload(c.req.param('id'), requireUserId(c)))
  })

  // 贴标签/投票：归一化后攻击描述智力/正确性/人品的标签在创建侧拦截
  app.put('/api/personas/:id/tags', async (c) => {
    const personaId = c.req.param('id')
    if (!repos.personas.get(personaId)) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    const parsed = tagCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const text = normalizeTagText(parsed.data.text)
    if (!text) {
      return errorEnvelope(c, 400, 'tag_empty', 'signals.tagEmpty')
    }
    const key = tagKeyOf(text)
    if (isAbusiveTag(key)) {
      return errorEnvelope(c, 400, 'tag_rejected', 'signals.tagRejected')
    }
    repos.signals.createOrVoteTag(personaId, text, key, requireUserId(c))
    return c.json(personaSignalsPayload(personaId, requireUserId(c)))
  })

  // 撤票；零票标签由仓储软撤销，投票历史保留
  app.delete('/api/personas/:id/tags/:tagId/vote', (c) => {
    const personaId = c.req.param('id')
    if (!repos.personas.get(personaId)) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    const result = repos.signals.removeVote(personaId, c.req.param('tagId'), requireUserId(c))
    if (result === 'tag_not_found') {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    return c.json(personaSignalsPayload(personaId, requireUserId(c)))
  })

  // 房主撤下不当标签（软删除留痕；v0.1 单机即房主）
  app.delete('/api/personas/:id/tags/:tagId', (c) => {
    const personaId = c.req.param('id')
    const revoked = repos.signals.revokeTag(personaId, c.req.param('tagId'), requireUserId(c))
    if (!revoked) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    return c.json(personaSignalsPayload(personaId, requireUserId(c)))
  })

  /* ---------------------------------- 技能 ---------------------------------- */

  /** 分身已绑定的技能：按技能库创建顺序返回，含停用项以便编辑页回显勾选态 */
  const boundSkillsPayload = (personaId: string) => {
    const bound = new Set(repos.skills.listIdsForPersona(personaId))
    return skillListResponseSchema.parse({
      skills: repos.skills
        .list(DEFAULT_WORKSPACE_ID)
        .filter((row) => bound.has(row.id))
        .map(toSkillDto),
    })
  }

  app.get('/api/skills', (c) => {
    // 默认只列未归档；归档区由前端显式请求
    const includeArchived = c.req.query('includeArchived') === '1'
    return c.json(
      skillListResponseSchema.parse({
        skills: repos.skills.list(DEFAULT_WORKSPACE_ID, { includeArchived }).map(toSkillDto),
      }),
    )
  })

  /**
   * 导入时可选「绑定到全部分身」：逐个追加绑定，不动分身原有的其它技能；
   * 已满 PERSONA_SKILL_MAX 的分身跳过，不让一个导入把别人的配额撑爆。
   */
  const bindSkillToAllPersonas = (skillId: string) => {
    for (const persona of repos.personas.list(DEFAULT_WORKSPACE_ID)) {
      if (repos.skills.listIdsForPersona(persona.id).length >= PERSONA_SKILL_MAX) continue
      repos.skills.bind(persona.id, skillId)
    }
  }

  app.post('/api/skills', async (c) => {
    const parsed = skillCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const row = repos.skills.create({ workspaceId: DEFAULT_WORKSPACE_ID, ...parsed.data })
    return c.json(toSkillDto(row), 201)
  })

  app.post('/api/skills/import', async (c) => {
    const parsed = skillImportRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const doc = parseSkillMarkdown(parsed.data)
    if (!doc.name || !doc.body) {
      return errorEnvelope(c, 400, 'skill_import_empty', 'skill.importEmpty')
    }
    if (doc.body.length > SKILL_BODY_MAX) {
      return errorEnvelope(c, 400, 'skill_too_large', 'skill.tooLarge')
    }
    const row = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: doc.name,
      description: doc.description,
      body: doc.body,
      requires: doc.requires,
    })
    if (parsed.data.applyToAllPersonas) bindSkillToAllPersonas(row.id)
    return c.json(toSkillDto(row), 201)
  })

  // 技能包导入：zip 内含 SKILL.md 与可选脚本，解包到 data/skills/<skillId>/
  app.post('/api/skills/import-package', async (c) => {
    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const file = form.get('file')
    if (!(file instanceof File)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    if (file.size > SKILL_PACKAGE_MAX_BYTES) {
      return errorEnvelope(c, 413, 'payload_too_large', 'skill.packageTooLarge')
    }
    const zip = new Uint8Array(await file.arrayBuffer())
    let pkg
    try {
      pkg = parseSkillPackage(zip)
    } catch (err) {
      const key = err instanceof SkillPackageError ? err.messageKey : 'skill.packageInvalid'
      return errorEnvelope(
        c,
        400,
        'skill_package_invalid',
        key,
        err instanceof SkillPackageError ? err.message : undefined,
      )
    }
    const doc = parseSkillMarkdown({ fileName: 'SKILL.md', content: pkg.skillMd })
    if (!doc.name || !doc.body) {
      return errorEnvelope(c, 400, 'skill_import_empty', 'skill.importEmpty')
    }
    if (doc.body.length > SKILL_BODY_MAX) {
      return errorEnvelope(c, 400, 'skill_too_large', 'skill.tooLarge')
    }
    const id = randomUUID()
    const dir = join(skillsRoot, id)
    writeSkillPackage(dir, pkg.entries)
    try {
      const row = repos.skills.create({
        id,
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: doc.name,
        description: doc.description,
        body: doc.body,
        requires: doc.requires,
        packagePath: dir,
        packageHash: pkg.hash,
        packageMeta: JSON.stringify(pkg.meta),
      })
      // 表单字段一律是字符串，'1'/'true' 都按开启处理
      const applyAll = form.get('applyToAllPersonas')
      if (applyAll === '1' || applyAll === 'true') bindSkillToAllPersonas(row.id)
      return c.json(toSkillDto(row), 201)
    } catch (err) {
      // 落库失败时清掉刚解包的目录，避免留下无主文件
      rmSync(assertSafeRemovalPath(dir, { sandboxRoots: [skillsRoot] }), {
        recursive: true,
        force: true,
      })
      throw err
    }
  })

  app.patch('/api/skills/:id', async (c) => {
    const parsed = skillPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const current = repos.skills.get(c.req.param('id'))
    if (!current || current.archivedAt) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    if (current.builtin) {
      return errorEnvelope(c, 403, 'builtin_skill', 'skill.builtinReadonly')
    }
    // 空更新体不写库，直接回当前行
    if (Object.keys(parsed.data).length === 0) return c.json(toSkillDto(current))
    const { requires, ...rest } = parsed.data
    const patch = requires === undefined ? rest : { ...rest, requiresJson: JSON.stringify(requires) }
    return c.json(toSkillDto(repos.skills.update(current.id, patch)!))
  })

  app.delete('/api/skills/:id', (c) => {
    // 归档而非物理删除：分身绑定关系保留，恢复后无需重新勾选
    const row = repos.skills.get(c.req.param('id'))
    if (!row) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    if (row.builtin) {
      return errorEnvelope(c, 403, 'builtin_skill', 'skill.builtinReadonly')
    }
    if (!row.archivedAt) repos.skills.archive(row.id)
    return c.body(null, 204)
  })

  // 从归档恢复：绑定关系在归档时就保留着，恢复后立即重新生效
  app.post('/api/skills/:id/restore', (c) => {
    const row = repos.skills.get(c.req.param('id'))
    if (!row) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    if (row.builtin) {
      return errorEnvelope(c, 403, 'builtin_skill', 'skill.builtinReadonly')
    }
    return c.json(toSkillDto(repos.skills.restore(row.id)!))
  })

  // 永久删除只对已归档技能开放，避免误删仍在使用的技能
  app.delete('/api/skills/:id/permanent', (c) => {
    const row = repos.skills.get(c.req.param('id'))
    if (!row) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    if (row.builtin) {
      return errorEnvelope(c, 403, 'builtin_skill', 'skill.builtinReadonly')
    }
    if (!row.archivedAt) {
      return errorEnvelope(c, 400, 'skill_not_archived', 'skill.notArchived')
    }
    repos.skills.remove(row.id)
    // 技能包解包目录一并清理；只删自己数据根下的路径
    if (row.packagePath && row.packagePath.startsWith(skillsRoot)) {
      rmSync(assertSafeRemovalPath(row.packagePath, { sandboxRoots: [skillsRoot] }), {
        recursive: true,
        force: true,
      })
    }
    return c.body(null, 204)
  })

  app.get('/api/personas/:id/skills', (c) => {
    if (!repos.personas.get(c.req.param('id'))) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    return c.json(boundSkillsPayload(c.req.param('id')))
  })

  // 全覆盖式绑定：请求体即分身的完整技能集合，空数组解除全部绑定
  app.put('/api/personas/:id/skills', async (c) => {
    const personaId = c.req.param('id')
    if (!repos.personas.get(personaId)) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    const parsed = personaSkillBindRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const skillIds = [...new Set(parsed.data.skillIds)]
    const available = new Set(repos.skills.list(DEFAULT_WORKSPACE_ID).map((row) => row.id))
    if (skillIds.some((id) => !available.has(id))) {
      return errorEnvelope(c, 400, 'skill_unavailable', 'skill.unavailable')
    }
    repos.skills.setForPersona(personaId, skillIds)
    return c.json(boundSkillsPayload(personaId))
  })

  /* --------------------------------- 外部工具 -------------------------------- */

  /** 工具缓存行 → DTO；时间统一转毫秒 */
  const mcpToolDto = (tool: McpToolRow) => ({
    name: tool.name,
    description: tool.description,
    inputSchemaJson: tool.inputSchemaJson,
    fetchedAt: tool.fetchedAt.getTime(),
  })

  /** 服务器投影：只给 env / headers 的键名，明文与密文都不出服务端 */
  const mcpServerDto = (server: McpServerRow) =>
    mcpServerSchema.parse({
      id: server.id,
      workspaceId: server.workspaceId,
      name: server.name,
      transport: server.transport,
      command: server.command,
      args: parseArgs(server.argsJson),
      cwd: server.cwd,
      url: server.url,
      envKeys: secretKeys(cipher, server.envEncrypted),
      headerNames: secretKeys(cipher, server.headersEncrypted),
      enabled: server.enabled,
      connectTimeoutMs: server.connectTimeoutMs,
      callTimeoutMs: server.callTimeoutMs,
      lastProbeAt: server.lastProbeAt ? server.lastProbeAt.getTime() : null,
      lastProbeOk: server.lastProbeOk,
      lastProbeErrorKey: server.lastProbeErrorKey,
      tools: repos.mcpServers.listTools(server.id).map(mcpToolDto),
      createdAt: server.createdAt.getTime(),
      updatedAt: server.updatedAt.getTime(),
      archivedAt: server.archivedAt ? server.archivedAt.getTime() : null,
    })

  const boundMcpToolsPayload = (personaId: string) =>
    personaMcpBindingsResponseSchema.parse({
      bindings: repos.mcpServers.listBindings(personaId).map((binding) => ({
        serverId: binding.serverId,
        toolName: binding.toolName,
      })),
    })

  /**
   * 主动拉取一次工具清单并落库：新建服务器与测试连接成功后调用，
   * 避免「测试显示 N 个工具、分身页 0 个、无法勾选」的缓存空窗。
   * 拉取失败只记录探测结果，不阻断调用方主流程。
   */
  const pullToolsCache = async (serverId: string): Promise<McpServerRow | null> => {
    if (!mcp) return repos.mcpServers.get(serverId)
    try {
      await mcp.invalidate(serverId)
      const tools = await mcp.listTools(serverId)
      repos.mcpServers.replaceTools(serverId, tools)
      repos.mcpServers.update(serverId, {
        lastProbeAt: new Date(),
        lastProbeOk: true,
        lastProbeErrorKey: null,
      })
    } catch (err) {
      repos.mcpServers.update(serverId, {
        lastProbeAt: new Date(),
        lastProbeOk: false,
        lastProbeErrorKey: err instanceof McpRuntimeError ? err.errorKey : 'mcp.connectFailed',
      })
    }
    return repos.mcpServers.get(serverId)
  }

  app.get('/api/mcp-servers', (c) =>
    c.json(
      mcpServerListResponseSchema.parse({
        servers: repos.mcpServers.listByWorkspace(DEFAULT_WORKSPACE_ID).map(mcpServerDto),
      }),
    ),
  )

  app.post('/api/mcp-servers', async (c) => {
    const parsed = mcpServerCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (repos.mcpServers.countActive(DEFAULT_WORKSPACE_ID) >= MCP_SERVERS_MAX) {
      return errorEnvelope(c, 409, 'mcp_server_limit', 'mcp.serverLimit')
    }
    const d = parsed.data
    try {
      const row = repos.mcpServers.create({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: d.name,
        nameKey: d.name.trim(),
        transport: d.transport,
        command: d.command ?? null,
        argsJson: JSON.stringify(d.args ?? []),
        cwd: d.cwd ?? null,
        envEncrypted: sealSecrets(cipher, d.env),
        url: d.url ?? null,
        headersEncrypted: sealSecrets(cipher, d.headers),
        enabled: d.enabled ?? true,
        connectTimeoutMs: d.connectTimeoutMs,
        callTimeoutMs: d.callTimeoutMs,
      })
      // 新建即拉一次工具清单并落库：分身页立刻能勾选，不必再手动刷新
      const refreshed = await pullToolsCache(row.id)
      return c.json(mcpServerDto(refreshed ?? row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.patch('/api/mcp-servers/:id', async (c) => {
    const parsed = mcpServerPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const current = repos.mcpServers.get(c.req.param('id'))
    if (!current || current.archivedAt) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    const d = parsed.data
    // 空更新体不写库，直接回当前行
    if (Object.keys(d).length === 0) return c.json(mcpServerDto(current))

    // 合并后的必填字段仍要满足对应传输方式，避免改出半截配置
    const merged = mcpServerCreateSchema.safeParse({
      name: d.name ?? current.name,
      transport: d.transport ?? current.transport,
      command: d.command !== undefined ? d.command : current.command,
      url: d.url !== undefined ? d.url : current.url,
    })
    if (!merged.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', merged.error.issues)
    }

    const patch: McpServerPatch = {}
    if (d.name !== undefined) {
      patch.name = d.name
      patch.nameKey = d.name.trim()
    }
    if (d.transport !== undefined) patch.transport = d.transport
    if (d.command !== undefined) patch.command = d.command
    if (d.args !== undefined) patch.argsJson = JSON.stringify(d.args)
    if (d.cwd !== undefined) patch.cwd = d.cwd
    if (d.env !== undefined) patch.envEncrypted = sealSecrets(cipher, d.env)
    if (d.url !== undefined) patch.url = d.url
    if (d.headers !== undefined) patch.headersEncrypted = sealSecrets(cipher, d.headers)
    if (d.enabled !== undefined) patch.enabled = d.enabled
    if (d.connectTimeoutMs !== undefined) patch.connectTimeoutMs = d.connectTimeoutMs
    if (d.callTimeoutMs !== undefined) patch.callTimeoutMs = d.callTimeoutMs
    try {
      const row = repos.mcpServers.update(current.id, patch)
      // 配置变更后旧连接立即失效，下次调用按新配置重新握手
      await mcp?.invalidate(current.id)
      return c.json(mcpServerDto(row!))
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.delete('/api/mcp-servers/:id', async (c) => {
    const row = repos.mcpServers.get(c.req.param('id'))
    if (!row) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    if (!row.archivedAt) repos.mcpServers.archive(row.id)
    await mcp?.invalidate(row.id)
    return c.body(null, 204)
  })

  // 测试连接：语义失败也返回 200，由 ok / errorKey 区分
  app.post('/api/mcp-servers/:id/test', async (c) => {
    const row = repos.mcpServers.get(c.req.param('id'))
    if (!row || row.archivedAt) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    if (!mcp) return errorEnvelope(c, 503, 'mcp_unavailable', 'mcp.unavailable')
    const outcome = await mcp.probe(row.id)
    repos.mcpServers.update(row.id, {
      lastProbeAt: new Date(),
      lastProbeOk: outcome.ok,
      lastProbeErrorKey: outcome.errorKey,
    })
    // 连接成功就把工具写入缓存：测试结果与分身页可勾选范围保持一致
    if (outcome.ok) repos.mcpServers.replaceTools(row.id, outcome.tools)
    const now = Date.now()
    return c.json(
      mcpProbeResultSchema.parse({
        ok: outcome.ok,
        errorKey: outcome.errorKey,
        latencyMs: outcome.latencyMs,
        toolCount: outcome.tools.length,
        ...(outcome.stderrTail ? { stderrTail: outcome.stderrTail } : {}),
        tools: outcome.tools.map((tool) => ({ ...tool, fetchedAt: now })),
      }),
    )
  })

  // 刷新工具缓存：重新握手拉取 tools/list 后整组替换
  app.post('/api/mcp-servers/:id/refresh-tools', async (c) => {
    const row = repos.mcpServers.get(c.req.param('id'))
    if (!row || row.archivedAt) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    if (!mcp) return errorEnvelope(c, 503, 'mcp_unavailable', 'mcp.unavailable')
    try {
      await mcp.invalidate(row.id)
      const tools = await mcp.listTools(row.id)
      repos.mcpServers.replaceTools(row.id, tools)
      return c.json(mcpServerDto(repos.mcpServers.get(row.id)!))
    } catch (err) {
      if (err instanceof McpRuntimeError) {
        return errorEnvelope(c, 502, 'mcp_unreachable', err.errorKey)
      }
      throw err
    }
  })

  app.get('/api/personas/:id/mcp-tools', (c) => {
    if (!repos.personas.get(c.req.param('id'))) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    return c.json(boundMcpToolsPayload(c.req.param('id')))
  })

  // 全覆盖式绑定：请求体即该分身的完整工具集合，空数组解除全部
  app.put('/api/personas/:id/mcp-tools', async (c) => {
    const personaId = c.req.param('id')
    if (!repos.personas.get(personaId)) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    const parsed = personaMcpBindRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    // 逐条判定：不可用的绑定不静默丢弃，而是连同原因回给前端，
    // 让用户知道哪些没保存、该去启用服务器还是刷新工具。
    const servers = new Map(
      repos.mcpServers
        .listByWorkspace(DEFAULT_WORKSPACE_ID, { includeArchived: true })
        .map((server) => [server.id, server]),
    )
    const toolNames = new Map<string, Set<string>>()
    const namesOf = (serverId: string): Set<string> => {
      let names = toolNames.get(serverId)
      if (!names) {
        names = new Set(repos.mcpServers.listTools(serverId).map((tool) => tool.name))
        toolNames.set(serverId, names)
      }
      return names
    }
    const rejected: Array<{
      serverId: string
      toolName: string
      reason: 'serverNotFound' | 'serverArchived' | 'serverDisabled' | 'toolMissing'
    }> = []
    const valid: Array<{ serverId: string; toolName: string }> = []
    for (const binding of parsed.data.bindings) {
      const server = servers.get(binding.serverId)
      const reason = !server
        ? 'serverNotFound'
        : server.archivedAt !== null
          ? 'serverArchived'
          : !server.enabled
            ? 'serverDisabled'
            : !namesOf(server.id).has(binding.toolName)
              ? 'toolMissing'
              : null
      if (reason) rejected.push({ ...binding, reason })
      else valid.push(binding)
    }
    // 缓存整体为空时，保存无法判断哪些工具还有效；禁止把已有绑定清空
    const hasAnyCachedTool = [...servers.values()].some(
      (server) => server.archivedAt === null && namesOf(server.id).size > 0,
    )
    const existing = repos.mcpServers.listBindings(personaId)
    if (valid.length === 0 && existing.length > 0 && !hasAnyCachedTool) {
      return errorEnvelope(c, 409, 'mcp_cache_empty', 'mcp.bindCacheEmpty')
    }
    repos.mcpServers.setBindings(personaId, valid)
    return c.json(
      personaMcpBindingsResponseSchema.parse({
        bindings: repos.mcpServers.listBindings(personaId).map((binding) => ({
          serverId: binding.serverId,
          toolName: binding.toolName,
        })),
        ...(rejected.length > 0 ? { rejected } : {}),
      }),
    )
  })

  /* --------------------------------- 部门 --------------------------------- */

  app.get('/api/departments', (c) =>
    c.json(
      departmentListResponseSchema.parse({
        departments: repos.departments.list().map(toDepartmentDto),
      }),
    ),
  )

  /* --------------------------------- 房间 --------------------------------- */

  app.get('/api/rooms', (c) => {
    const session = c.get('session')
    if (!session) throw new ResponseError(401, 'unauthorized', 'auth.unauthorized')
    return c.json({
      rooms: filterVisibleRooms(
        repos,
        repos.rooms.listByWorkspace(DEFAULT_WORKSPACE_ID),
        session,
        c.get('user'),
      ).map(toRoomSummaryDto),
    })
  })

  app.post('/api/rooms', requirePermission(repos, 'room.create'), async (c) => {
    const parsed = roomCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data

    // 归属部门必须存在；缺省/null=全组织可见
    if (d.departmentId && !repos.departments.get(d.departmentId)) {
      throw new ResponseError(400, 'department_not_found', 'room.departmentNotFound')
    }

    // 入座分身必须存在且未归档（去重，保持席位顺序）
    const personas = dedupe(d.personaIds).map((id) => {
      const p = repos.personas.get(id)
      if (!p || p.workspaceId !== DEFAULT_WORKSPACE_ID || p.archivedAt) {
        throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
      }
      return p
    })

    // 会议房职能席位：只接受已入座分身，且同一分身最多占一席
    const seatRoles = new Map<string, 'facilitator' | 'clerk' | 'draftsperson'>()
    if (d.mode === 'meeting' && d.seatRoles) {
      for (const [role, pid] of Object.entries(d.seatRoles) as Array<
        ['facilitator' | 'clerk' | 'draftsperson', string | null | undefined]
      >) {
        if (!pid) continue
        if (!personas.some((p) => p.id === pid)) {
          throw new ResponseError(400, 'seat_persona_not_seated', 'room.badRequest')
        }
        if (seatRoles.has(pid)) {
          throw new ResponseError(400, 'seat_persona_conflict', 'room.badRequest')
        }
        seatRoles.set(pid, role)
      }
    }
    // 未显式指派的席位按分身默认角色补齐；显式指派优先，同角色不重复占位
    if (d.mode === 'meeting') {
      const taken = new Set(seatRoles.values())
      for (const p of personas) {
        if (seatRoles.has(p.id) || !p.defaultSeatRole || taken.has(p.defaultSeatRole)) continue
        seatRoles.set(p.id, p.defaultSeatRole)
        taken.add(p.defaultSeatRole)
      }
    }
    const personaSeat = (role: 'facilitator' | 'clerk' | 'draftsperson') =>
      [...seatRoles.entries()].find(([, r]) => r === role)?.[0] ?? null
    const facilitatorPersonaId = personaSeat('facilitator')
    const clerkPersonaId = personaSeat('clerk')
    const draftspersonPersonaId = personaSeat('draftsperson')

    // 未指定上限时回落系统配置的房间默认值（null = 不限）
    const roomDefaults = repos.systemSettings.get('room.defaults')
    const room = repos.rooms.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      title: d.title,
      mode: d.mode,
      enabledClerk: clerkPersonaId !== null,
      enabledFacilitator: facilitatorPersonaId !== null,
      enabledDraftsperson: draftspersonPersonaId !== null,
      facilitatorPersonaId,
      budgetTokens: d.budgetTokens !== undefined ? d.budgetTokens : roomDefaults.budgetTokens,
      budgetCost: d.budgetCost !== undefined ? d.budgetCost : roomDefaults.budgetCost,
      maxRounds: d.maxRounds !== undefined ? d.maxRounds : roomDefaults.maxRounds,
      settingsJson: JSON.stringify(d.settings ?? {}),
      departmentId: d.departmentId ?? null,
      passwordHash: d.password ? await hashPassword(d.password) : null,
      createdBy: requireUserId(c),
    })

    // 单机单用户：本地真人固定在席（真人不发起模型调用，costOwnerRef 以空串占位）
    const profile = repos.userProfiles.upsert(requireUserId(c))
    try {
      repos.roomMembers.create({
        roomId: room.id,
        memberKind: 'human',
        personaId: null,
        userId: requireUserId(c),
        displayName: profile.displayName,
        seatRole: null,
        isTempVisitor: false,
        online: false,
        costOwnerKind: 'config',
        costOwnerRef: '',
      })
      for (const p of personas) {
        repos.roomMembers.create({
          roomId: room.id,
          memberKind: 'persona',
          personaId: p.id,
          userId: null,
          displayName: p.name,
          seatRole: seatRoles.get(p.id) ?? null,
          isTempVisitor: false,
          online: false,
          costOwnerKind: 'config',
          costOwnerRef: p.modelConfigId,
        })
      }
    } catch (err) {
      // 席位写入失败：补偿删除房间（成员/消息外键级联），不留半截空房
      repos.rooms.delete(room.id)
      throw mapConstraint(err)
    }

    return c.json(
      { room: toRoomDto(room), members: detailMembers(room.id) },
      201,
    )
  })

  app.get('/api/rooms/:id', (c) => {
    const room = requireRoom(c.req.param('id'))
    return c.json({ room: toRoomDto(room), members: detailMembers(room.id) })
  })

  // 房间入口口令校验：通过后在当前账号会话上记解锁；访客凭邀请链接进场不经此路
  app.post('/api/rooms/:id/password/verify', async (c) => {
    const session = c.get('session')
    if (!session) throw new ResponseError(401, 'unauthorized', 'auth.unauthorized')
    if (session.kind !== 'account') throw new ResponseError(403, 'forbidden', 'auth.forbidden')
    const room = requireRoom(c.req.param('id'))
    const parsed = roomPasswordVerifySchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (room.passwordHash) {
      if (!(await verifyPassword(parsed.data.password, room.passwordHash))) {
        throw new ResponseError(403, 'password_invalid', 'room.passwordInvalid')
      }
      repos.sessions.unlockRoom(session.id, room.id)
    }
    return c.json(
      roomDetailDtoSchema.parse({ room: toRoomDto(room), members: detailMembers(room.id) }),
    )
  })

  app.patch('/api/rooms/:id', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    const parsed = roomPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data

    if (d.status === 'closed') {
      if (room.status !== 'open') {
        throw new ResponseError(409, 'room_not_open', 'room.notOpen')
      }
      // 走会话管理器：进行中的 invoke 被真中止，并向在连客户端广播关闭
      if (manager) manager.closeRoom(room.id)
      else repos.rooms.setStatus(room.id, 'closed')
      return c.json({
        room: toRoomDto(repos.rooms.get(room.id)!),
        members: detailMembers(room.id),
      })
    }

    // settings 口袋按键浅合并（显式 null 也生效），其余字段直写
    const settingsJson =
      d.settings !== undefined
        ? JSON.stringify({ ...safeSettingsJson(room.settingsJson), ...d.settings })
        : undefined
    // 口令三态：缺省保持、null 清除、非空更换；改/清后既有解锁记录立即失效
    if (d.password !== undefined) repos.sessions.clearRoomUnlocks(room.id)
    const passwordPatch =
      d.password === undefined
        ? {}
        : { passwordHash: d.password === null ? null : await hashPassword(d.password) }
    const updated = repos.rooms.patch(room.id, {
      ...(d.title !== undefined ? { title: d.title } : {}),
      ...(d.budgetTokens !== undefined ? { budgetTokens: d.budgetTokens } : {}),
      ...(d.budgetCost !== undefined ? { budgetCost: d.budgetCost } : {}),
      ...(d.maxRounds !== undefined ? { maxRounds: d.maxRounds } : {}),
      ...(settingsJson !== undefined ? { settingsJson } : {}),
      ...passwordPatch,
    })!
    manager?.broadcastRoomUpdated(room.id)
    return c.json({ room: toRoomDto(updated), members: detailMembers(room.id) })
  })

  // 绑定已有项目目录：realpath 规范化后落库并开启 shell；解绑只清路径，不删目录与文件
  app.post('/api/rooms/:id/workspace/bind', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    if (process.env.ZEBBY_SHELL === '0') throw new ResponseError(403, 'shell_disabled', 'auth.forbidden')
    const parsed = roomWorkspaceBindSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const checked = validateProjectDir(parsed.data.path)
    if (!checked.ok) {
      return errorEnvelope(c, 400, 'workspace_invalid', 'error.badRequest', [
        { path: ['path'], message: checked.error },
      ])
    }
    const settings = safeSettingsJson(room.settingsJson)
    const currentShell =
      settings.shell && typeof settings.shell === 'object'
        ? (settings.shell as Record<string, unknown>)
        : {}
    const updated = repos.rooms.patch(room.id, {
      settingsJson: JSON.stringify({
        ...settings,
        shell: { ...currentShell, enabled: true, workspacePath: checked.path },
      }),
    })!
    manager?.broadcastRoomUpdated(room.id)
    return c.json({ room: toRoomDto(updated), members: detailMembers(room.id) })
  })

  app.delete('/api/rooms/:id/workspace/bind', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    const settings = safeSettingsJson(room.settingsJson)
    if (settings.shell && typeof settings.shell === 'object') {
      const { workspacePath: _removed, ...rest } = settings.shell as Record<string, unknown>
      repos.rooms.patch(room.id, {
        settingsJson: JSON.stringify({ ...settings, shell: rest }),
      })
      manager?.broadcastRoomUpdated(room.id)
    }
    const updated = repos.rooms.get(room.id)!
    return c.json({ room: toRoomDto(updated), members: detailMembers(room.id) })
  })

  // 会议房职能席位调整：仅分身在席成员可被指派；同房同席唯一，改派自动卸任前任
  app.patch('/api/rooms/:id/members/:memberId', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    if (room.mode !== 'meeting') {
      throw new ResponseError(409, 'not_meeting_room', 'error.badRequest')
    }
    const member = repos.roomMembers.get(c.req.param('memberId'))
    if (!member || member.roomId !== room.id || member.leftAt) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    if (member.memberKind !== 'persona') {
      throw new ResponseError(400, 'human_seat_unsupported', 'error.badRequest')
    }
    const parsed = roomMemberSeatPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const updated = repos.roomMembers.assignSeatRole(room.id, member.id, parsed.data.seatRole)
    // 房间职能开关与主持人指针随席位同步（其余链路以成员 seatRole 为准）
    const members = repos.roomMembers.listByRoom(room.id)
    repos.rooms.patch(room.id, {
      enabledFacilitator: members.some((m) => m.seatRole === 'facilitator'),
      enabledClerk: members.some((m) => m.seatRole === 'clerk'),
      enabledDraftsperson: members.some((m) => m.seatRole === 'draftsperson'),
      facilitatorPersonaId:
        members.find((m) => m.seatRole === 'facilitator')?.personaId ?? null,
    })
    manager?.broadcastRoomUpdated(room.id)
    return c.json({ member: toRoomMemberDto(updated!) })
  })

  // 建房后邀请分身入席：仅房主；已在席或已归档统一拦下，职能席位随后在席位面板指派
  app.post('/api/rooms/:id/personas', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    const parsed = roomPersonaAddSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const persona = repos.personas.get(parsed.data.personaId)
    if (!persona || persona.workspaceId !== DEFAULT_WORKSPACE_ID || persona.archivedAt) {
      throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
    }
    if (repos.roomMembers.findActiveByPersona(room.id, persona.id)) {
      throw new ResponseError(409, 'persona_already_seated', 'room.personaAlreadySeated')
    }
    try {
      repos.roomMembers.create({
        roomId: room.id,
        memberKind: 'persona',
        personaId: persona.id,
        userId: null,
        displayName: persona.name,
        seatRole: null,
        isTempVisitor: false,
        online: false,
        costOwnerKind: 'config',
        costOwnerRef: persona.modelConfigId,
      })
    } catch (err) {
      throw mapConstraint(err)
    }
    manager?.broadcastMembers(room.id)
    return c.json({ members: detailMembers(room.id) }, 201)
  })

  // 移出席位：仅房主；真人与分身均可移出，房主本人不可被移出
  app.delete('/api/rooms/:id/members/:memberId', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    const member = repos.roomMembers.get(c.req.param('memberId'))
    if (!member || member.roomId !== room.id || member.leftAt) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    if (member.userId !== null && member.userId === room.createdBy) {
      throw new ResponseError(400, 'cannot_kick_host', 'error.badRequest')
    }
    repos.roomMembers.leave(member.id)
    if (member.memberKind === 'human') {
      // 访客会话与席位绑定：撤销后原 token 不能重连；账号会话不在此列
      repos.sessions.revokeAllByMember(member.id)
      kickConnections?.(room.id, member.id)
    } else {
      // 分身退席：中止它进行中的发言，并同步职能开关与主持人指针，避免留下空席位
      if (member.personaId) manager?.get(room.id)?.abortPersona(member.personaId)
      const members = repos.roomMembers.listByRoom(room.id)
      repos.rooms.patch(room.id, {
        enabledFacilitator: members.some((m) => m.seatRole === 'facilitator'),
        enabledClerk: members.some((m) => m.seatRole === 'clerk'),
        enabledDraftsperson: members.some((m) => m.seatRole === 'draftsperson'),
        facilitatorPersonaId:
          members.find((m) => m.seatRole === 'facilitator')?.personaId ?? null,
      })
      manager?.broadcastRoomUpdated(room.id)
    }
    manager?.broadcastMembers(room.id)
    return c.json({ members: detailMembers(room.id) })
  })

  app.get('/api/rooms/:id/messages', (c) => {
    const room = requireRoom(c.req.param('id'))
    const parsed = historyQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const limit = parsed.data.limit ?? HISTORY_LIMIT_DEFAULT
    const rows = parsed.data.before
      ? repos.messages.listBefore(room.id, parsed.data.before, limit)
      : repos.messages.listLatest(room.id, limit)
    return c.json({
      messages: rows.map(toMessageDto),
      nextBefore: rows.length === limit ? (rows[0]?.id ?? null) : null,
    })
  })

  // 房间当前计划：群聊计划（不含定时任务）的最新一版，供计划面板与排查回看
  app.get('/api/rooms/:id/plans/latest', (c) => {
    const room = requireRoom(c.req.param('id'))
    const plan = repos.plans.latestChatByRoom(room.id)
    if (!plan) return c.json({ plan: null })
    const steps = repos.plans.listSteps(plan.id)
    return c.json({
      plan: {
        planId: plan.id,
        roomId: plan.roomId,
        goal: plan.goal,
        revision: plan.revision,
        status: plan.status,
        ...(plan.reason ? { reason: plan.reason } : {}),
        createdAt: plan.createdAt.getTime(),
        ...(plan.finishedAt ? { finishedAt: plan.finishedAt.getTime() } : {}),
        steps: steps.map((step) => {
          const dependsOn = parseStepDependsOn(step.dependsOn)
          return {
            ordinal: step.ordinal,
            title: step.title,
            instruction: step.instruction,
            status: step.status,
            ...(step.outputSummary ? { outputSummary: step.outputSummary } : {}),
            ...(step.error ? { error: step.error } : {}),
            ...(step.assigneeName ? { assignee: step.assigneeName } : {}),
            ...(step.assigneeFallback ? { assigneeFallback: true } : {}),
            ...(dependsOn ? { dependsOn } : {}),
            ...(step.startedAt ? { startedAt: step.startedAt.getTime() } : {}),
            ...(step.finishedAt ? { finishedAt: step.finishedAt.getTime() } : {}),
          }
        }),
      },
    })
  })

  /** 创建房间定时任务：手动创建与草案确认共用同一套校验 */
  const createRoomTask = (room: RoomRow, config: TaskCreateInput, actorId: string) => {
    const schedule = validateSchedule(config.cronExpr, config.timezone)
    if (!schedule.ok) {
      throw new ResponseError(409, 'task_schedule_invalid', 'task.scheduleInvalid')
    }
    // 执行人与审阅人复用 @ 点名校验：必须在席、未归档、配置启用
    resolveInvokeTargets(room, [config.executorPersonaId])
    const reviewerId = config.reviewMode === 'persona' ? config.reviewerPersonaId : null
    if (config.reviewMode === 'persona' && !reviewerId) {
      throw new ResponseError(409, 'task_reviewer_required', 'task.reviewerRequired')
    }
    if (reviewerId) resolveInvokeTargets(room, [reviewerId])
    return repos.roomTasks.create({
      roomId: room.id,
      name: config.name,
      description: config.description,
      cronExpr: config.cronExpr,
      timezone: config.timezone,
      executorPersonaId: config.executorPersonaId,
      reviewMode: config.reviewMode,
      reviewerPersonaId: reviewerId,
      catchUp: config.catchUp,
      outputSpecJson: JSON.stringify(config.outputSpec),
      enabled: true,
      nextRunAt: schedule.nextRunAt,
      createdByUserId: actorId,
    })
  }

  // 房间任务列表：面板与创建确认弹窗共用；默认含停用任务
  app.get('/api/rooms/:id/tasks', (c) => {
    const room = requireRoom(c.req.param('id'))
    const parsed = taskListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const includeDisabled = parsed.data.includeDisabled ?? true
    return c.json({
      tasks: repos.roomTasks.listByRoom(room.id, includeDisabled).map(toTaskDto),
    })
  })

  // 手动创建定时任务：面板直接填写配置，校验与草案确认一致
  app.post('/api/rooms/:id/tasks', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const actor = requireRoomPermission(repos, room, c, 'admin.settings')
    const parsed = taskCreateInputSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const task = createRoomTask(room, parsed.data, actor.id)
    manager?.sink(room.id).emit('task:changed', { task: toTaskDto(task) })
    return c.json({ task: toTaskDto(task) })
  })

  // 单任务运行历史：按插入序倒序分页，before 为上一页最后一条运行 id
  app.get('/api/rooms/:id/tasks/:taskId/runs', (c) => {
    const room = requireRoom(c.req.param('id'))
    const task = repos.roomTasks.get(c.req.param('taskId'))
    if (!task || task.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    const parsed = taskRunHistoryQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const limit = parsed.data.limit ?? 20
    const rows = repos.roomTaskRuns.listByTaskPage(task.id, parsed.data.before ?? null, limit)
    return c.json({
      runs: rows.map(toTaskRunDto),
      nextBefore: rows.length === limit ? (rows[rows.length - 1]?.id ?? null) : null,
    })
  })

  /** 面板直接改任务：启停/改计划等永久变更走这里，权限与工具侧一致 */
  app.patch('/api/rooms/:id/tasks/:taskId', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomPermission(repos, room, c, 'admin.settings')
    const task = repos.roomTasks.get(c.req.param('taskId'))
    if (!task || task.roomId !== room.id) {
      throw new ResponseError(404, 'task_not_found', 'task.notFound')
    }
    const parsed = taskUpdateInputSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const changes = parsed.data
    const cronExpr = changes.cronExpr ?? task.cronExpr
    const timezone = changes.timezone ?? task.timezone
    const enabled = changes.enabled ?? task.enabled
    const schedule = validateSchedule(cronExpr, timezone)
    if (!schedule.ok) {
      throw new ResponseError(409, 'task_schedule_invalid', 'task.scheduleInvalid')
    }
    let nextRunAt = task.nextRunAt
    if (
      changes.cronExpr !== undefined ||
      changes.timezone !== undefined ||
      changes.enabled !== undefined
    ) {
      nextRunAt = enabled ? schedule.nextRunAt : null
    }
    if (changes.executorPersonaId !== undefined) {
      resolveInvokeTargets(room, [changes.executorPersonaId])
    }
    const reviewMode = changes.reviewMode ?? task.reviewMode
    const reviewerId =
      changes.reviewerPersonaId !== undefined
        ? changes.reviewerPersonaId
        : reviewMode === 'persona'
          ? task.reviewerPersonaId
          : null
    if (reviewMode === 'persona') {
      if (!reviewerId) {
        throw new ResponseError(409, 'task_reviewer_required', 'task.reviewerRequired')
      }
      resolveInvokeTargets(room, [reviewerId])
    }
    const updated = repos.roomTasks.patch(task.id, {
      name: changes.name,
      description: changes.description,
      cronExpr: changes.cronExpr,
      timezone: changes.timezone,
      executorPersonaId: changes.executorPersonaId,
      reviewMode,
      reviewerPersonaId: reviewMode === 'persona' ? reviewerId : null,
      catchUp: changes.catchUp,
      outputSpecJson:
        changes.outputSpec !== undefined ? JSON.stringify(changes.outputSpec) : undefined,
      enabled: changes.enabled,
      nextRunAt,
    })
    if (!updated) throw new ResponseError(404, 'task_not_found', 'task.notFound')
    manager?.sink(room.id).emit('task:changed', { task: toTaskDto(updated) })
    return c.json({ task: toTaskDto(updated) })
  })

  /** 面板手动运行一次：只触发执行，不改 cron 与下次排期 */
  app.post('/api/rooms/:id/tasks/:taskId/run', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomPermission(repos, room, c, 'admin.settings')
    const task = repos.roomTasks.get(c.req.param('taskId'))
    if (!task || task.roomId !== room.id) {
      throw new ResponseError(404, 'task_not_found', 'task.notFound')
    }
    if (!task.enabled) {
      throw new ResponseError(409, 'task_disabled', 'task.card.disabled')
    }
    if (!taskRunner) {
      throw new ResponseError(503, 'task_runner_unavailable', 'error.internal')
    }
    taskRunner(task)
    return c.json({ taskId: task.id, accepted: true as const }, 202)
  })

  /** 房主结算待审运行：通过转成功、驳回转失败，并同步运行记录、任务卡与面板 */
  app.post('/api/rooms/:id/task-runs/:runId/review', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomPermission(repos, room, c, 'admin.settings')
    const run = repos.roomTaskRuns.get(c.req.param('runId'))
    if (!run || run.roomId !== room.id) {
      throw new ResponseError(404, 'task_run_not_found', 'task.runNotFound')
    }
    const parsed = taskRunReviewSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (run.status !== 'needs_review') {
      throw new ResponseError(409, 'task_run_not_reviewable', 'task.reviewNotPending')
    }
    const now = new Date()
    const status = parsed.data.decision === 'approve' ? 'succeeded' : 'failed'
    const updated = repos.roomTaskRuns.patch(run.id, {
      status,
      ...(status === 'failed' ? { error: 'rejected-by-owner' } : {}),
      finishedAt: now,
    })
    if (!updated) throw new ResponseError(404, 'task_run_not_found', 'task.runNotFound')
    repos.roomTasks.recordLastRun(run.taskId, status, now)
    // 时间线卡片是落库载荷，状态变了要同步改载荷，否则刷新后仍显示待审
    if (run.messageId) {
      const card = repos.messages.get(run.messageId)
      if (card) {
        try {
          const payload = JSON.parse(card.payloadJson) as Record<string, unknown>
          const row = repos.messages.finish(card.id, {
            payloadJson: JSON.stringify({ ...payload, status }),
          })
          if (row) {
            manager?.sink(room.id).emit('message.updated', { message: toMessageDto(row) })
          }
        } catch {
          // 卡片载荷损坏时只结算运行记录，不影响刷新
        }
      }
    }
    manager?.sink(room.id).emit('task-run:changed', { run: toTaskRunDto(updated) })
    const task = repos.roomTasks.get(run.taskId)
    if (task) manager?.sink(room.id).emit('task:changed', { task: toTaskDto(task) })
    return c.json({ run: toTaskRunDto(updated) })
  })

  /** 读任务既有产出要求；坏 JSON 或结构不符时退回空要求 */
  const parseOutputSpecJson = (raw: string | undefined): TaskOutputSpec => {
    if (!raw) return {}
    try {
      const parsed = taskOutputSpecSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : {}
    } catch {
      return {}
    }
  }

  /** 任务提案的权限闸：房主或持 admin.settings 的账号，与工具侧一致 */
  const requireTaskProposal = (room: RoomRow, c: Context) => {
    if (!taskProposals) {
      throw new ResponseError(503, 'task_proposal_unavailable', 'task.proposalUnavailable')
    }
    requireRoomPermission(repos, room, c, 'admin.settings')
    return taskProposals
  }

  /**
   * 确认任务提案：create 建新任务，update 按变更集合并；确认前不落库。
   * 执行人与审阅人必须在席且配置启用，cron 需再次通过调度护栏。
   */
  app.post('/api/rooms/:id/task-proposals/:proposalId/confirm', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const store = requireTaskProposal(room, c)
    const actor = requireRoomPermission(repos, room, c, 'admin.settings')
    const proposal = store.get(c.req.param('proposalId'))
    if (!proposal || proposal.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    const parsed = taskProposalConfirmSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (parsed.data.op !== proposal.draft.op) {
      throw new ResponseError(409, 'task_proposal_mismatch', 'task.proposalMismatch')
    }

    let task
    if (parsed.data.op === 'create') {
      task = createRoomTask(room, parsed.data.config, actor.id)
    } else {
      const changes = parsed.data.changes
      const draft = proposal.draft
      if (draft.op !== 'update') throw new ResponseError(409, 'task_proposal_mismatch', 'task.proposalMismatch')
      const existing = repos.roomTasks.get(draft.taskId)
      if (!existing || existing.roomId !== room.id) {
        throw new ResponseError(404, 'task_not_found', 'task.notFound')
      }
      const cronExpr = changes.cronExpr ?? existing.cronExpr
      const timezone = changes.timezone ?? existing.timezone
      const enabled = changes.enabled ?? existing.enabled
      const schedule = validateSchedule(cronExpr, timezone)
      if (!schedule.ok) {
        throw new ResponseError(409, 'task_schedule_invalid', 'task.scheduleInvalid')
      }
      let nextRunAt = existing.nextRunAt
      if (
        changes.cronExpr !== undefined ||
        changes.timezone !== undefined ||
        changes.enabled !== undefined
      ) {
        nextRunAt = enabled ? schedule.nextRunAt : null
      }
      if (changes.executorPersonaId !== undefined) {
        resolveInvokeTargets(room, [changes.executorPersonaId])
      }
      const reviewMode = changes.reviewMode ?? existing.reviewMode
      const reviewerId =
        changes.reviewerPersonaId !== undefined
          ? changes.reviewerPersonaId
          : reviewMode === 'persona'
            ? existing.reviewerPersonaId
            : null
      if (reviewMode === 'persona') {
        if (!reviewerId) {
          throw new ResponseError(409, 'task_reviewer_required', 'task.reviewerRequired')
        }
        resolveInvokeTargets(room, [reviewerId])
      }
      task = repos.roomTasks.patch(existing.id, {
        name: changes.name,
        description: changes.description,
        cronExpr: changes.cronExpr,
        timezone: changes.timezone,
        executorPersonaId: changes.executorPersonaId,
        reviewMode,
        reviewerPersonaId: reviewMode === 'persona' ? reviewerId : null,
        catchUp: changes.catchUp,
        outputSpecJson:
          changes.outputSpec !== undefined ? JSON.stringify(changes.outputSpec) : undefined,
        enabled: changes.enabled,
        nextRunAt,
      })
      if (!task) throw new ResponseError(404, 'task_not_found', 'task.notFound')
    }

    store.resolve(proposal.id, 'confirmed', actor.id)
    if (task) manager?.sink(room.id).emit('task:changed', { task: toTaskDto(task) })
    manager?.sink(room.id).emit('task.resolved', {
      proposalId: proposal.id,
      status: 'confirmed',
    })
    return c.json({ proposalId: proposal.id, status: 'confirmed' as const })
  })

  /** 取消任务提案：只置为已取消，不产生任何任务记录 */
  app.post('/api/rooms/:id/task-proposals/:proposalId/cancel', (c) => {
    const room = requireRoom(c.req.param('id'))
    const store = requireTaskProposal(room, c)
    const proposal = store.get(c.req.param('proposalId'))
    if (!proposal || proposal.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    store.resolve(proposal.id, 'cancelled')
    manager?.sink(room.id).emit('task.resolved', {
      proposalId: proposal.id,
      status: 'cancelled',
    })
    return c.body(null, 204)
  })

  /**
   * 让执行人分身提议审阅人：静默调用一次，只返回建议文本。
   * 候选取本房间在席可用分身（排除执行人本身）。
   */
  app.post('/api/rooms/:id/task-proposals/:proposalId/suggest-reviewer', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const store = requireTaskProposal(room, c)
    if (!invoker) {
      throw new ResponseError(503, 'invoker_unavailable', 'error.internal')
    }
    const proposal = store.get(c.req.param('proposalId'))
    if (!proposal || proposal.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    const draft = proposal.draft

    const existing = draft.op === 'update' ? repos.roomTasks.get(draft.taskId) : null
    const executorId =
      draft.op === 'create'
        ? draft.executorPersonaId
        : (draft.changes.executorPersonaId ?? existing?.executorPersonaId ?? null)
    if (!executorId) {
      throw new ResponseError(409, 'task_executor_missing', 'task.executorMissing')
    }
    const executor = resolveInvokeTargets(room, [executorId])[0]
    if (!executor) {
      throw new ResponseError(409, 'task_executor_missing', 'task.executorMissing')
    }
    const candidates = invoker
      .eligibleTargets(room)
      .filter((target) => target.persona.id !== executorId)
    if (candidates.length === 0) {
      throw new ResponseError(409, 'task_no_candidates', 'task.noReviewCandidates')
    }

    const context: TaskContextOptions = {
      name: draft.op === 'create' ? draft.name : draft.taskName,
      description:
        draft.op === 'create'
          ? draft.description
          : (draft.changes.description ?? existing?.description ?? ''),
      outputSpec:
        draft.op === 'create'
          ? draft.outputSpec
          : (draft.changes.outputSpec ?? parseOutputSpecJson(existing?.outputSpecJson)),
      suggestReviewer: {
        executorName: executor.persona.name,
        candidates: candidates.map((target) => target.persona.name),
      },
    }
    const result = await invoker.runTask(room, executor, context, { silent: true })
    const text = result.text.trim().slice(0, 300)
    if (!text) {
      throw new ResponseError(409, 'task_suggest_failed', 'task.suggestFailed')
    }
    const matched = candidates.find((target) => text.includes(target.persona.name)) ?? null
    return c.json({
      suggestion: text,
      suggestedPersonaId: matched?.persona.id ?? null,
    })
  })

  // 房间内全文检索：按 FTS rank 排序，命中条数有上限
  app.get('/api/rooms/:id/search', (c) => {
    const room = requireRoom(c.req.param('id'))
    const parsed = messageSearchQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const limit = parsed.data.limit ?? MESSAGE_SEARCH_LIMIT_DEFAULT
    const hits = repos.messages.search(room.id, parsed.data.q, limit).map((row) => {
      const message = toMessageDto(row)
      return { message, snippet: messageSearchSnippet(message, parsed.data.q) }
    })
    return c.json({ hits })
  })

  // 命中消息的上下文窗口：前端未加载该消息时用于补齐时间线
  app.get('/api/rooms/:id/messages/:messageId/context', (c) => {
    const room = requireRoom(c.req.param('id'))
    const target = repos.messages.get(c.req.param('messageId'))
    if (!target || target.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    return c.json({
      messages: repos.messages.listAround(room.id, target.id).map(toMessageDto),
    })
  })

  // 线程浮层：根消息 + 全部回复（独立于最近消息窗口，完整历史不压缩）
  app.get('/api/rooms/:id/threads/:rootId', (c) => {
    const room = requireRoom(c.req.param('id'))
    const target = repos.messages.get(c.req.param('rootId'))
    if (!target || target.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    const rootId = target.threadRootId ?? target.id
    const root = target.threadRootId ? repos.messages.get(target.threadRootId) : target
    if (!root) throw new ResponseError(404, 'not_found', 'error.notFound')
    return c.json({
      root: toMessageDto(root),
      replies: repos.messages.listThread(room.id, rootId, THREAD_LIMIT).map(toMessageDto),
    })
  })

  // ------------------------------- 会议待办 -------------------------------

  app.get('/api/rooms/:id/board', (c) => {
    const room = requireRoom(c.req.param('id'))
    const items = repos.boardItems.listByRoom(room.id, { includeDecided: true })
    const actors = repos.boardItems.listDecidedActors(room.id)
    return c.json({
      items: items.map((row) => toBoardItemDto(row, actors.get(row.id) ?? null)),
    })
  })

  app.post('/api/rooms/:id/board', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    const parsed = boardCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    const members = repos.roomMembers.listByRoom(room.id)
    const me = members.find((m) => m.userId === requireUserId(c))
    if (!me) throw new ResponseError(409, 'not_a_member', 'room.refInvalid')

    if (d.sourceMessageId) {
      const source = repos.messages.get(d.sourceMessageId)
      if (!source || source.roomId !== room.id) {
        throw new ResponseError(400, 'ref_invalid', 'room.refInvalid')
      }
    }
    if (d.assigneeKind === 'account' && !members.some((m) => m.id === d.assigneeRef)) {
      throw new ResponseError(400, 'assignee_invalid', 'error.badRequest')
    }
    if (
      d.assigneeKind === 'seat_role' &&
      !['facilitator', 'clerk', 'draftsperson'].includes(d.assigneeRef!)
    ) {
      throw new ResponseError(400, 'assignee_invalid', 'error.badRequest')
    }

    const row = repos.boardItems.create({
      roomId: room.id,
      content: d.content,
      sourceMessageId: d.sourceMessageId ?? null,
      raisedBy: me.id,
      status: 'pending',
      assigneeKind: d.assigneeKind ?? null,
      assigneeRef: d.assigneeRef ?? null,
    })
    manager?.get(room.id)?.emitBoard()
    return c.json(toBoardItemDto(row), 201)
  })

  app.patch('/api/rooms/:id/board/:itemId', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = boardPatchRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const item = repos.boardItems.get(c.req.param('itemId'))
    if (!item || item.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    const d = parsed.data
    const members = repos.roomMembers.listByRoom(room.id)
    if (
      d.assigneeKind === 'account' &&
      !members.some((m) => m.id === d.assigneeRef)
    ) {
      throw new ResponseError(400, 'assignee_invalid', 'error.badRequest')
    }
    const userId = requireUserId(c)
    const me = members.find((m) => m.userId === userId)
    // 处理人写进审计事件，避免给 board_items 加列；旧数据没有该事件时显示为空
    const actorName = me
      ? repos.userProfiles.get(userId)?.displayName || me.displayName || me.id
      : null
    const row = repos.boardItems.patch(item.id, {
      ...(d.status !== undefined ? { status: d.status } : {}),
      ...(d.status === 'decided'
        ? { decidedAt: new Date() }
        : d.status !== undefined
          ? { decidedAt: null }
          : {}),
      ...(d.note !== undefined ? { note: d.note } : {}),
      ...(d.assigneeKind !== undefined
        ? { assigneeKind: d.assigneeKind, assigneeRef: d.assigneeRef }
        : {}),
    })
    if (d.status === 'decided' && item.status !== 'decided' && actorName) {
      repos.eventLogs.append({
        roomId: room.id,
        kind: 'board_decided',
        payload: { itemId: item.id, actorName },
      })
    }
    manager?.get(room.id)?.emitBoard()
    const actors = repos.boardItems.listDecidedActors(room.id)
    return c.json(toBoardItemDto(row!, actors.get(row!.id) ?? null))
  })

  // ------------------------------- 会议摘要 -------------------------------

  app.get('/api/rooms/:id/summary', (c) => {
    const room = requireRoom(c.req.param('id'))
    const current = repos.summaryVersions.getCurrent(room.id)
    return c.json({ current: current ? toSummaryVersionDto(current) : null })
  })

  // 手动触发一次压缩（仍由秘书/主持人模型产出，source=auto）
  app.post('/api/rooms/:id/summary/refresh', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    if (!summarizer) return errorEnvelope(c, 503, 'summary_unavailable', 'error.internal')
    // 正在自动压缩（maybeAutoCompress 触发中）：返回 202，等 WS summary.updated 自然到
    if (summarizer.isRunning(room.id)) {
      return c.json({ kind: 'already_running' }, 202)
    }
    const row = await summarizer.compress(room)
    if (!row) {
      // 无可用模型（无分身）或产出两次校验失败：后者已广播 summary.failed
      throw new ResponseError(503, 'summary_failed', 'error.internal')
    }
    return c.json(toSummaryVersionDto(row), 201)
  })

  // 房主直接编辑摘要：保存即新版本，立即成为后续 AI 上下文（不变量 2）
  app.put('/api/rooms/:id/summary', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    const parsed = summaryManualEditRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (!summarizer) return errorEnvelope(c, 503, 'summary_unavailable', 'error.internal')
    const row = summarizer.saveManualEdit(room, parsed.data.body)
    return c.json(toSummaryVersionDto(row))
  })

  // ------------------------------- 决议 -------------------------------

  const requireDecision = (room: RoomRow, decisionId: string) => {
    const row = repos.decisions.get(decisionId)
    if (!row || row.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    return row
  }

  /** 惰性结算：异议窗口到期后由 draft 落为 consensus/partial_consensus */
  const settleDecision = (row: ReturnType<typeof requireDecision>) => {
    if (row.status === 'signed' || !row.windowExpiresAt) return row
    if (row.windowExpiresAt.getTime() > Date.now()) return row
    const status = repos.decisions.countObjections(row.id) > 0 ? 'partial_consensus' : 'consensus'
    return status === row.status ? row : repos.decisions.patch(row.id, { status })!
  }

  const emitDecisionUpdated = (roomId: string, decisionId: string, status: string) => {
    manager?.sink(roomId).emit('decision.updated', { decisionId, status })
  }

  app.get('/api/rooms/:id/decisions', (c) => {
    const room = requireRoom(c.req.param('id'))
    const decisions = repos.decisions
      .listByRoom(room.id)
      .map((d) => loadDecisionDto(repos, settleDecision(d), room.id))
    return c.json(decisionListResponseSchema.parse({ decisions }))
  })

  // 客观收尾条件现状（轮次/预算/超时/连续无新论点），供界面与审计查看
  app.get('/api/rooms/:id/close-criteria', (c) => {
    const room = requireRoom(c.req.param('id'))
    return c.json(closeCriteriaStateSchema.parse(evaluateCloseCriteria(repos, room)))
  })

  // 房间成本看板：全房累计 + 时间窗内的分身/模型/按天聚合 + 预算余量
  app.get('/api/rooms/:id/usage', (c) => {
    const room = requireRoom(c.req.param('id'))
    const parsed = roomUsageQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const days = parsed.data.days ?? ROOM_USAGE_WINDOW_DEFAULT
    const anchor = new Date()
    anchor.setHours(0, 0, 0, 0)
    const from = anchor.getTime() - (days - 1) * 86_400_000
    const overall = repos.messages.usageTotals(room.id)
    const usedTokens = overall.tokensIn + overall.tokensOut
    return c.json(
      roomUsageResponseSchema.parse({
        windowDays: days,
        range: { from, to: Date.now() },
        overall,
        window: repos.messages.usageTotals(room.id, from),
        budget: {
          budgetTokens: room.budgetTokens,
          budgetCost: room.budgetCost,
          tokensRemaining:
            room.budgetTokens === null ? null : Math.max(0, room.budgetTokens - usedTokens),
          costRemaining:
            room.budgetCost === null ? null : Math.max(0, room.budgetCost - overall.cost),
        },
        byPersona: repos.messages.usageByPersona(room.id, from),
        byModel: repos.messages.usageByModel(room.id, from),
        byDay: repos.messages.usageByDay(room.id, from),
      }),
    )
  })

  // 房主确认起草：调起草人模型产出草案，进入异议窗口（草案同时上墙）
  app.post('/api/rooms/:id/decisions/draft', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    if (room.status !== 'open' || room.mode !== 'meeting') {
      throw new ResponseError(409, 'room_not_meeting', 'room.notOpen')
    }
    if (!drafter) return errorEnvelope(c, 503, 'draft_unavailable', 'error.internal')
    const row = await drafter.draft(room, 'manual')
    if (!row) throw new ResponseError(503, 'draft_failed', 'error.internal')
    return c.json(loadDecisionDto(repos, row, room.id), 201)
  })

  // 提出异议：原文逐字保留；窗口关闭/已签字则拒绝
  app.post('/api/rooms/:id/decisions/:decisionId/objections', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const current = settleDecision(requireDecision(room, c.req.param('decisionId')))
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    if (current.status === 'signed') {
      throw new ResponseError(409, 'decision_signed', 'error.badRequest')
    }
    if (!current.windowExpiresAt || current.windowExpiresAt.getTime() <= Date.now()) {
      throw new ResponseError(409, 'objection_window_closed', 'error.badRequest')
    }
    const parsed = decisionObjectionRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    repos.decisions.addObjection({
      decisionId: current.id,
      raiserKind: 'human',
      raiserId: requireUserId(c),
      content: parsed.data.content,
      createdAt: new Date(),
    })
    const updated = repos.decisions.patch(current.id, { status: 'partial_consensus' })!
    emitDecisionUpdated(room.id, updated.id, updated.status)
    return c.json(loadDecisionDto(repos, updated, room.id), 201)
  })

  // 房主签字归档：立即关闭异议窗口；存在异议的决议带异议原文归档，分歧不得写成共识
  app.post('/api/rooms/:id/decisions/:decisionId/sign', (c) => {
    const room = requireRoom(c.req.param('id'))
    const decisionId = c.req.param('decisionId')
    // 成功与被拒都留审计事件：此前 403/409 既不进请求日志也无处可查
    const rejectSign = (reason: 'forbidden' | 'not_found' | 'already_signed', status: number) =>
      repos.eventLogs.append({
        roomId: room.id,
        kind: 'decision_sign_rejected',
        payload: { decisionId, reason, status },
      })
    let signerId: string | null = null
    try {
      signerId = requireRoomHost(repos, room, c).userId
    } catch (err) {
      rejectSign('forbidden', 403)
      throw err
    }
    let current: ReturnType<typeof settleDecision>
    try {
      current = settleDecision(requireDecision(room, decisionId))
    } catch (err) {
      rejectSign('not_found', 404)
      throw err
    }
    if (current.status === 'signed') {
      rejectSign('already_signed', 409)
      throw new ResponseError(409, 'decision_signed', 'error.badRequest')
    }
    const now = new Date()
    const updated = repos.decisions.patch(current.id, {
      windowExpiresAt: now,
      status: 'signed',
      signedBy: signerId ?? requireUserId(c),
      signedAt: now,
    })!
    repos.eventLogs.append({
      roomId: room.id,
      kind: 'decision_signed',
      payload: {
        decisionId: updated.id,
        signedBy: updated.signedBy,
        status: updated.status,
        objections: repos.decisions.countObjections(updated.id),
      },
    })
    // 窗口期间的异议原文始终保留在异议列表中，部分共识由 objections.length 呈现
    emitDecisionUpdated(room.id, updated.id, updated.status)
    return c.json(loadDecisionDto(repos, updated, room.id))
  })

  /* ------------------------------ 本地 HTTPS 证书 ----------------------------- */

  // 浏览器只在安全上下文（HTTPS / localhost）开放麦克风：
  // 手机用局域网 IP 访问时需要 HTTPS，这里给管理员一个一键生成自签证书的入口。
  // 与启动时读取的路径一致：<数据目录>/config/tls（avatarsDir 为 <数据目录>/files/avatars）
  const tlsDir = join(dirname(dirname(avatarsDir)), 'config', 'tls')
  app.use('/api/admin/tls', requirePermission(repos, 'admin.settings'))
  app.use('/api/admin/tls/*', requirePermission(repos, 'admin.settings'))

  app.get('/api/admin/tls', (c) => {
    const certPath = join(tlsDir, 'cert.pem')
    const keyPath = join(tlsDir, 'key.pem')
    const enabled = existsSync(certPath) && existsSync(keyPath)
    let info: { subject: string; validTo: string; san: string[] } | null = null
    if (enabled) {
      try {
        const cert = new X509Certificate(readFileSync(certPath))
        info = {
          subject: cert.subject,
          validTo: cert.validTo,
          san: cert.subjectAltName
            ? cert.subjectAltName.split(', ').map((s) => s.trim())
            : [],
        }
      } catch {
        info = null
      }
    }
    // 局域网 HTTPS 端口由启动阶段写入；没有就说明没开 HTTPS
    let httpsPort: number | null = null
    try {
      const raw = readFileSync(join(dirname(dirname(avatarsDir)), 'runtime-port-tls'), 'utf8')
      const parsed = Number.parseInt(raw.trim(), 10)
      if (Number.isInteger(parsed) && parsed > 0) httpsPort = parsed
    } catch {
      httpsPort = null
    }
    const lanIps = Object.values(networkInterfaces())
      .flat()
      .map((i) => i?.address ?? '')
      .filter((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a) && !a.startsWith('127.'))
    // 桌面壳走 http://127.0.0.1，与 HTTPS 监听并存互不影响
    const desktop = Boolean(process.env.ZEBBY_PARENT_PID)
    return c.json({ enabled, info, desktop, httpsPort, lanIps })
  })

  app.post('/api/admin/tls', async (c) => {
    // 把所有非回环 IPv4 都写进 SAN：换网段后不必重新生成
    const addresses = Object.values(networkInterfaces())
      .flat()
      .map((i) => i?.address ?? '')
      .filter((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a) && !a.startsWith('127.'))
    const generated = generateSelfSignedCertificate({
      hostnames: ['localhost'],
      ipAddresses: [...new Set([...addresses, '127.0.0.1'])],
    })
    mkdirSync(tlsDir, { recursive: true })
    writeFileSync(join(tlsDir, 'cert.pem'), generated.certPem)
    writeFileSync(join(tlsDir, 'key.pem'), generated.keyPem)
    // 写完立刻重启 HTTPS 监听，不需要用户重启进程
    const applied = applyTls ? await applyTls() : { httpsPort: null }
    return c.json({
      ok: true,
      san: generated.subjectAltNames,
      notAfter: generated.notAfter.toISOString(),
      restartRequired: false,
      httpsPort: applied.httpsPort,
    })
  })
  // -------------------------------- 房间语音 --------------------------------

  /** 语音单独落目录：与头像、聊天图片并列，均位于数据目录下 */
  const mediaDir = join(dirname(avatarsDir), 'media')

  // 语音/视频上传：仅登录账号；只按容器结构判定类型，扩展名与客户端 content-type 不作为依据
  app.post('/api/rooms/:id/media', async (c) => {
    const room = requireRoom(c.req.param('id'))
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    // 在席者（房主 / 成员 / 访客）都能发语音。
    // 访客扫码进场后只能打字、不能说话，等于把最自然的输入方式关掉；
    // 这里与发言接口保持同一套身份判定，不再要求登录账号。
    resolveRoomActor(repos, room, c)
    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const file = form.get('file')
    if (!(file instanceof File)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    if (file.size > VIDEO_MAX_BYTES) {
      return errorEnvelope(c, 413, 'payload_too_large', 'workspace.tooLarge')
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    // 先判视频再判语音：同一个 mp4/webm 容器既可能装视频也可能只装音频，
    // 由容器里的视频轨/编解码器决定，避免把纯语音误送进视频链路。
    const video = sniffVideo(bytes)
    const audio = video ? null : sniffAudio(bytes)
    if (video && bytes.length > VIDEO_MAX_BYTES) {
      return errorEnvelope(c, 413, 'payload_too_large', 'workspace.tooLarge')
    }
    if (!video && !audio) {
      return errorEnvelope(c, 415, 'unsupported_media_type', 'workspace.notAudio')
    }
    if (audio && bytes.length > AUDIO_MAX_BYTES) {
      return errorEnvelope(c, 413, 'payload_too_large', 'workspace.tooLarge')
    }
    const asset = repos.fileAssets.create({
      workspaceId: room.workspaceId,
      roomId: room.id,
      path: '',
      // 视频存 mime（供 /api/assets 与多模态 data URL 直接用），语音仍记大类
      kind: video ? video.mime : 'audio',
      size: bytes.length,
      sha256: sha256Hex(bytes),
    })
    const path = saveMediaFile(mediaDir, room.id, asset.id, bytes, (video ?? audio)!.ext)
    repos.fileAssets.updatePath(asset.id, path)

    if (video) {
      // 视频不做 ASR，也不在这里抽帧：交给具备视频输入能力的模型自己看
      return c.json(
        { assetId: asset.id, mediaKind: 'video', mime: video.mime, size: bytes.length, transcript: '' },
        201,
      )
    }

    // 有默认 ASR 时同步转写：失败只回传错误键，音频已入库，不阻断上传与后续重试
    let transcript = ''
    let asrErrorKey: string | undefined
    const asr = repos.modelConfigs.getDefault(DEFAULT_WORKSPACE_ID, 'asr')
    if (asr) {
      try {
        const out = await transcribeAudio(toSpeechConnection(asr, cipher), {
          bytes,
          filename: file.name,
          mime: audio!.mime,
        })
        transcript = out.text
      } catch (err) {
        asrErrorKey = err instanceof GatewayError ? err.errorKey : 'model.upstream_error'
      }
    }
    return c.json(
      {
        assetId: asset.id,
        mediaKind: 'audio',
        mime: audio!.mime,
        size: bytes.length,
        transcript,
        ...(asrErrorKey ? { asrErrorKey } : {}),
      },
      201,
    )
  })

  // 朗读一条消息：用默认 TTS 与默认音色合成，音频作为派生资产落盘
  app.post('/api/rooms/:id/messages/:messageId/speech', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const tts = repos.modelConfigs.getDefault(DEFAULT_WORKSPACE_ID, 'tts')
    if (!tts) return errorEnvelope(c, 409, 'tts_not_configured', 'error.badRequest')
    const message = repos.messages.get(c.req.param('messageId'))
    if (!message || message.roomId !== room.id) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    // 只朗读正文：思考过程与工具输出不发声
    let text = ''
    try {
      const payload = JSON.parse(message.payloadJson) as { text?: unknown }
      if (typeof payload.text === 'string') text = payload.text.trim()
    } catch {
      text = ''
    }
    if (!text) return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')

    // 协议由配置决定：HTTP 走 openai_compatible / custom_http，千问走 dashscope_ws
    let conn
    try {
      conn = toSpeechConnection(tts, cipher)
    } catch {
      return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
    }
    // 音色优先级：分身自己的音色 > 配置的默认音色 > 清单第一个
    const personaVoiceId = message.personaId
      ? (repos.personas.get(message.personaId)?.voiceId ?? null)
      : null
    const voice = pickVoice(conn.options, personaVoiceId)
    if (!voice) return errorEnvelope(c, 409, 'tts_voice_missing', 'error.badRequest')

    const input = text.slice(0, maxSpeechChars(conn.options))
    const rawFormat = conn.options?.format
    const format = rawFormat === 'wav' || rawFormat === 'opus' ? rawFormat : 'mp3'
    let out: { bytes: Uint8Array; mime: string }
    try {
      out = await speak(conn, { text: input, voice, format })
    } catch (err) {
      const key = err instanceof GatewayError ? err.errorKey : 'model.upstream_error'
      return errorEnvelope(c, 502, key, 'model.upstream_error')
    }
    const asset = repos.fileAssets.create({
      workspaceId: room.workspaceId,
      roomId: room.id,
      path: '',
      kind: 'audio',
      size: out.bytes.length,
      sha256: sha256Hex(out.bytes),
    })
    const path = saveMediaFile(mediaDir, room.id, asset.id, out.bytes, 'mp3')
    repos.fileAssets.updatePath(asset.id, path)
    return c.json({ assetId: asset.id, mime: out.mime, size: out.bytes.length }, 201)
  })

  // 朗读一条消息（流式）：边合成边推给浏览器，<audio> 收到第一段就能出声。
  // 长文本不必等整段合成完，首字延迟从十几秒降到 1~2 秒。
  app.get('/api/rooms/:id/messages/:messageId/speech/stream', async (c) => {
    const room = requireRoom(c.req.param('id'))
    // 在席者都能听（含访客），与发言用同一套身份判定
    resolveRoomActor(repos, room, c)
    const tts = repos.modelConfigs.getDefault(DEFAULT_WORKSPACE_ID, 'tts')
    if (!tts) return errorEnvelope(c, 409, 'tts_not_configured', 'error.badRequest')
    const message = repos.messages.get(c.req.param('messageId'))
    if (!message || message.roomId !== room.id) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    let text = ''
    try {
      const payload = JSON.parse(message.payloadJson) as { text?: unknown }
      if (typeof payload.text === 'string') text = payload.text.trim()
    } catch {
      text = ''
    }
    if (!text) return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')

    let conn
    try {
      conn = toSpeechConnection(tts, cipher)
    } catch {
      return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
    }
    const personaVoiceId = message.personaId
      ? (repos.personas.get(message.personaId)?.voiceId ?? null)
      : null
    const voice = pickVoice(conn.options, personaVoiceId)
    if (!voice) return errorEnvelope(c, 409, 'tts_voice_missing', 'error.badRequest')

    const input = text.slice(0, maxSpeechChars(conn.options))
    const rawFormat = conn.options?.format
    const format = rawFormat === 'wav' || rawFormat === 'opus' ? rawFormat : 'mp3'
    const mime = format === 'wav' ? 'audio/wav' : format === 'opus' ? 'audio/ogg' : 'audio/mpeg'
    const encoder = new TextEncoder()
    const abort = new AbortController()
    // 用户关页面 / 切换到别的消息时立刻停掉上游合成，别白烧额度
    c.req.raw.signal.addEventListener('abort', () => abort.abort(), { once: true })

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let sent = false
        try {
          await speakStream(
            conn,
            { text: input, voice, format },
            {
              signal: abort.signal,
              onChunk: (chunk: Uint8Array) => {
                if (abort.signal.aborted) return
                sent = true
                controller.enqueue(chunk)
              },
            },
          )
        } catch (err) {
          const key = err instanceof GatewayError ? err.errorKey : 'model.upstream_error'
          // 一个音频都没发出：把错误写成 JSON，前端收到播放失败后会再拉一次取原因
          if (!sent) {
            controller.enqueue(encoder.encode(JSON.stringify({ error: { messageKey: key } })))
          }
        } finally {
          try {
            controller.close()
          } catch {
            // 客户端已断开
          }
        }
      },
      cancel() {
        abort.abort()
      },
    })

    return new Response(stream, {
      headers: {
        'content-type': mime,
        'cache-control': 'no-store',
        // 关掉反向代理的缓冲，否则流式会被中间层攒成一次性响应
        'x-accel-buffering': 'no',
      },
    })
  })

  // ------------------------------- 房间工作区 -------------------------------

  const requireRoomDoc = (roomId: string, docId: string): RoomDocRow => {
    const doc = repos.roomDocs.get(docId)
    if (!doc || doc.roomId !== roomId) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    return doc
  }

  /** 工作区变更统一出口：有合并器时按房间尾沿合并，缺省立即广播 */
  const emitWorkspaceUpdated = (roomId: string, scope: WorkspaceScope) => {
    if (workspaceEvents) {
      workspaceEvents.push(roomId, scope)
      return
    }
    manager?.sink(roomId).emit('workspace.updated', { roomId, scope })
  }

  // ------------------------------ 文件资源管理器 ------------------------------

  /** 解析房间工作区；绑定目录失效时按 400 明确提示，而不是暴露空树 */
  const requireRoomWorkspace = (room: RoomRow) => {
    const resolved = resolveRoomWorkspace(docsDir, room)
    if (!resolved.ok) throw new ResponseError(400, 'workspace_invalid', 'error.badRequest')
    return resolved.workspace
  }

  const explorerErrorStatus = (code: string): ContentfulStatusCode =>
    code === 'not_found' ? 404 : code === 'exists' ? 409 : code === 'too_large' ? 413 : code === 'read_only' ? 403 : 400

  /** 文件操作失败统一信封：detail 携带服务端原因，前端按 code 兜底文案 */
  const explorerFailure = (
    c: Context,
    result: { error: string; code: string },
  ) =>
    errorEnvelope(c, explorerErrorStatus(result.code), result.code, 'workspace.fsError', [
      { path: ['path'], message: result.error },
    ])

  /** 目录选择器：浏览服务器所在机器的文件夹（只读），用于绑定工作目录 */
  app.get('/api/fs/dirs', (c) => {
    requireAccountUser(c)
    const path = c.req.query('path')
    const result = listHostDirectories(path)
    if (!result.ok) return explorerFailure(c, result)
    return c.json(dirListingSchema.parse(result.value))
  })

  /** 目录树：房内可见（访客也能看），绑定项目的绝对路径对访客隐藏 */
  app.get('/api/rooms/:id/files', (c) => {
    const room = requireRoom(c.req.param('id'))
    const workspace = requireRoomWorkspace(room)
    const tree = listWorkspaceTree(workspace)
    if (c.get('session')?.kind === 'account') {
      // 桌面端「在文件资源管理器中显示」需要绝对路径；访客不下发
      tree.rootPath = workspace.root
    } else {
      tree.rootLabel = ''
    }
    return c.json(explorerTreeResponseSchema.parse(tree))
  })

  app.post('/api/rooms/:id/files/mkdir', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = explorerCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = createWorkspaceEntry(requireRoomWorkspace(room), parsed.data.path, parsed.data.type)
    if (!result.ok) return explorerFailure(c, result)
    emitWorkspaceUpdated(room.id, 'files')
    return c.json(explorerMutationResponseSchema.parse(result.value), 201)
  })

  app.post('/api/rooms/:id/files/create', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = explorerCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = createWorkspaceEntry(requireRoomWorkspace(room), parsed.data.path, parsed.data.type)
    if (!result.ok) return explorerFailure(c, result)
    emitWorkspaceUpdated(room.id, 'files')
    return c.json(explorerMutationResponseSchema.parse(result.value), 201)
  })

  app.post('/api/rooms/:id/files/rename', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = explorerMoveRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = moveWorkspaceEntry(requireRoomWorkspace(room), parsed.data.from, parsed.data.to)
    if (!result.ok) return explorerFailure(c, result)
    emitWorkspaceUpdated(room.id, 'files')
    return c.json(explorerMutationResponseSchema.parse(result.value))
  })

  app.post('/api/rooms/:id/files/move', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = explorerMoveRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = moveWorkspaceEntry(requireRoomWorkspace(room), parsed.data.from, parsed.data.to)
    if (!result.ok) return explorerFailure(c, result)
    emitWorkspaceUpdated(room.id, 'files')
    return c.json(explorerMutationResponseSchema.parse(result.value))
  })

  app.post('/api/rooms/:id/files/copy', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = explorerMoveRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = copyWorkspaceEntry(requireRoomWorkspace(room), parsed.data.from, parsed.data.to)
    if (!result.ok) return explorerFailure(c, result)
    emitWorkspaceUpdated(room.id, 'files')
    return c.json(explorerMutationResponseSchema.parse(result.value))
  })

  app.delete('/api/rooms/:id/files', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const path = c.req.query('path') ?? ''
    if (path.trim().length === 0) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const result = deleteWorkspaceEntry(requireRoomWorkspace(room), path)
    if (!result.ok) return explorerFailure(c, result)
    emitWorkspaceUpdated(room.id, 'files')
    return c.body(null, 204)
  })

  app.get('/api/rooms/:id/files/text', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const path = c.req.query('path') ?? ''
    if (path.trim().length === 0) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const result = readWorkspaceText(requireRoomWorkspace(room), path)
    if (!result.ok) return explorerFailure(c, result)
    return c.json(explorerTextResponseSchema.parse(result.value))
  })

  app.put('/api/rooms/:id/files/text', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = explorerWriteTextRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = writeWorkspaceText(
      requireRoomWorkspace(room),
      parsed.data.path,
      parsed.data.content,
    )
    if (!result.ok) return explorerFailure(c, result)
    emitWorkspaceUpdated(room.id, 'files')
    return c.json(explorerMutationResponseSchema.parse(result.value))
  })

  app.get('/api/rooms/:id/files/download', (c) => {
    const room = requireRoom(c.req.param('id'))
    const path = c.req.query('path') ?? ''
    if (path.trim().length === 0) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const result = resolveDownloadTarget(requireRoomWorkspace(room), path)
    if (!result.ok) return explorerFailure(c, result)
    const bytes = readFileSync(result.value.abs)
    // 图片等可直接预览的类型允许 inline；默认按附件下载
    const disposition = c.req.query('inline') === '1' ? 'inline' : 'attachment'
    const asciiName = result.value.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    return new Response(bytes, {
      status: 200,
      headers: {
        'content-type': mimeOfFileName(result.value.name),
        'content-length': String(bytes.length),
        'content-disposition': `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(result.value.name)}`,
      },
    })
  })

  // 列表：房间可见范围内均可读，访客只读
  app.get('/api/rooms/:id/docs', (c) => {
    const room = requireRoom(c.req.param('id'))
    const docs = repos.roomDocs.listByRoom(room.id).map((row) => toRoomDocDto(repos, row))
    return c.json(roomDocListResponseSchema.parse({ docs }))
  })

  // 上传：仅登录账号；由转换器抽取正文后入库（详细格式见 domain/doc-parse.ts 的注册表）
  app.post('/api/rooms/:id/docs', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const user = requireAccountUser(c)
    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const file = form.get('file')
    if (!(file instanceof File)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    if (file.size > ROOM_DOC_MAX_BYTES_BINARY) {
      return errorEnvelope(c, 413, 'payload_too_large', 'workspace.tooLarge')
    }
    if (repos.roomDocs.countByRoom(room.id) >= ROOM_DOC_MAX_COUNT) {
      return errorEnvelope(c, 409, 'doc_limit_reached', 'workspace.limitReached')
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    // 按内容挑选转换器：二进制格式优先，纯文本兜底（脚本/配置/日志无需逐个登记解析器）
    const converter = pickConverter(bytes, file.name)
    if (file.size > converter.maxBytes) {
      return errorEnvelope(c, 413, 'payload_too_large', 'workspace.tooLarge')
    }
    let converted: ConvertedDoc
    try {
      converted = await converter.convert(bytes, file.name)
    } catch (err) {
      // 与「解析失败」区分：不是文本的文件返回 notText，损坏的文档返回 parseFailed
      if (err instanceof NotTextDocumentError) {
        return errorEnvelope(c, 415, 'unsupported_media_type', 'workspace.notText')
      }
      return errorEnvelope(c, 415, 'unsupported_media_type', 'workspace.parseFailed')
    }

    const title = sanitizeDocTitle(file.name)
    const asset = repos.fileAssets.create({
      workspaceId: room.workspaceId,
      roomId: room.id,
      path: '',
      kind: `doc/${converted.ext}`,
      size: bytes.length,
      sha256: sha256Hex(bytes),
    })
    const path = saveRoomDocFile(docsDir, room.id, asset.id, bytes, converted.ext)
    repos.fileAssets.updatePath(asset.id, path)
    // 文档 id 与资产 id 对齐，磁盘文件名形如 {docId}.{ext}
    const doc = repos.roomDocs.create({
      id: asset.id,
      roomId: room.id,
      assetId: asset.id,
      title,
      mime: converted.mime,
      text: converted.text,
      pageMap: converted.pageMap ?? null,
      uploaderId: user.id,
      status: converted.status,
    })
    if (converted.status === 'ready') {
      indexRoomDoc(repos, doc)
      vectorIndexer?.enqueue(room.id)

      // 上传成功在对话流留痕：标记「谁在何时引入了这份材料」，
      // 否则资料只出现在侧栏，无法和后续结论建立时间上的因果链
      const noteRow = repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: user.id,
        type: 'quote',
        payloadJson: JSON.stringify({
          type: 'quote',
          text: `上传了《${doc.title}》`,
          refs: [{ kind: 'kb', fileId: doc.id, fileName: doc.title }],
        }),
        threadRootId: null,
        replyToId: null,
        status: 'done',
        modelConfigId: null,
        personaId: null,
        searchText: `上传了《${doc.title}》`,
        refs: [],
      })
      const session = manager?.get(room.id)
      if (session) {
        manager!.sink(room.id).emit('message.created', { message: toMessageDto(noteRow) })
      }
    }
    emitWorkspaceUpdated(room.id, 'all')
    return c.json(roomDocUploadResponseSchema.parse({ doc: toRoomDocDto(repos, doc) }), 201)
  })

  // 手写文本补充（无原件，直接存为 text/plain 工作区文档）
  app.post('/api/rooms/:id/docs/text', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const user = requireAccountUser(c)
    const parsed = roomDocTextRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (repos.roomDocs.countByRoom(room.id) >= ROOM_DOC_MAX_COUNT) {
      return errorEnvelope(c, 409, 'doc_limit_reached', 'workspace.limitReached')
    }
    const { title, text } = parsed.data
    const doc = repos.roomDocs.create({
      roomId: room.id,
      assetId: null,
      title,
      mime: 'text/plain',
      text,
      pageMap: null,
      uploaderId: user.id,
      status: 'ready',
    })
    indexRoomDoc(repos, doc)
    vectorIndexer?.enqueue(room.id)
    emitWorkspaceUpdated(room.id, 'docs')
    return c.json(roomDocUploadResponseSchema.parse({ doc: toRoomDocDto(repos, doc) }), 201)
  })

  // 查看原文：房间可见范围内均可读
  app.get('/api/rooms/:id/docs/:docId/raw', (c) => {
    const room = requireRoom(c.req.param('id'))
    const doc = requireRoomDoc(room.id, c.req.param('docId'))
    return new Response(doc.text, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  })

  // 表格预览：仅 XLSX 文档；服务端解析后返回受限行列，前端只做渲染
  app.get('/api/rooms/:id/docs/:docId/sheets', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const doc = requireRoomDoc(room.id, c.req.param('docId'))
    if (doc.mime !== XLSX_MIME) {
      return errorEnvelope(c, 415, 'unsupported_media_type', 'workspace.notSpreadsheet')
    }
    const asset = doc.assetId ? repos.fileAssets.get(doc.assetId) : null
    if (!asset?.path) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    try {
      const workbook = await readXlsx(readFileSync(asset.path))
      return c.json(roomDocSheetPreviewSchema.parse(xlsxPreview(workbook)))
    } catch {
      return errorEnvelope(c, 415, 'unsupported_media_type', 'workspace.parseFailed')
    }
  })

  // 下载原件：按库内标题与真实类型返回附件，文件名保留扩展名
  app.get('/api/rooms/:id/docs/:docId/download', (c) => {
    const room = requireRoom(c.req.param('id'))
    const doc = requireRoomDoc(room.id, c.req.param('docId'))
    const asset = doc.assetId ? repos.fileAssets.get(doc.assetId) : undefined
    if (!asset?.path) return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    const ext = asset.kind.startsWith('doc/') ? asset.kind.slice(4) : 'bin'
    const filename = doc.title.toLowerCase().endsWith(`.${ext}`) ? doc.title : `${doc.title}.${ext}`
    const bytes = readFileSync(asset.path)
    // ASCII 回退名供旧客户端使用，中文等字符由 filename* 承载
    const asciiName = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    return new Response(bytes, {
      status: 200,
      headers: {
        'content-type': doc.mime,
        'content-length': String(bytes.length),
        'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    })
  })

  // 置顶 / 改标题：仅房主
  app.patch('/api/rooms/:id/docs/:docId', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    const doc = requireRoomDoc(room.id, c.req.param('docId'))
    const parsed = roomDocPatchRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const patch: { title?: string; pinned?: boolean } = {}
    if (parsed.data.title !== undefined) patch.title = parsed.data.title
    if (parsed.data.pinned !== undefined) patch.pinned = parsed.data.pinned
    if (Object.keys(patch).length === 0) {
      return c.json(roomDocUploadResponseSchema.parse({ doc: toRoomDocDto(repos, doc) }))
    }
    const updated = repos.roomDocs.patch(doc.id, patch)!
    emitWorkspaceUpdated(room.id, 'docs')
    return c.json(roomDocUploadResponseSchema.parse({ doc: toRoomDocDto(repos, updated) }))
  })

  // 删除：仅房主；连同资产行与磁盘字节一并清理
  app.delete('/api/rooms/:id/docs/:docId', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    const doc = requireRoomDoc(room.id, c.req.param('docId'))
    repos.roomDocs.delete(doc.id)
    if (doc.assetId) {
      const asset = repos.fileAssets.get(doc.assetId)
      if (asset) {
        try {
          unlinkSync(asset.path)
        } catch {
          // 文件已不存在不影响记录清理
        }
        repos.fileAssets.delete(asset.id)
      }
    }
    emitWorkspaceUpdated(room.id, 'all')
    return c.body(null, 204)
  })

  /* ---------------------------- 文档向量索引 ---------------------------- */

  // 索引进度：房间可见范围内均可读
  app.get('/api/rooms/:id/vector-index', (c) => {
    const room = requireRoom(c.req.param('id'))
    if (!vectorIndexer) {
      return errorEnvelope(c, 503, 'vector_index_unavailable', 'error.internal')
    }
    return c.json(vectorIndexStatusSchema.parse(vectorIndexer.status(room.id)))
  })

  // 重建：仅房主；清空该房间向量后重新入队
  app.post('/api/rooms/:id/vector-index/rebuild', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    if (!vectorIndexer) {
      return errorEnvelope(c, 503, 'vector_index_unavailable', 'error.internal')
    }
    vectorIndexer.rebuild(room.id)
    return c.json(vectorIndexStatusSchema.parse(vectorIndexer.status(room.id)))
  })

  /* ------------------------------- AI 写作 ------------------------------- */

  const aiWriteFailure = (c: Context, error: AiWriteError) => {
    switch (error) {
      case 'invalid_target':
      case 'path_escape':
        return errorEnvelope(c, 400, 'invalid_target', 'workspace.writeInvalidTarget')
      case 'empty_content':
        return errorEnvelope(c, 400, 'empty_content', 'workspace.writeEmpty')
      case 'content_too_large':
        return errorEnvelope(c, 413, 'payload_too_large', 'workspace.writeTooLarge')
      case 'doc_limit':
        return errorEnvelope(c, 409, 'doc_limit_reached', 'workspace.limitReached')
      case 'write_failed':
        return errorEnvelope(c, 500, 'write_failed', 'error.internal')
    }
  }

  // 真人指令写作：账号在席成员发起，写作席位模型生成后直接落盘
  app.post('/api/rooms/:id/ai-write', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const actor = resolveRoomActor(repos, room, c)
    if (actor.kind !== 'account') {
      throw new ResponseError(403, 'forbidden', 'auth.forbidden')
    }
    const parsed = aiWriteRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    const writer = aiWriterService.pick(room)
    if (!writer) {
      return errorEnvelope(c, 503, 'ai_write_unavailable', 'workspace.aiWriteUnavailable')
    }
    const draft = await aiWriterService.generate(room, d.instruction, d.title)
    if (!draft) {
      return errorEnvelope(c, 503, 'ai_write_failed', 'workspace.aiWriteFailed')
    }
    // 未指定目录/文件名时按标题推导；两者长度与字符集由落盘边界统一校验
    let dir = d.dir
    let file = d.file
    if (!dir || !file) {
      const derived = deriveAiWriteTarget(draft.title)
      if (!derived) {
        return errorEnvelope(c, 400, 'invalid_target', 'workspace.writeInvalidTarget')
      }
      dir = dir ?? derived.dir
      file = file ?? derived.file
    }
    const result = persistAiDocument(repos, docsDir, room, {
      dir,
      file,
      title: d.title ?? draft.title,
      content: draft.content,
      uploaderId: writer.persona.id,
    })
    if (!result.ok) return aiWriteFailure(c, result.error)
    vectorIndexer?.enqueue(room.id)
    emitWorkspaceUpdated(room.id, 'all')
    return c.json(roomDocUploadResponseSchema.parse({ doc: toRoomDocDto(repos, result.doc) }), 201)
  })

  const requirePendingProposal = (roomId: string, proposalId: string) => {
    const proposal = repos.roomWriteProposals.get(proposalId)
    if (!proposal || proposal.roomId !== roomId) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    if (proposal.status !== 'pending') {
      throw new ResponseError(409, 'proposal_resolved', 'room.badRequest')
    }
    return proposal
  }

  // 确认提案：仅房主；写入成功后提案置为 confirmed 并广播
  app.post('/api/rooms/:id/write-proposals/:proposalId/confirm', (c) => {
    const room = requireRoom(c.req.param('id'))
    const actor = requireRoomHost(repos, room, c)
    const proposal = requirePendingProposal(room.id, c.req.param('proposalId'))
    const result = persistAiDocument(repos, docsDir, room, {
      dir: proposal.dirName,
      file: proposal.fileName,
      title: proposal.title,
      content: proposal.content,
      uploaderId: proposal.personaId,
    })
    if (!result.ok) return aiWriteFailure(c, result.error)
    vectorIndexer?.enqueue(room.id)
    repos.roomWriteProposals.resolve(proposal.id, {
      status: 'confirmed',
      docId: result.doc.id,
      resolvedBy: actor.userId ?? '',
    })
    emitWorkspaceUpdated(room.id, 'all')
    manager?.sink(room.id).emit('write.resolved', {
      proposalId: proposal.id,
      status: 'confirmed',
      docId: result.doc.id,
    })
    return c.json(roomDocUploadResponseSchema.parse({ doc: toRoomDocDto(repos, result.doc) }), 201)
  })

  // 取消提案：仅房主；不产生任何文档
  app.post('/api/rooms/:id/write-proposals/:proposalId/cancel', (c) => {
    const room = requireRoom(c.req.param('id'))
    const actor = requireRoomHost(repos, room, c)
    const proposal = requirePendingProposal(room.id, c.req.param('proposalId'))
    repos.roomWriteProposals.resolve(proposal.id, {
      status: 'cancelled',
      resolvedBy: actor.userId ?? '',
    })
    manager?.sink(room.id).emit('write.resolved', {
      proposalId: proposal.id,
      status: 'cancelled',
    })
    return c.body(null, 204)
  })

  // 确认全局配置提案：全局配置属组织级，仅持 admin.settings 的账号可确认
  app.post('/api/rooms/:id/config-proposals/:proposalId/confirm', (c) => {
    const room = requireRoom(c.req.param('id'))
    const admin = requireAccountUser(c)
    if (!hasPermission(repos, admin, 'admin.settings')) {
      throw new ResponseError(403, 'forbidden', 'auth.forbidden')
    }
    const proposal = repos.configProposals.get(c.req.param('proposalId'))
    if (!proposal || proposal.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    if (proposal.status !== 'pending') {
      throw new ResponseError(409, 'config_proposal_settled', 'config.proposalSettled')
    }
    try {
      const args = JSON.parse(proposal.inputJson) as Record<string, unknown>
      // 提案里的 apiKey 只有 *** 占位：真值从密文列取，解密后并入执行参数
      if (proposal.secretsEncrypted) {
        try {
          args.apiKey = cipher.decrypt(proposal.secretsEncrypted)
        } catch {
          return errorEnvelope(c, 500, 'key_unseal_failed', 'model.keyUnsealFailed')
        }
      } else if (args.apiKey === SECRET_MASK) {
        // 未携带新密钥：*** 表示沿用当前密钥，不能把占位符写进库
        delete args.apiKey
      }
      const after = applyConfigProposal(
        repos,
        room.workspaceId,
        proposal.action,
        args,
        room.id,
        cipher,
      )
      repos.configProposals.resolve(proposal.id, {
        status: 'confirmed',
        afterJson: JSON.stringify(after),
        resolvedBy: admin.id,
      })
      // 分身入席/移出与房间设置变更会影响房间视图，确认后立即广播
      manager?.broadcastMembers(room.id)
      manager?.broadcastRoomUpdated(room.id)
      manager?.sink(room.id).emit('config.resolved', {
        proposalId: proposal.id,
        status: 'confirmed',
      })
      // 回执 + 闲聊模式自动续话：让发起人立刻知道变更已生效
      recordProposalOutcome(room, proposal, 'confirmed')
      return c.json({ proposalId: proposal.id, status: 'confirmed' as const })
    } catch (err) {
      // 目标对象已被删除/值已变化：提案置为失败，避免审批卡永久挂在房间
      repos.configProposals.resolve(proposal.id, {
        status: 'failed',
        errorKey: 'config.applyFailed',
        resolvedBy: admin.id,
      })
      manager?.sink(room.id).emit('config.resolved', {
        proposalId: proposal.id,
        status: 'failed',
        errorKey: 'config.applyFailed',
      })
      recordProposalOutcome(room, proposal, 'failed')
      throw err instanceof ConfigActionError
        ? new ResponseError(409, 'config_apply_failed', 'config.applyFailed')
        : err
    }
  })

  // 取消全局配置提案：不产生任何写入
  app.post('/api/rooms/:id/config-proposals/:proposalId/cancel', (c) => {
    const room = requireRoom(c.req.param('id'))
    const admin = requireAccountUser(c)
    if (!hasPermission(repos, admin, 'admin.settings')) {
      throw new ResponseError(403, 'forbidden', 'auth.forbidden')
    }
    const proposal = repos.configProposals.get(c.req.param('proposalId'))
    if (!proposal || proposal.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    if (proposal.status !== 'pending') {
      throw new ResponseError(409, 'config_proposal_settled', 'config.proposalSettled')
    }
    repos.configProposals.resolve(proposal.id, {
      status: 'cancelled',
      resolvedBy: admin.id,
    })
    manager?.sink(room.id).emit('config.resolved', {
      proposalId: proposal.id,
      status: 'cancelled',
    })
    recordProposalOutcome(room, proposal, 'cancelled')
    return c.body(null, 204)
  })

  app.post('/api/rooms/:id/messages', async (c) => {
    const room = requireRoom(c.req.param('id'))
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    // 在席者（房主/成员/访客）均可发言；账号记 userId，访客记席位 id
    const actor = resolveRoomActor(repos, room, c)
    const parsed = messageCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data

    // 引用必须归属同一房间：消息引用的摘录由服务端截取防伪造；
    // 文件引用只接受本房间已解析完成的工作区文档（发言附件复用同一条文档链路）
    const refs: MessageRef[] = []
    const seenHuman = new Set<string>()
    const seenDoc = new Set<string>()
    for (const input of d.refs ?? []) {
      if ('messageId' in input) {
        if (seenHuman.has(input.messageId)) continue
        seenHuman.add(input.messageId)
        const source = repos.messages.get(input.messageId)
        if (!source || source.roomId !== room.id) {
          throw new ResponseError(400, 'ref_invalid', 'room.refInvalid')
        }
        refs.push({
          kind: 'human',
          messageId: source.id,
          excerpt: extractExcerpt(source.payloadJson),
        })
        continue
      }
      if (seenDoc.has(input.docId)) continue
      seenDoc.add(input.docId)
      const doc = repos.roomDocs.get(input.docId)
      if (!doc || doc.roomId !== room.id || doc.status !== 'ready') {
        throw new ResponseError(400, 'ref_invalid', 'room.refInvalid')
      }
      refs.push({ kind: 'kb', fileId: doc.id, fileName: doc.title })
    }

    // 线程根推导：回复某消息时根 = 父消息的根（无则父自身）；
    // 显式 threadRootId 只允许与推导结果一致，防止把回复挂到陌生线程
    let threadRootId: string | null = null
    if (d.replyToId) {
      const parent = repos.messages.get(d.replyToId)
      if (!parent || parent.roomId !== room.id) {
        throw new ResponseError(400, 'ref_invalid', 'room.refInvalid')
      }
      threadRootId = parent.threadRootId ?? parent.id
      if (d.threadRootId && d.threadRootId !== threadRootId) {
        throw new ResponseError(400, 'thread_invalid', 'room.threadInvalid')
      }
    } else if (d.threadRootId) {
      const root = repos.messages.get(d.threadRootId)
      if (!root || root.roomId !== room.id) {
        throw new ResponseError(400, 'ref_invalid', 'room.refInvalid')
      }
      threadRootId = root.threadRootId ?? root.id
    }

    // 语音/视频附件必须属于本房间；图片仍走多模态的 imageAssetIds
    const attachments: MediaAttachment[] = []
    const seenAttachments = new Set<string>()
    for (const assetId of d.attachmentAssetIds ?? []) {
      if (seenAttachments.has(assetId)) continue
      seenAttachments.add(assetId)
      const asset = repos.fileAssets.get(assetId)
      const isVideo = asset?.kind.startsWith('video/') === true
      if (!asset || asset.roomId !== room.id || (asset.kind !== 'audio' && !isVideo)) {
        throw new ResponseError(400, 'ref_invalid', 'room.refInvalid')
      }
      attachments.push({
        assetId: asset.id,
        mediaKind: isVideo ? 'video' : 'audio',
        role: 'source',
        status: 'ready',
      })
    }

    // 图片只有 assetId（不含 base64），provider 层才解码进 messages
    const hasImages = !!d.imageAssetIds?.length
    const hasAttachments = attachments.length > 0
    const type: 'text' | 'quote' | 'image' = refs.length > 0
      ? 'quote'
      : !d.text && hasImages
        ? 'image'
        : 'text'
    const payload: Record<string, unknown> = { type }
    if (refs.length > 0) {
      payload.text = d.text ?? ''
      payload.refs = refs
    } else if (type === 'image') {
      payload.imageAssetIds = d.imageAssetIds
    } else {
      payload.text = d.text ?? ''
      if (hasImages) payload.imageAssetIds = d.imageAssetIds
    }
    if (hasAttachments) payload.attachments = attachments

    try {
      const row = repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: actor.kind === 'visitor' ? actor.memberId! : actor.userId!,
        type,
        payloadJson: JSON.stringify(payload),
        threadRootId,
        replyToId: d.replyToId ?? null,
        status: 'done',
        modelConfigId: null,
        personaId: null,
        searchText:
          d.text ||
          (hasImages
            ? '[图片]'
            : attachments.some((a) => a.mediaKind === 'video')
              ? '[视频]'
              : hasAttachments
                ? '[语音]'
                : ''),
        refs: refs.flatMap((r) =>
          r.kind === 'human' ? [{ refMessageId: r.messageId, excerpt: r.excerpt }] : [],
        ),
      })
      // 房间名留空：首轮对话即按内容自动起名；后台执行，不阻塞发言与接龙
      if (titleService && room.title.trim().length === 0) {
        void titleService
          .maybeGenerate(room)
          .catch((err) => console.error('[zebby-server] room title task failed:', err))
      }
      // 房间有在连会话时同步时间线（无连接时事件无人接收，跳过即可）
      const session = manager?.get(room.id)
      if (session) {
        manager!.sink(room.id).emit('message.created', { message: toMessageDto(row) })
        // 真人已发出消息 = 输入确认：清除 typing 让路标记
        if (actor.seat) {
          session.setTyping(actor.seat.id, false)
          // 发言即收回举手
          session.clearHand(actor.seat.id)
        }
      }
      // 真人插话打断主持人：先中止在途思考/半截发言，稍后按最新上下文重新受理
      if (room.mode === 'meeting' && room.facilitatorPersonaId && session) {
        session.abortPersona(room.facilitatorPersonaId)
      }
      // 真人发言后的分身应答：
      // - @ 点名优先级最高：任何模式下被点到的分身都并行立即回应；
      // - 无 @ 时自由模式按房间设置走串行接龙(round)/并行齐答(parallel)/不应答(off)；
      // - 会议模式无 @ 由主持人自动接棒，主持人可在本轮动作块里点名秘书/起草人。
      if (invoker) {
        // 全局配置工具只对"管理员发言触发"的回合开放：访客/权限不足一律不注入
        const actorId = actor.userId
        const configAccess =
          actorId !== null &&
          (() => {
            const user = repos.users.get(actorId)
            return !!user && hasPermission(repos, user, 'admin.settings')
          })()
        const mentionIds = dedupe(d.mentionPersonaIds ?? [])
        if (mentionIds.length > 0) {
          // 被点名的分身同样要按模态判定：读不了本条媒体时明确告知限制，而不是答非所问
          const targets = invoker.markMediaUnavailable(resolveInvokeTargets(room, mentionIds), {
            image: hasImages,
            video: attachments.some((a) => a.mediaKind === 'video'),
          })
          invoker.start(room, targets, 'human', { mentioned: true, configAccess, turnId: row.id })
        } else if (room.mode === 'free') {
          const settings = parseRoomSettingsJson(room.settingsJson)
          const mode = settings.autoReply ?? 'round'
          // 本条消息带了媒体时，只有声明了对应输入模态的分身才接；
          // 一对一房间不静默跳过，改为让唯一的分身说明限制并主动补人
          const needs = {
            image: hasImages,
            video: attachments.some((a) => a.mediaKind === 'video'),
          }
          const targets = invoker.eligibleTargets(room, needs)
          if (targets.length > 0) {
            if (mode === 'parallel') {
              // 并行取人上限：@ 点名走上面的分支，不受此限
              const picked = targets.slice(0, settings.parallelMax ?? 3)
              if (picked.length > 0) {
                invoker.start(room, picked, 'human', { configAccess, parallel: picked.length >= 2, turnId: row.id })
              }
            } else if (mode === 'round') invoker.startChain(room, targets, { configAccess, turnId: row.id })
          }
        } else {
          // 会议模式＝自主讨论：主持人开场并逐轮点名，发言完自动回到主持人；
          // 主持人席位空缺/归档/模型停用时降级为按座次轮流发言，不会静默吞掉真人发言
          invoker.startDiscussion(room, { configAccess, turnId: row.id })
        }
      }
      return c.json(toMessageDto(row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  // 旁观批注：议事模式专用，只作参考材料，不进时间线、不触发任何分身应答
  app.post('/api/rooms/:id/comments', async (c) => {
    const room = requireRoom(c.req.param('id'))
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    if (room.mode !== 'meeting') {
      throw new ResponseError(409, 'comment_meeting_only', 'room.commentMeetingOnly')
    }
    // 在席者（房主/成员/访客）均可批注
    const actor = requireRoomWriter(repos, room, c)
    const parsed = commentCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    // 作者名取席位名；房主未入席时回落到账号名，绝不采信前端自报
    const authorName = actor.seat?.displayName ?? c.get('user')?.username ?? '用户'
    const payload = { type: 'comment' as const, text: parsed.data.text, authorName }
    try {
      const row = repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: actor.kind === 'visitor' ? actor.memberId! : actor.userId!,
        type: 'comment',
        payloadJson: JSON.stringify(payload),
        threadRootId: null,
        replyToId: null,
        status: 'done',
        personaId: null,
        modelConfigId: null,
        // 批注只作参考，不建检索索引
        searchText: null,
      })
      if (manager?.get(room.id)) {
        manager.sink(room.id).emit('comment.created', { comment: toMessageDto(row) })
      }
      return c.json(toMessageDto(row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  // 钉住/取消钉住关键发言：仅本室房主（单机版即本机真人）；钉住项不参与压缩
  app.post('/api/rooms/:id/messages/:messageId/pin', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomHost(repos, room, c)
    const parsed = messagePinRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const target = repos.messages.get(c.req.param('messageId'))
    if (!target || target.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    if (target.status !== 'done' || (target.type !== 'text' && target.type !== 'quote')) {
      throw new ResponseError(409, 'pin_not_allowed', 'error.badRequest')
    }
    const row = repos.messages.setPinned(target.id, parsed.data.pinned)
    manager?.sink(room.id).emit('message.pinned', {
      messageId: target.id,
      pinned: parsed.data.pinned,
    })
    return c.json(toMessageDto(row!))
  })

  // ------------------------------- 花 / 番茄 -------------------------------

  /** 消息级花茄校验：只能给讨论中房间内分身的已完成发言 */
  const requireReactionTarget = (room: RoomRow, messageId: string) => {
    const target = repos.messages.get(messageId)
    if (!target || target.roomId !== room.id) {
      throw new ResponseError(404, 'not_found', 'error.notFound')
    }
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    if (target.status !== 'done' || !target.personaId) {
      throw new ResponseError(400, 'reaction_not_allowed', 'error.badRequest')
    }
    return target
  }

  // 投花/番茄：不设每人数量限制，连点连送，每次都累加
  app.put('/api/rooms/:id/messages/:messageId/reactions', async (c) => {
    const room = requireRoom(c.req.param('id'))
    const actor = requireRoomWriter(repos, room, c)
    const target = requireReactionTarget(room, c.req.param('messageId'))
    const parsed = reactionCreateRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = repos.signals.addReaction(target.id, parsed.data.kind, actor.voterKey)
    if (!result) throw new ResponseError(400, 'reaction_not_allowed', 'error.badRequest')
    manager?.sink(room.id).emit('reaction.updated', {
      messageId: target.id,
      personaId: result.personaId,
      flower: result.flower,
      tomato: result.tomato,
      totalFlowers: result.totalFlowers,
      totalTomatoes: result.totalTomatoes,
    })
    manager?.sink(room.id).emit('signal.updated', {
      personaId: result.personaId,
      flowers: result.totalFlowers,
      tomatoes: result.totalTomatoes,
    })
    return c.json({ flower: result.flower, tomato: result.tomato })
  })

  // 撤花/番茄：撤销本机最近一次同类投入（无则幂等返回当前计数）
  app.delete('/api/rooms/:id/messages/:messageId/reactions', (c) => {
    const room = requireRoom(c.req.param('id'))
    const actor = requireRoomWriter(repos, room, c)
    const target = requireReactionTarget(room, c.req.param('messageId'))
    const parsed = reactionKindQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const result = repos.signals.removeReaction(target.id, parsed.data.kind, actor.voterKey)
    if (!result) throw new ResponseError(400, 'reaction_not_allowed', 'error.badRequest')
    if (result.changed) {
      manager?.sink(room.id).emit('reaction.updated', {
        messageId: target.id,
        personaId: result.personaId,
        flower: result.flower,
        tomato: result.tomato,
        totalFlowers: result.totalFlowers,
        totalTomatoes: result.totalTomatoes,
      })
      manager?.sink(room.id).emit('signal.updated', {
        personaId: result.personaId,
        flowers: result.totalFlowers,
        tomatoes: result.totalTomatoes,
      })
    }
    return c.json({ flower: result.flower, tomato: result.tomato })
  })

  // ------------------------------- 纪要导出 -------------------------------

  app.get('/api/rooms/:id/export', (c) => {
    const room = requireRoom(c.req.param('id'))
    requireRoomPermission(repos, room, c, 'room.export')
    const format = c.req.query('format') ?? 'md'
    if (format !== 'md') {
      throw new ResponseError(400, 'unsupported_format', 'error.badRequest')
    }
    const includeSignals = c.req.query('include') === 'signals'
    const markdown = renderRoomMinutesMarkdown(repos, room, { includeSignals })

    // 不变量 14/6 导出闸：私钥文本材料不得出现在纪要里（双保险，正常路径无来源）。
    // master.key 本体是 32 字节随机二进制，无法以文本出现在 Markdown；文件名本身非秘密，
    // 红队讨论"master.key 丢失场景"不应被拦（dogfood 实测误伤）。
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(markdown)) {
      throw new ResponseError(500, 'export_secret_leak', 'error.internal')
    }

    const filename = `${room.title}-议事纪要${includeSignals ? '-含趣味统计' : ''}.md`
    return new Response(markdown, {
      status: 200,
      headers: {
        'content-type': 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'cache-control': 'no-store',
      },
    })
  })

  app.post('/api/rooms/:id/invoke', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    if (!invoker) {
      return errorEnvelope(c, 503, 'real_time_unavailable', 'error.internal')
    }
    // 预算硬顶第一道闸的 HTTP 面：已触顶直接 409，不受理任何新发言
    if (invoker.precheck(room) !== null) {
      throw new ResponseError(409, 'budget_exceeded', 'room.budgetExceeded')
    }
    const parsed = invokeRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }

    // 在席分身（未退席）是唯一可触发集合
    const personaSeats = repos.roomMembers
      .listByRoom(room.id)
      .filter((m) => m.memberKind === 'persona' && m.personaId !== null)

    let wantedIds: string[]
    if (parsed.data.target === 'all') {
      wantedIds = personaSeats.map((m) => m.personaId!)
    } else if (parsed.data.target === 'personas') {
      wantedIds = parsed.data.personaIds
      for (const id of wantedIds) {
        if (!personaSeats.some((m) => m.personaId === id)) {
          throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
        }
      }
    } else {
      const key = parsed.data.keyword.replace(/^@+/, '').trim().toLowerCase()
      wantedIds = personaSeats
        .map((m) => m.personaId!)
        .filter((id) => repos.personas.get(id)?.nameKey === key)
    }

    const targets = resolveInvokeTargets(room, wantedIds)
    if (targets.length === 0) {
      throw new ResponseError(400, 'invoke_no_target', 'room.invokeNoTarget')
    }

    const accepted = invoker.start(room, targets)
    if (accepted.length === 0) {
      // 受理竞态：房间在校验后被关闭
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    return c.json({ invokeIds: accepted }, 202)
  })

  // 真中止：透传到进行中请求的 AbortController，半截草稿由发言链路收口
  app.post('/api/rooms/:id/abort', async (c) => {
    const room = requireRoom(c.req.param('id'))
    requireAccountUser(c)
    const parsed = abortRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const session = manager?.get(room.id)
    if (!session) return c.json({ aborted: [] })
    const aborted =
      parsed.data.invokeId !== undefined && parsed.data.invokeId !== null
        ? session.abortInvoke(parsed.data.invokeId)
          ? [parsed.data.invokeId]
          : []
        : session.abortAll().map((i) => i.invokeId)
    return c.json({ aborted })
  })

  /* --------------------------------- 头像 --------------------------------- */

  app.post('/api/assets/avatar', async (c) => {
    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const file = form.get('file')
    if (!(file instanceof File)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    if (file.size > AVATAR_MAX_BYTES) {
      return errorEnvelope(c, 413, 'payload_too_large', 'asset.tooLarge')
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const kind = sniffImage(bytes)
    if (!kind) {
      return errorEnvelope(c, 415, 'unsupported_media_type', 'asset.notImage')
    }
    const asset = repos.fileAssets.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      path: '',
      kind: `avatar/${kind.ext}`,
      size: bytes.length,
      sha256: sha256Hex(bytes),
    })
    const path = saveAvatarFile(avatarsDir, asset.id, bytes, kind)
    repos.fileAssets.updatePath(asset.id, path)
    return c.json(
      avatarAssetSchema.parse({ id: asset.id, url: `/api/assets/${asset.id}`, size: bytes.length }),
      201,
    )
  })

  /* --------------------------------- 聊天图片 --------------------------------- */

  const imagesDir = join(dirname(avatarsDir), 'images')

  app.post('/api/assets/images', async (c) => {
    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    const file = form.get('file')
    if (!(file instanceof File)) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest')
    }
    if (file.size > CHAT_IMAGE_MAX_BYTES) {
      return errorEnvelope(c, 413, 'payload_too_large', 'asset.tooLarge')
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const kind = sniffImage(bytes)
    if (!kind) {
      return errorEnvelope(c, 415, 'unsupported_media_type', 'asset.notImage')
    }
    const asset = repos.fileAssets.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      path: '',
      kind: `image/${kind.ext}`,
      size: bytes.length,
      sha256: sha256Hex(bytes),
    })
    mkdirSync(imagesDir, { recursive: true })
    const path = join(imagesDir, `${asset.id}.${kind.ext}`)
    writeFileSync(path, bytes)
    repos.fileAssets.updatePath(asset.id, path)
    return c.json(
      {
        id: asset.id,
        url: `/api/assets/${asset.id}`,
        size: bytes.length,
        kind: asset.kind,
        mime: kind.mime,
      },
      201,
    )
  })

  app.get('/api/assets/:id', (c) => {
    const asset = repos.fileAssets.get(c.req.param('id'))
    if (!asset || asset.status !== 'ready' || !asset.path) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    let bytes: Buffer
    try {
      bytes = readFileSync(asset.path)
    } catch {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    // 扩展名以落盘路径为准：kind 只记大类（image / audio / video），分不出容器格式。
    // 语音可能是 webm / ogg / mp4 / mp3 / wav，MIME 报错会让手机浏览器直接拒播
    // （桌面浏览器会猜内容，所以这个 bug 只在移动端暴露）。
    const ext = asset.path.split('.').pop()?.toLowerCase() ?? ''
    const isVideo = asset.kind.startsWith('video')
    const mimeMap: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      opus: 'audio/ogg',
      webm: isVideo ? 'video/webm' : 'audio/webm',
      m4a: 'audio/mp4',
      mp4: isVideo ? 'video/mp4' : 'audio/mp4',
      mov: 'video/quicktime',
      mkv: 'video/x-matroska',
      aac: 'audio/aac',
      pdf: 'application/pdf',
    }
    const mime = mimeMap[ext] ?? 'application/octet-stream'

    // iOS Safari 与微信内置浏览器必须先发 Range 探测请求、拿到 206 才肯播；
    // 只回 200 全量会表现为「点了没反应」，进度条拖动也会失效。
    const total = bytes.length
    const baseHeaders: Record<string, string> = {
      'content-type': mime,
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=31536000, immutable',
    }
    const rangeHeader = c.req.header('range')
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
      if (match) {
        const start = match[1] ? Number(match[1]) : 0
        const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
        if (Number.isFinite(start) && start <= end && start < total) {
          const slice = bytes.subarray(start, end + 1)
          return new Response(new Uint8Array(slice), {
            status: 206,
            headers: {
              ...baseHeaders,
              'content-range': `bytes ${start}-${end}/${total}`,
              'content-length': String(slice.length),
            },
          })
        }
      }
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'content-range': `bytes */${total}` },
      })
    }
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { ...baseHeaders, 'content-length': String(total) },
    })
  })

  return app
}

/** 去重并保持首次出现顺序 */
function dedupe<T>(items: T[]): T[] {
  return [...new Set(items)]
}

/** 工作区文档标题：只取文件名主体、去掉控制字符，超长截断；空名回落为 untitled */
function sanitizeDocTitle(name: string | undefined): string {
  const base = (name ?? '').split(/[/\\]/).pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return cleaned.slice(0, ROOM_DOC_TITLE_MAX) || 'untitled'
}

/** settings 口袋读取：历史脏数据/损坏 JSON 一律视为空口袋 */
function safeSettingsJson(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const EXCERPT_MAX = 500

/** 线程浮层一次取回复上限（v0.1 不分页） */
const THREAD_LIMIT = 200

/** 引用摘录由服务端从消息载荷原文截取（仅 text/quote 有正文） */
function extractExcerpt(payloadJson: string): string {
  try {
    const payload: unknown = JSON.parse(payloadJson)
    const text =
      payload && typeof payload === 'object' && 'text' in payload
        ? String((payload as { text: unknown }).text ?? '')
        : ''
    return text.slice(0, EXCERPT_MAX)
  } catch {
    return ''
  }
}