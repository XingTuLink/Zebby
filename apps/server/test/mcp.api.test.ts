import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { SESSION_TTL_MS, hashSessionToken, newSessionToken } from '../src/auth/session.js'
import { McpClientManager } from '../src/mcp/client-manager.js'
import { sessionCookieHeader } from './helpers/auth.js'

const fixture = join(import.meta.dir, 'fixtures', 'mock-mcp-stdio.ts')

let opened: OpenedDatabase | null = null
let manager: McpClientManager | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories; cipher: ReturnType<typeof createCipher> } {
  dbPath = join(tmpdir(), `zebby-mcp-api-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  manager = new McpClientManager(repos, cipher)
  const app = createApp({
    repos,
    cipher,
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    mcp: manager,
  })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
  return { app, repos, cipher }
}

afterEach(async () => {
  await manager?.closeAll()
  manager = null
  opened?.close()
  opened = null
  if (dbPath) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true })
      } catch {
        // Windows 句柄延迟：忽略
      }
    }
  }
})

function seedUser(repos: Repositories, id: string): void {
  repos.userProfiles.upsert(id, { displayName: id })
  repos.users.create({
    id,
    username: id,
    passwordHash: null,
    orgRole: 'member',
    status: 'active',
    departmentId: null,
    createdAt: new Date(),
  })
  // 普通成员默认挂内置「普通成员」角色，才有工作区模型/分身/技能/工具权限
  const memberRole = repos.roles.findByName('member')
  if (memberRole) repos.roles.assign(id, memberRole.id)
}

function accountCookie(repos: Repositories, userId: string): string {
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'account',
    userId,
    roomId: null,
    memberId: null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return sessionCookieHeader(token)
}

function visitorCookie(repos: Repositories): string {
  const room = repos.rooms.create({
    id: 'room-v',
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: '访客房',
    mode: 'free',
    departmentId: null,
    createdBy: 'host',
  })
  const member = repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'human',
    personaId: null,
    userId: null,
    displayName: '访客',
    seatRole: null,
    isTempVisitor: true,
    online: false,
    costOwnerKind: 'config',
    costOwnerRef: '',
  })
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'visitor',
    userId: null,
    roomId: room.id,
    memberId: member.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return sessionCookieHeader(token)
}

function seedPersona(repos: Repositories, name = '调研分身'): string {
  const cfg = repos.modelConfigs.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: '本地 Ollama',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'qwen2.5:7b',
  })
  return repos.personas.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    modelConfigId: cfg.id,
    name,
  }).id
}

const jsonHeaders = (cookie: string) => ({ cookie, 'content-type': 'application/json' })

describe('MCP 服务器 · CRUD', () => {
  test('创建、列表、三态凭据、归档：响应不出现明文与密文', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const created = await app.request('/api/mcp-servers', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        name: '搜索服务器',
        transport: 'stdio',
        command: 'bun',
        args: ['run', 'search.ts'],
        env: { API_KEY: 'sk-abc12345' },
      }),
    })
    expect(created.status).toBe(201)
    const rawText = await created.text()
    const server: any = JSON.parse(rawText)
    expect(server).toMatchObject({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '搜索服务器',
      transport: 'stdio',
      command: 'bun',
      args: ['run', 'search.ts'],
      envKeys: ['API_KEY'],
      headerNames: [],
      enabled: true,
      tools: [],
    })
    expect(rawText).not.toContain('sk-abc12345')
    expect(rawText).not.toContain('envEncrypted')

    const listed: any = await (await app.request('/api/mcp-servers', { headers: { cookie } })).json()
    expect(listed.servers).toHaveLength(1)
    expect(listed.servers[0].args).toEqual(['run', 'search.ts'])

    // 缺省保持：改其他字段不动 env
    const kept = await app.request(`/api/mcp-servers/${server.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ callTimeoutMs: 5000 }),
    })
    expect(((await kept.json()) as any).envKeys).toEqual(['API_KEY'])

    // null 清除
    const cleared = await app.request(`/api/mcp-servers/${server.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ env: null }),
    })
    expect(((await cleared.json()) as any).envKeys).toEqual([])

    // 对象替换
    const replaced = await app.request(`/api/mcp-servers/${server.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ env: { TOKEN: 'x' } }),
    })
    expect(((await replaced.json()) as any).envKeys).toEqual(['TOKEN'])

    // 改传输方式但缺 url：合并后不满足必填约束
    const badTransport = await app.request(`/api/mcp-servers/${server.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ transport: 'http' }),
    })
    expect(badTransport.status).toBe(400)

    const unknownKey = await app.request(`/api/mcp-servers/${server.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ owner: 'me' }),
    })
    expect(unknownKey.status).toBe(400)

    const removed = await app.request(`/api/mcp-servers/${server.id}`, {
      method: 'DELETE',
      headers: { cookie },
    })
    expect(removed.status).toBe(204)
    const afterArchive: any = await (
      await app.request('/api/mcp-servers', { headers: { cookie } })
    ).json()
    expect(afterArchive.servers).toHaveLength(0)
    expect(
      (
        await app.request(`/api/mcp-servers/${server.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(cookie),
          body: JSON.stringify({ enabled: true }),
        })
      ).status,
    ).toBe(404)
  })

  test('入参越界与同名冲突：400 / 409', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const missingCommand = await app.request('/api/mcp-servers', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: '空命令', transport: 'stdio' }),
    })
    expect(missingCommand.status).toBe(400)

    const missingUrl = await app.request('/api/mcp-servers', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: '空地址', transport: 'http' }),
    })
    expect(missingUrl.status).toBe(400)

    const unknownKey = await app.request('/api/mcp-servers', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: '越界', transport: 'stdio', command: 'bun', owner: 'me' }),
    })
    expect(unknownKey.status).toBe(400)

    expect(
      (
        await app.request('/api/mcp-servers', {
          method: 'POST',
          headers: jsonHeaders(cookie),
          body: JSON.stringify({ name: '同名', transport: 'stdio', command: 'bun' }),
        })
      ).status,
    ).toBe(201)
    expect(
      (
        await app.request('/api/mcp-servers', {
          method: 'POST',
          headers: jsonHeaders(cookie),
          body: JSON.stringify({ name: '同名', transport: 'stdio', command: 'bun' }),
        })
      ).status,
    ).toBe(409)
  })

  test('数量上限：第 21 台返回 409', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')
    for (let i = 0; i < 20; i++) {
      const res = await app.request('/api/mcp-servers', {
        method: 'POST',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ name: `服务器 ${i}`, transport: 'stdio', command: 'bun' }),
      })
      expect(res.status).toBe(201)
    }
    const overflow = await app.request('/api/mcp-servers', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: '溢出', transport: 'stdio', command: 'bun' }),
    })
    expect(overflow.status).toBe(409)
    // 20 次串行写入在慢机器上会超过默认 5s
  }, 15000)
})

describe('MCP 服务器 · 连接与绑定', () => {
  test('测试连接与刷新工具缓存返回工具清单', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const created: any = await (
      await app.request('/api/mcp-servers', {
        method: 'POST',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({
          name: 'mock',
          transport: 'stdio',
          command: process.execPath,
          args: [fixture],
          connectTimeoutMs: 20_000,
        }),
      })
    ).json()

    const probed = await app.request(`/api/mcp-servers/${created.id}/test`, {
      method: 'POST',
      headers: { cookie },
    })
    expect(probed.status).toBe(200)
    const probe: any = await probed.json()
    expect(probe.ok).toBe(true)
    expect(probe.toolCount).toBe(3)
    expect(probe.tools.map((tool: any) => tool.name).sort()).toEqual(['echo', 'fail', 'slow'])

    const refreshed = await app.request(`/api/mcp-servers/${created.id}/refresh-tools`, {
      method: 'POST',
      headers: { cookie },
    })
    expect(refreshed.status).toBe(200)
    const refreshedBody: any = await refreshed.json()
    expect(refreshedBody.tools.map((tool: any) => tool.name).sort()).toEqual([
      'echo',
      'fail',
      'slow',
    ])

    const personaId = seedPersona(repos)
    const bound = await app.request(`/api/personas/${personaId}/mcp-tools`, {
      method: 'PUT',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ bindings: [{ serverId: created.id, toolName: 'echo' }] }),
    })
    expect(bound.status).toBe(200)
    expect(((await bound.json()) as any).bindings).toEqual([
      { serverId: created.id, toolName: 'echo' },
    ])

    const fetched: any = await (
      await app.request(`/api/personas/${personaId}/mcp-tools`, { headers: { cookie } })
    ).json()
    expect(fetched.bindings).toHaveLength(1)

    // 失效工具不落盘，但要连同原因回给前端，不能静默丢弃
    const unknownTool = await app.request(`/api/personas/${personaId}/mcp-tools`, {
      method: 'PUT',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ bindings: [{ serverId: created.id, toolName: 'missing' }] }),
    })
    expect(unknownTool.status).toBe(200)
    const unknownBody: any = await unknownTool.json()
    expect(unknownBody.bindings).toEqual([])
    expect(unknownBody.rejected).toEqual([
      { serverId: created.id, toolName: 'missing', reason: 'toolMissing' },
    ])
  }, 30_000)

  test('工具缓存为空时拒绝把已有绑定清空', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const created = await app.request('/api/mcp-servers', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        name: '离线服务器',
        transport: 'stdio',
        command: 'bun',
        args: ['run', 'nope.ts'],
      }),
    })
    expect(created.status).toBe(201)
    const server: any = await created.json()
    expect(server.tools).toEqual([])

    // 模拟历史遗留绑定：缓存为空时保存空清单不能把它们清掉
    const personaId = seedPersona(repos)
    repos.mcpServers.setBindings(personaId, [{ serverId: server.id, toolName: 'echo' }])
    const cleared = await app.request(`/api/personas/${personaId}/mcp-tools`, {
      method: 'PUT',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ bindings: [] }),
    })
    expect(cleared.status).toBe(409)
    expect(((await cleared.json()) as any).error.messageKey).toBe('mcp.bindCacheEmpty')
    expect(repos.mcpServers.listBindings(personaId)).toHaveLength(1)
  }, 30_000)

  test('刷新工具与归档服务器都会清理对应绑定', () => {
    const { repos } = setup()
    const server = repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '清理测试',
      nameKey: '清理测试',
      transport: 'stdio',
      command: 'bun',
    })
    const tool = (name: string) => ({ name, description: '', inputSchemaJson: '{}' })
    repos.mcpServers.replaceTools(server.id, [tool('echo'), tool('slow')])
    const personaId = seedPersona(repos)
    repos.mcpServers.setBindings(personaId, [
      { serverId: server.id, toolName: 'echo' },
      { serverId: server.id, toolName: 'slow' },
    ])

    // 工具下线：只保留仍在清单里的绑定
    repos.mcpServers.replaceTools(server.id, [tool('echo')])
    expect(repos.mcpServers.listBindings(personaId)).toEqual([
      expect.objectContaining({ serverId: server.id, toolName: 'echo' }),
    ])

    // 归档服务器：该服务器的绑定全部清掉，同名重建不继承
    repos.mcpServers.archive(server.id)
    expect(repos.mcpServers.listBindings(personaId)).toEqual([])
  })

  test('新建服务器与测试连接成功都会把工具写入缓存', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const created: any = await (
      await app.request('/api/mcp-servers', {
        method: 'POST',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({
          name: 'mock-auto',
          transport: 'stdio',
          command: process.execPath,
          args: [fixture],
          connectTimeoutMs: 20_000,
        }),
      })
    ).json()
    // 新建即落库，分身页立刻能勾选
    expect(created.tools.map((tool: any) => tool.name).sort()).toEqual(['echo', 'fail', 'slow'])

    // 清空缓存后只点「测试连接」也会回填
    repos.mcpServers.replaceTools(created.id, [])
    const probed = await app.request(`/api/mcp-servers/${created.id}/test`, {
      method: 'POST',
      headers: { cookie },
    })
    expect(((await probed.json()) as any).ok).toBe(true)
    const fetched: any = await (
      await app.request('/api/mcp-servers', { headers: { cookie } })
    ).json()
    expect(fetched.servers[0].tools.map((tool: any) => tool.name).sort()).toEqual([
      'echo',
      'fail',
      'slow',
    ])
  }, 30_000)

  test('访客会话无法访问组织级工具资源（403）', async () => {
    const { app, repos } = setup()
    const cookie = visitorCookie(repos)
    expect((await app.request('/api/mcp-servers', { headers: { cookie } })).status).toBe(403)
  })
})
