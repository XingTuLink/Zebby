import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import {
  HISTORY_LIMIT_DEFAULT,
  PROTOCOL_VERSION,
  avatarAssetSchema,
  healthResponseSchema,
  historyQuerySchema,
  abortRequestSchema,
  invokeRequestSchema,
  messageCreateSchema,
  modelConfigCreateSchema,
  modelConfigPatchSchema,
  modelProbeResultSchema,
  personaCreateSchema,
  personaPatchSchema,
  profileUpdateSchema,
  roomCreateSchema,
  roomPatchSchema,
  type MessageRef,
} from '@zebby/shared'
import {
  ForeignKeyViolationError,
  UniqueViolationError,
  type ModelConfigPatch,
  type Repositories,
  type RoomRow,
} from '@zebby/db'
import { probeConnection, type SecretCipher } from '@zebby/model-gateway'
import {
  AVATAR_MAX_BYTES,
  saveAvatarFile,
  sha256Hex,
  sniffImage,
} from './assets.js'
import { DEFAULT_WORKSPACE_ID, LOCAL_PROFILE_ID } from './domain.js'
import {
  toMessageDto,
  toModelConfigDto,
  toPersonaDto,
  toProfileDto,
  toRoomDto,
  toRoomMemberDto,
  toRoomSummaryDto,
} from './serializers.js'
import type { RoomSessionManager } from './session/room-session.js'
import type { InvokeService, InvokeTarget } from './speech/invoke.js'

export interface AppDeps {
  repos: Repositories
  cipher: SecretCipher
  avatarsDir: string
  /** WS 枢纽提供时，房间关闭/变更走会话管理器以联动实时层 */
  manager?: RoomSessionManager
  /** 发言主链路服务；缺失时 invoke 路由返回 503 */
  invoker?: InvokeService
}

type EnvelopeDetail = unknown

function errorEnvelope(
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
class ResponseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly messageKey: string,
  ) {
    super(messageKey)
    this.name = 'ResponseError'
  }
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

export function createApp({ repos, cipher, avatarsDir, manager, invoker }: AppDeps): Hono {
  const app = new Hono()

  app.onError((err, c) => {
    if (err instanceof ResponseError) {
      return errorEnvelope(c, err.status as ContentfulStatusCode, err.code, err.messageKey)
    }
    console.error('[zebby-server] unhandled:', err)
    return errorEnvelope(c, 500, 'internal_error', 'error.internal')
  })

  const requireRoom = (id: string): RoomRow => {
    const room = repos.rooms.get(id)
    if (!room) throw new ResponseError(404, 'not_found', 'error.notFound')
    return room
  }

  const detailMembers = (roomId: string) =>
    repos.roomMembers.listByRoom(roomId).map(toRoomMemberDto)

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
    return c.json(toProfileDto(repos.userProfiles.upsert(LOCAL_PROFILE_ID)))
  })

  app.put('/api/profile', async (c) => {
    const parsed = profileUpdateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    return c.json(toProfileDto(repos.userProfiles.upsert(LOCAL_PROFILE_ID, parsed.data)))
  })

  /* ------------------------------- 模型配置 ------------------------------- */

  app.get('/api/model-configs', (c) => {
    // listByWorkspace 已剔除密钥字段
    return c.json(repos.modelConfigs.listByWorkspace(DEFAULT_WORKSPACE_ID).map(toModelConfigDto))
  })

  app.post('/api/model-configs', async (c) => {
    const parsed = modelConfigCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data
    try {
      const { apiKeyEncrypted: _omit, ...safe } = repos.modelConfigs.create({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: d.name,
        protocol: d.protocol,
        baseUrl: d.baseUrl,
        modelName: d.modelName,
        apiKeyEncrypted: d.apiKey ? cipher.encrypt(d.apiKey) : null,
        keyEncVersion: d.apiKey ? cipher.version : 0,
        priceInputPerMtok: d.priceInputPerMtok,
        priceOutputPerMtok: d.priceOutputPerMtok,
        enabled: d.enabled,
      })
      return c.json(toModelConfigDto(safe), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.patch('/api/model-configs/:id', async (c) => {
    const parsed = modelConfigPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (!repos.modelConfigs.get(c.req.param('id'))) {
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
      ...(d.enabled !== undefined ? { enabled: d.enabled } : {}),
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
      return c.json(toModelConfigDto(repos.modelConfigs.update(c.req.param('id'), patch)!))
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.delete('/api/model-configs/:id', (c) => {
    try {
      return c.body(null, repos.modelConfigs.delete(c.req.param('id')) ? 204 : 404)
    } catch (err) {
      if (err instanceof ForeignKeyViolationError) {
        return errorEnvelope(c, 409, 'in_use', 'model.configInUse')
      }
      throw err
    }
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
    const result = await probeConnection({
      protocol: row.protocol,
      baseUrl: row.baseUrl,
      modelName: row.modelName,
      apiKey,
    })
    return c.json(modelProbeResultSchema.parse(result))
  })

  /* --------------------------------- 分身 --------------------------------- */

  app.get('/api/personas', (c) => {
    return c.json(repos.personas.list(DEFAULT_WORKSPACE_ID).map(toPersonaDto))
  })

  app.post('/api/personas', async (c) => {
    const parsed = personaCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    try {
      const row = repos.personas.create({ workspaceId: DEFAULT_WORKSPACE_ID, ...parsed.data })
      return c.json(toPersonaDto(row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.patch('/api/personas/:id', async (c) => {
    const parsed = personaPatchSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    if (!repos.personas.get(c.req.param('id'))) {
      return errorEnvelope(c, 404, 'not_found', 'error.notFound')
    }
    try {
      return c.json(toPersonaDto(repos.personas.update(c.req.param('id'), parsed.data)!))
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.delete('/api/personas/:id', (c) => {
    // 归档而非物理删除：历史消息外键与花茄累计保留，归档后同名可重建
    return c.body(null, repos.personas.archive(c.req.param('id')) ? 204 : 404)
  })

  /* --------------------------------- 房间 --------------------------------- */

  app.get('/api/rooms', (c) => {
    return c.json({
      rooms: repos.rooms
        .listByWorkspace(DEFAULT_WORKSPACE_ID)
        .map(toRoomSummaryDto),
    })
  })

  app.post('/api/rooms', async (c) => {
    const parsed = roomCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data

    // 入座分身必须存在且未归档（去重，保持席位顺序）
    const personas = dedupe(d.personaIds).map((id) => {
      const p = repos.personas.get(id)
      if (!p || p.workspaceId !== DEFAULT_WORKSPACE_ID || p.archivedAt) {
        throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
      }
      return p
    })

    const room = repos.rooms.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      title: d.title,
      mode: d.mode,
      template: null,
      enabledClerk: false,
      enabledFacilitator: false,
      enabledDraftsperson: false,
      facilitatorPersonaId: null,
      budgetTokens: d.budgetTokens ?? null,
      budgetCost: d.budgetCost ?? null,
      maxRounds: d.maxRounds ?? null,
      settingsJson: JSON.stringify(d.settings ?? {}),
      createdBy: LOCAL_PROFILE_ID,
    })

    // 单机单用户：本地真人固定在席（真人不发起模型调用，costOwnerRef 以空串占位）
    const profile = repos.userProfiles.upsert(LOCAL_PROFILE_ID)
    try {
      repos.roomMembers.create({
        roomId: room.id,
        memberKind: 'human',
        personaId: null,
        userId: LOCAL_PROFILE_ID,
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
          seatRole: null,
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

  app.patch('/api/rooms/:id', async (c) => {
    const room = requireRoom(c.req.param('id'))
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
    const updated = repos.rooms.patch(room.id, {
      ...(d.title !== undefined ? { title: d.title } : {}),
      ...(d.budgetTokens !== undefined ? { budgetTokens: d.budgetTokens } : {}),
      ...(d.budgetCost !== undefined ? { budgetCost: d.budgetCost } : {}),
      ...(d.maxRounds !== undefined ? { maxRounds: d.maxRounds } : {}),
      ...(settingsJson !== undefined ? { settingsJson } : {}),
    })!
    manager?.broadcastRoomUpdated(room.id)
    return c.json({ room: toRoomDto(updated), members: detailMembers(room.id) })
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

  app.post('/api/rooms/:id/messages', async (c) => {
    const room = requireRoom(c.req.param('id'))
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    const parsed = messageCreateSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return errorEnvelope(c, 400, 'bad_request', 'error.badRequest', parsed.error.issues)
    }
    const d = parsed.data

    // 引用必须归属同一房间；摘录一律由服务端从原文截取，防伪造
    const refs: MessageRef[] = []
    for (const refId of dedupe((d.refs ?? []).map((r) => r.messageId))) {
      const source = repos.messages.get(refId)
      if (!source || source.roomId !== room.id) {
        throw new ResponseError(400, 'ref_invalid', 'room.refInvalid')
      }
      refs.push({ kind: 'human', messageId: source.id, excerpt: extractExcerpt(source.payloadJson) })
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

    const type = refs.length > 0 ? ('quote' as const) : ('text' as const)
    const payload =
      refs.length > 0 ? { type, text: d.text, refs } : { type, text: d.text }

    try {
      const row = repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: LOCAL_PROFILE_ID,
        type,
        payloadJson: JSON.stringify(payload),
        threadRootId,
        replyToId: d.replyToId ?? null,
        status: 'done',
        modelConfigId: null,
        personaId: null,
        searchText: d.text,
        refs: refs.flatMap((r) =>
          r.kind === 'human' ? [{ refMessageId: r.messageId, excerpt: r.excerpt }] : [],
        ),
      })
      // 房间有在连会话时同步时间线（无连接时事件无人接收，跳过即可）
      const session = manager?.get(room.id)
      if (session) {
        manager!.sink(room.id).emit('message.created', { message: toMessageDto(row) })
        // 真人已发出消息 = 输入确认：清除 typing 让路标记
        const me = repos.roomMembers
          .listByRoom(room.id)
          .find((m) => m.userId === LOCAL_PROFILE_ID)
        if (me) session.setTyping(me.id, false)
      }
      return c.json(toMessageDto(row), 201)
    } catch (err) {
      throw mapConstraint(err)
    }
  })

  app.post('/api/rooms/:id/invoke', async (c) => {
    const room = requireRoom(c.req.param('id'))
    if (room.status !== 'open') {
      throw new ResponseError(409, 'room_not_open', 'room.notOpen')
    }
    if (!invoker) {
      return errorEnvelope(c, 503, 'real_time_unavailable', 'error.internal')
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

    const targets: InvokeTarget[] = []
    for (const personaId of dedupe(wantedIds)) {
      const persona = repos.personas.get(personaId)
      const seat = personaSeats.find((m) => m.personaId === personaId)
      if (!persona || !seat || persona.archivedAt) {
        throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
      }
      const config = repos.modelConfigs.get(persona.modelConfigId)
      if (!config || !config.enabled) {
        throw new ResponseError(400, 'persona_unavailable', 'room.personaUnavailable')
      }
      targets.push({ persona, config })
    }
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
    const mime =
      asset.kind === 'avatar/png'
        ? 'image/png'
        : asset.kind === 'avatar/webp'
          ? 'image/webp'
          : 'image/jpeg'
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': mime,
        'cache-control': 'private, max-age=31536000, immutable',
      },
    })
  })

  return app
}

/** 去重并保持首次出现顺序 */
function dedupe<T>(items: T[]): T[] {
  return [...new Set(items)]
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

function mapConstraint(err: unknown): Error {
  if (err instanceof UniqueViolationError) {
    return new ResponseError(409, 'conflict', 'error.duplicate')
  }
  if (err instanceof ForeignKeyViolationError) {
    return new ResponseError(409, 'reference', 'error.reference')
  }
  return err instanceof Error ? err : new Error(String(err))
}
