import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
} from '@zebby/db'
import { createCipher, type SecretCipher } from '@zebby/model-gateway'
import { createApp } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

let openedDbs: OpenedDatabase[] = []
let dbPaths: string[] = []
let avatarDirs: string[] = []
afterEach(() => {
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
  for (const d of avatarDirs) rmSync(assertSafeRemovalPath(d), { recursive: true, force: true })
  avatarDirs = []
})

function setup(): { app: ReturnType<typeof createApp>; repos: ReturnType<typeof createRepositories> } {
  const dbPath = join(tmpdir(), `zebby-m3-${randomUUID()}.db`)
  const opened = openDatabase({ path: dbPath })
  openedDbs.push(opened)
  dbPaths.push(dbPath)
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  const cipher: SecretCipher = createCipher(Buffer.from('k'.repeat(32)))
  const avatarsDir = join(tmpdir(), `zebby-m3-avatars-${randomUUID()}`)
  avatarDirs.push(avatarsDir)
  const app = createApp({ repos, cipher, avatarsDir })
  return { app: asAuthedApp(app, seedAccountSession(repos)), repos }
}

async function jsonOk(app: ReturnType<typeof createApp>, path: string, init?: RequestInit) {
  const res = await app.request(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await res.text()
  return { status: res.status, body: text ? (JSON.parse(text) as any) : null }
}

/** 1x1 透明 PNG */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

describe('本人资料', () => {
  test('GET 自动建行；PUT 更新并回传，往返字段一致', async () => {
    const { app } = setup()
    const got = await jsonOk(app, '/api/profile')
    expect(got.status).toBe(200)
    expect(got.body.id).toBe('local')

    const put = await jsonOk(app, '/api/profile', {
      method: 'PUT',
      body: JSON.stringify({
        displayName: '栈上月明',
        bio: '做评审工具的',
        contact: '@zebby',
        contactVisibility: 'private',
        avatarKind: 'default',
        avatarRef: 'default:zebra-1',
      }),
    })
    expect(put.status).toBe(200)
    expect(put.body).toMatchObject({
      displayName: '栈上月明',
      bio: '做评审工具的',
      contactVisibility: 'private',
      avatarRef: 'default:zebra-1',
    })

    const again = await jsonOk(app, '/api/profile')
    expect(again.body.displayName).toBe('栈上月明')
  })

  test('非法载荷 400 错误信封', async () => {
    const { app } = setup()
    const r = await jsonOk(app, '/api/profile', {
      method: 'PUT',
      body: JSON.stringify({ contactVisibility: 'weird' }),
    })
    expect(r.status).toBe(400)
    expect(r.body.error.code).toBe('bad_request')
  })
})

describe('模型配置 CRUD 与零密钥泄露', () => {
  test('创建→列表→改名→换钥→清钥→删除：响应永不携带密文', async () => {
    const { app, repos } = setup()

    const created = await jsonOk(app, '/api/model-configs', {
      method: 'POST',
      body: JSON.stringify({
        name: 'DeepSeek',
        protocol: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1',
        modelName: 'ds-test',
        apiKey: 'sk-leak-check-0001',
        priceInputPerMtok: 2,
        priceOutputPerMtok: 8,
      }),
    })
    expect(created.status).toBe(201)
    expect(JSON.stringify(created.body)).not.toContain('sk-leak-check')
    expect(created.body).not.toHaveProperty('apiKeyEncrypted')
    expect(created.body).toMatchObject({ name: 'DeepSeek', priceInputPerMtok: 2 })
    const id = created.body.id

    // 库里存的是密文
    const stored = repos.modelConfigs.get(id)!
    expect(stored.apiKeyEncrypted).toBeTruthy()
    expect(stored.apiKeyEncrypted).not.toContain('sk-leak-check')
    expect(stored.keyEncVersion).toBe(1)

    const list = await jsonOk(app, '/api/model-configs')
    expect(list.status).toBe(200)
    expect(list.body).toHaveLength(1)
    expect(JSON.stringify(list.body)).not.toContain('sk-leak-check')
    expect(list.body[0]).not.toHaveProperty('apiKeyEncrypted')

    const patched = await jsonOk(app, `/api/model-configs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'DeepSeek-Pro' }),
    })
    expect(patched.body.name).toBe('DeepSeek-Pro')
    expect(patched.body).not.toHaveProperty('apiKeyEncrypted')

    const newSealed = repos.modelConfigs.get(id)!.apiKeyEncrypted!
    const key2 = await jsonOk(app, `/api/model-configs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ apiKey: 'sk-leak-check-0002' }),
    })
    expect(key2.status).toBe(200)
    expect(repos.modelConfigs.get(id)!.apiKeyEncrypted).not.toBe(newSealed)

    await jsonOk(app, `/api/model-configs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ apiKey: null }),
    })
    expect(repos.modelConfigs.get(id)!.apiKeyEncrypted).toBeNull()

    const del = await app.request(`/api/model-configs/${id}`, { method: 'DELETE' })
    expect(del.status).toBe(204)
    expect(await jsonOk(app, '/api/model-configs').then((r) => r.body)).toHaveLength(0)
  })

  test('被未归档分身引用的配置拒绝归档；分身归档后可归档、恢复', async () => {
    const { app, repos } = setup()
    const cfg = await jsonOk(app, '/api/model-configs', {
      method: 'POST',
      body: JSON.stringify({
        name: 'M',
        protocol: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        modelName: 'q2',
      }),
    })
    const persona = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: cfg.body.id, name: '点点' }),
    })

    // 活跃分身仍绑着它：归档会留下指向不可用配置的分身，直接拒绝
    const blocked = await app.request(`/api/model-configs/${cfg.body.id}`, {
      method: 'DELETE',
    })
    expect(blocked.status).toBe(409)
    const body: any = await blocked.json()
    expect(body.error.messageKey).toBe('model.configInUse')

    // 归档不会解除外键：分身归档后才允许把配置也归档
    repos.personas.archive(persona.body.id)
    const del = await app.request(`/api/model-configs/${cfg.body.id}`, { method: 'DELETE' })
    expect(del.status).toBe(204)

    const list = await jsonOk(app, '/api/model-configs')
    expect(list.body).toHaveLength(0)
    const withArchived = await jsonOk(app, '/api/model-configs?includeArchived=1')
    expect(withArchived.body).toHaveLength(1)
    expect(withArchived.body[0].archivedAt).not.toBeNull()
    // 归档同时释放默认位，避免「默认配置已归档」解析为空
    expect(withArchived.body[0].isDefault).toBe(false)

    const restored = await app.request(`/api/model-configs/${cfg.body.id}/restore`, {
      method: 'POST',
    })
    expect(restored.status).toBe(204)
    const afterRestore = await jsonOk(app, '/api/model-configs')
    expect(afterRestore.body).toHaveLength(1)
    expect(afterRestore.body[0].archivedAt).toBeNull()
    expect(afterRestore.body[0].isDefault).toBe(false)
  })
})

describe('分身 CRUD', () => {
  async function makeModel(app: ReturnType<typeof createApp>, name = 'M') {
    const r = await jsonOk(app, '/api/model-configs', {
      method: 'POST',
      body: JSON.stringify({
        name,
        protocol: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        modelName: 'q2',
      }),
    })
    return r.body.id as string
  }

  test('创建（默认头像/性格）→ 列表 → 改名 → 删除即归档', async () => {
    const { app, repos } = setup()
    const modelId = await makeModel(app)

    const created = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({
        modelConfigId: modelId,
        name: '点点',
        personality: '发散者',
      }),
    })
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({
      name: '点点',
      nameKey: '点点',
      avatarKind: 'default',
      avatarRef: null,
      archivedAt: null,
    })
    const pid = created.body.id

    const list = await jsonOk(app, '/api/personas')
    expect(list.body).toHaveLength(1)

    const patched = await jsonOk(app, `/api/personas/${pid}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: ' 刺刺 ', personality: '审查者' }),
    })
    expect(patched.body.name).toBe('刺刺')
    expect(patched.body.nameKey).toBe('刺刺')

    const del = await app.request(`/api/personas/${pid}`, { method: 'DELETE' })
    expect(del.status).toBe(204)
    expect((await jsonOk(app, '/api/personas')).body).toHaveLength(0)
    // 行仍在且带归档时间，同名可重建
    const row = repos.personas.get(pid)!
    expect(row.archivedAt).not.toBeNull()

    const recreated = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: modelId, name: '刺刺' }),
    })
    expect(recreated.status).toBe(201)
  })

  test('重名冲突 409；引用不存在的配置 409', async () => {
    const { app } = setup()
    const modelId = await makeModel(app)
    await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: modelId, name: '本本' }),
    })
    const dup = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: modelId, name: '本本' }),
    })
    expect(dup.status).toBe(409)

    const badRef = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId: 'nope', name: '点点' }),
    })
    expect(badRef.status).toBe(409)
  })

  test('不存在的资源 PATCH/DELETE 返回 404', async () => {
    const { app } = setup()
    expect((await app.request('/api/personas/x', { method: 'DELETE' })).status).toBe(404)
    const patch = await jsonOk(app, '/api/model-configs/x', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'x' }),
    })
    expect(patch.status).toBe(404)
  })
})

describe('头像上传', () => {
  test('PNG 上传后可经 URL 原样取回；非图片 415；缺文件 400；未知 id 404', async () => {
    const { app } = setup()
    const form = new FormData()
    form.append('file', new File([PNG_1X1], 'a.png', { type: 'image/png' }))
    const up = await app.request('/api/assets/avatar', { method: 'POST', body: form })
    expect(up.status).toBe(201)
    const meta: any = await up.json()
    expect(meta.url).toMatch(/^\/api\/assets\//)
    expect(meta.size).toBe(PNG_1X1.length)

    const got = await app.request(meta.url)
    expect(got.status).toBe(200)
    expect(got.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await got.arrayBuffer())).toEqual(PNG_1X1)

    const notImage = new FormData()
    notImage.append('file', new File(['hello'], 'a.txt', { type: 'text/plain' }))
    expect((await app.request('/api/assets/avatar', { method: 'POST', body: notImage })).status).toBe(415)

    const empty = new FormData()
    expect((await app.request('/api/assets/avatar', { method: 'POST', body: empty })).status).toBe(400)

    expect((await app.request('/api/assets/nope')).status).toBe(404)
  })

  test('超过 2MB 拒绝 413', async () => {
    const { app } = setup()
    // 伪造 PNG 头 + 超限体积，类型嗅探先过、大小先判
    const big = Buffer.concat([PNG_1X1, Buffer.alloc(2 * 1024 * 1024 + 1)])
    const form = new FormData()
    form.append('file', new File([big], 'big.png', { type: 'image/png' }))
    expect((await app.request('/api/assets/avatar', { method: 'POST', body: form })).status).toBe(413)
  })
})
