import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { createCipher, type SecretCipher } from '@zebby/model-gateway'
import { createApp } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

let openedDbs: OpenedDatabase[] = []
let dbPaths: string[] = []
let fixtureServers: Array<{ stop: () => void }> = []
afterEach(() => {
  for (const s of fixtureServers) s.stop()
  fixtureServers = []
  for (const db of openedDbs) db.close()
  openedDbs = []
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
  const dbPath = join(tmpdir(), `zebby-refine-${randomUUID()}.db`)
  const opened = openDatabase({ path: dbPath })
  openedDbs.push(opened)
  dbPaths.push(dbPath)
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  const cipher: SecretCipher = createCipher(Buffer.from('k'.repeat(32)))
  const avatarsDir = join(tmpdir(), `zebby-refine-avatars-${randomUUID()}`)
  const app = createApp({ repos, cipher, avatarsDir })

  const makeConfig = (params: { enabled?: boolean; baseUrl?: string } = {}) =>
    repos.modelConfigs.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '测试配置',
      protocol: 'openai_compatible',
      baseUrl: params.baseUrl ?? 'http://127.0.0.1:9',
      modelName: 'test-model',
      apiKeyEncrypted: null,
      keyEncVersion: 0,
      enabled: params.enabled ?? true,
    })

  const fixture = (handler: (req: Request) => Response | Promise<Response>) => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler })
    fixtureServers.push({ stop: () => server.stop(true) })
    return `http://127.0.0.1:${server.port}`
  }

  return { app: asAuthedApp(app, seedAccountSession(repos)), makeConfig, fixture }
}

async function jsonOk(app: ReturnType<typeof createApp>, path: string, init?: RequestInit) {
  const res = await app.request(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await res.text()
  return { status: res.status, body: text ? (JSON.parse(text) as any) : null }
}

function sse(content: string) {
  return (
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 9 } })}\n\n` +
    'data: [DONE]\n\n'
  )
}

describe('模型配置默认标记', () => {
  test('首个配置自动默认；后续不默认；PATCH 可唯一转移；可显式取消', async () => {
    const { app } = setup()

    const first = await jsonOk(app, '/api/model-configs', {
      method: 'POST',
      body: JSON.stringify({
        name: 'A',
        protocol: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        modelName: 'a',
      }),
    })
    expect(first.status).toBe(201)
    expect(first.body.isDefault).toBe(true)

    const second = await jsonOk(app, '/api/model-configs', {
      method: 'POST',
      body: JSON.stringify({
        name: 'B',
        protocol: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        modelName: 'b',
      }),
    })
    expect(second.body.isDefault).toBe(false)

    const moved = await jsonOk(app, `/api/model-configs/${second.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isDefault: true }),
    })
    expect(moved.status).toBe(200)
    expect(moved.body.isDefault).toBe(true)

    let list = await jsonOk(app, '/api/model-configs')
    const defaults = list.body.filter((m: any) => m.isDefault)
    expect(defaults).toHaveLength(1)
    expect(defaults[0].id).toBe(second.body.id)
    expect(list.body.find((m: any) => m.id === first.body.id).isDefault).toBe(false)

    // 显式取消默认：允许出现「无默认」状态
    const cleared = await jsonOk(app, `/api/model-configs/${second.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isDefault: false }),
    })
    expect(cleared.body.isDefault).toBe(false)
    list = await jsonOk(app, '/api/model-configs')
    expect(list.body.some((m: any) => m.isDefault)).toBe(false)
  })

  test('首个配置显式 isDefault=false 时尊重指定值，不强制默认', async () => {
    const { app } = setup()
    const created = await jsonOk(app, '/api/model-configs', {
      method: 'POST',
      body: JSON.stringify({
        name: 'A',
        protocol: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        modelName: 'a',
        isDefault: false,
      }),
    })
    expect(created.body.isDefault).toBe(false)
  })
})

describe('POST /api/personas/refine-personality', () => {
  test('成功：SSE 文本聚合后去空白返回', async () => {
    const env = setup()
    const upstream = env.fixture(
      () => new Response(sse('  你是冷静的评审者。  '), { headers: SSE_HEADERS }),
    )
    const cfg = env.makeConfig({ baseUrl: upstream })

    const r = await jsonOk(env.app, '/api/personas/refine-personality', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: cfg.id, name: '点点', personality: '冷静' }),
    })
    expect(r.status).toBe(200)
    expect(r.body.personality).toBe('你是冷静的评审者。')
  })

  test('name 与 personality 全空 → 400', async () => {
    const env = setup()
    const cfg = env.makeConfig()
    const r = await jsonOk(env.app, '/api/personas/refine-personality', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: cfg.id }),
    })
    expect(r.status).toBe(400)
    expect(r.body.error.code).toBe('bad_request')
  })

  test('模型配置不存在 → 404', async () => {
    const env = setup()
    const r = await jsonOk(env.app, '/api/personas/refine-personality', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: 'missing', personality: '草稿' }),
    })
    expect(r.status).toBe(404)
    expect(r.body.error.code).toBe('not_found')
  })

  test('已停用配置 → 409', async () => {
    const env = setup()
    const cfg = env.makeConfig({ enabled: false })
    const r = await jsonOk(env.app, '/api/personas/refine-personality', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: cfg.id, personality: '草稿' }),
    })
    expect(r.status).toBe(409)
    expect(r.body.error.code).toBe('config_disabled')
  })

  test('上游错误帧 → 502 错误信封', async () => {
    const env = setup()
    const upstream = env.fixture(
      () =>
        new Response(`data: ${JSON.stringify({ error: { message: 'boom' } })}\n\n`, {
          headers: SSE_HEADERS,
        }),
    )
    const cfg = env.makeConfig({ baseUrl: upstream })
    const r = await jsonOk(env.app, '/api/personas/refine-personality', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: cfg.id, personality: '草稿' }),
    })
    expect(r.status).toBe(502)
  })
})
