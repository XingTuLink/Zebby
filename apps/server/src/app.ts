import { Hono } from 'hono'
import { PROTOCOL_VERSION, healthResponseSchema, modelProbeResultSchema } from '@zebby/shared'
import type { Repositories } from '@zebby/db'
import { probeConnection, type SecretCipher } from '@zebby/model-gateway'

export interface AppDeps {
  repos: Repositories
  cipher: SecretCipher
}

/** 构造 HTTP 应用：路由只依赖注入的仓储与加密封装，便于测试 */
export function createApp({ repos, cipher }: AppDeps): Hono {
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

  // 连通性 + 计费探测：解密在出口完成，响应与日志均不含密钥
  app.post('/api/model-configs/:id/test', async (c) => {
    const row = repos.modelConfigs.get(c.req.param('id'))
    if (!row) {
      return c.json(
        { error: { code: 'not_found', messageKey: 'error.notFound' } },
        404,
      )
    }
    let apiKey: string | null = null
    if (row.apiKeyEncrypted) {
      try {
        apiKey = cipher.decrypt(row.apiKeyEncrypted)
      } catch {
        return c.json(
          { error: { code: 'key_unseal_failed', messageKey: 'model.keyUnsealFailed' } },
          500,
        )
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

  return app
}
