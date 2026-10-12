import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { createCipher, type SecretCipher } from '@zebby/model-gateway'
import { createApp } from '../src/app.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

let openedDbs: OpenedDatabase[] = []
let dbPaths: string[] = []
let fixtureServers: Array<{ stop: () => void }> = []
afterEach(() => {
  for (const s of fixtureServers) s.stop()
  fixtureServers = []
  for (const db of openedDbs) db.close()
  openedDbs = []
  // Windows 下 WAL 句柄释放可能滞后：逐文件尽力清理，不因此判失败
  for (const p of dbPaths) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(p + suffix, { force: true })
      } catch {
        // 临时文件清理失败不影响测试结论
      }
    }
  }
  dbPaths = []
})

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache',
}

function setup() {
  const dbPath = join(tmpdir(), `zebby-server-${randomUUID()}.db`)
  const opened = openDatabase({ path: dbPath })
  openedDbs.push(opened)
  dbPaths.push(dbPath)
  const repos = createRepositories(opened.db)
  const cipher: SecretCipher = createCipher(Buffer.from('k'.repeat(32)))
  const avatarsDir = join(tmpdir(), `zebby-avatars-${randomUUID()}`)
  const app = createApp({ repos, cipher, avatarsDir })
  const ws = repos.workspaces.create({ name: '测试工作区' })

  const makeConfig = (params: {
    protocol: 'openai_compatible' | 'ollama'
    baseUrl: string
    apiKey?: string | null
  }) =>
    repos.modelConfigs.create({
      workspaceId: ws.id,
      name: '测试配置',
      protocol: params.protocol,
      baseUrl: params.baseUrl,
      modelName: 'test-model',
      apiKeyEncrypted: params.apiKey ? cipher.encrypt(params.apiKey) : null,
      keyEncVersion: cipher.version,
    })

  const fixture = (handler: (req: Request) => Response | Promise<Response>) => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler })
    fixtureServers.push({ stop: () => server.stop(true) })
    return `http://127.0.0.1:${server.port}`
  }

  return { app: asAuthedApp(app, seedAccountSession(repos)), makeConfig, fixture }
}

describe('POST /api/model-configs/:id/test', () => {
  test('配置不存在 → 404 错误信封', async () => {
    const env = setup()
    const res = await env.app.request('/api/model-configs/no-such-id/test', { method: 'POST' })
    expect(res.status).toBe(404)
    const body: any = await res.json()
    expect(body.error.code).toBe('not_found')
  })

  test('OpenAI 兼容配置试呼成功：回传 usage，响应体零密钥', async () => {
    const env = setup()
    const upstream = env.fixture(async (req) => {
      // 服务端必须收到解密后的 Bearer 头
      expect(req.headers.get('authorization')).toBe('Bearer sk-secret-xyz')
      const body =
        `data: ${JSON.stringify({ choices: [{ delta: { content: '在' } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\n` +
        'data: [DONE]\n\n'
      return new Response(body, { headers: SSE_HEADERS })
    })
    const cfg = env.makeConfig({
      protocol: 'openai_compatible',
      baseUrl: upstream,
      apiKey: 'sk-secret-xyz',
    })

    const res = await env.app.request(`/api/model-configs/${cfg.id}/test`, { method: 'POST' })
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body).toMatchObject({
      ok: true,
      tokensIn: 3,
      tokensOut: 1,
      estimated: false,
    })
    expect(typeof body.latencyMs).toBe('number')
    expect(JSON.stringify(body)).not.toContain('sk-secret-xyz')
  })

  test('上游 401：ok=false + errorKey，响应不回显密钥', async () => {
    const env = setup()
    const upstream = env.fixture(
      () =>
        new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const cfg = env.makeConfig({
      protocol: 'openai_compatible',
      baseUrl: upstream,
      apiKey: 'sk-secret-xyz',
    })

    const res = await env.app.request(`/api/model-configs/${cfg.id}/test`, { method: 'POST' })
    const body: any = await res.json()
    expect(res.status).toBe(200)
    expect(body.ok).toBe(false)
    expect(body.errorKey).toBe('model.auth_failed')
    expect(JSON.stringify(body)).not.toContain('sk-secret-xyz')
  })

  test('Ollama 配置（无 key）试呼成功', async () => {
    const env = setup()
    const upstream = env.fixture(() => {
      const body =
        JSON.stringify({ message: { content: '嗯' } }) +
        '\n' +
        JSON.stringify({ done: true, prompt_eval_count: 2, eval_count: 1 }) +
        '\n'
      return new Response(body, { headers: { 'content-type': 'application/json' } })
    })
    const cfg = env.makeConfig({ protocol: 'ollama', baseUrl: upstream, apiKey: null })

    const res = await env.app.request(`/api/model-configs/${cfg.id}/test`, { method: 'POST' })
    const body: any = await res.json()
    expect(body).toMatchObject({ ok: true, tokensIn: 2, tokensOut: 1, estimated: false })
  })
})
