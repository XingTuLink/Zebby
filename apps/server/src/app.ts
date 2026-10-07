import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import {
  PROTOCOL_VERSION,
  avatarAssetSchema,
  healthResponseSchema,
  modelConfigCreateSchema,
  modelConfigPatchSchema,
  modelProbeResultSchema,
  personaCreateSchema,
  personaPatchSchema,
  profileUpdateSchema,
} from '@zebby/shared'
import {
  ForeignKeyViolationError,
  UniqueViolationError,
  type ModelConfigPatch,
  type Repositories,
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
  toModelConfigDto,
  toPersonaDto,
  toProfileDto,
} from './serializers.js'

export interface AppDeps {
  repos: Repositories
  cipher: SecretCipher
  avatarsDir: string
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

export function createApp({ repos, cipher, avatarsDir }: AppDeps): Hono {
  const app = new Hono()

  app.onError((err, c) => {
    if (err instanceof ResponseError) {
      return errorEnvelope(c, err.status as ContentfulStatusCode, err.code, err.messageKey)
    }
    console.error('[zebby-server] unhandled:', err)
    return errorEnvelope(c, 500, 'internal_error', 'error.internal')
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

function mapConstraint(err: unknown): Error {
  if (err instanceof UniqueViolationError) {
    return new ResponseError(409, 'conflict', 'error.duplicate')
  }
  if (err instanceof ForeignKeyViolationError) {
    return new ResponseError(409, 'reference', 'error.reference')
  }
  return err instanceof Error ? err : new Error(String(err))
}
