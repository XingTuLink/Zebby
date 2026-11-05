import { afterEach, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults } from '../src/domain.js'
import { configApply, configGet } from '../src/tools/config.js'
import { buildToolsBlock } from '../src/mcp/tool-catalog.js'
import { seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): {
  app: ReturnType<typeof createApp>
  repos: Repositories
  adminCookie: string
  memberCookie: string
} {
  dbPath = join(tmpdir(), `zebby-config-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  const app = createApp({
    repos,
    cipher: createCipher(Buffer.from('k'.repeat(32))),
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
  })
  ensureDefaults(repos)
  return {
    app,
    repos,
    adminCookie: sessionCookieHeader(seedAccountSession(repos, 'root', 'admin')),
    memberCookie: sessionCookieHeader(seedAccountSession(repos, 'mate', 'member')),
  }
}

afterEach(() => {
  opened?.close()
  opened = null
  if (!dbPath) return
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
})

const jsonHeaders = { 'content-type': 'application/json' }

async function createRoom(app: ReturnType<typeof createApp>, cookie: string): Promise<string> {
  const res = await app.request('/api/rooms', {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify({ title: '配置评审' }),
  })
  expect(res.status).toBe(201)
  const body = (await res.json()) as { room: { id: string } }
  return body.room.id
}

describe('全局配置提案', () => {
  test('管理员确认后落库；非管理员 403；重复确认 409', async () => {
    const { app, repos, adminCookie, memberCookie } = setup()
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    const proposed = configApply(repos, room, 'persona-1', 'msg-1', {
      action: 'department.create',
      args: { name: '研发部', sortOrder: 2 },
    })
    expect(proposed.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)
    expect(pending).toHaveLength(1)
    const changes = JSON.parse(pending[0]!.changesJson) as Array<{ field: string }>
    expect(changes.map((c) => c.field)).toContain('name')

    const memberRes = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: memberCookie } },
    )
    expect(memberRes.status).toBe(403)

    const adminRes = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(adminRes.status).toBe(200)
    const dept = repos.departments.list().find((d) => d.name === '研发部')
    expect(dept).toBeTruthy()
    expect(repos.configProposals.get(pending[0]!.id)?.status).toBe('confirmed')

    const twice = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(twice.status).toBe(409)
  })

  test('同房同动作同参数的重复提议只保留第一张审批卡', async () => {
    const { app, repos, adminCookie } = setup()
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    const args = { name: `重复部-${randomUUID().slice(0, 6)}`, sortOrder: 3 }

    const first = configApply(repos, room, 'persona-a', 'dup-1', {
      action: 'department.create',
      args,
    })
    expect(first.isError).toBe(false)

    // 同一个变更由另一个分身、另一条消息再提一次：不新建卡，也不重复推送
    let emitted = 0
    const second = configApply(
      repos,
      room,
      'persona-b',
      'dup-2',
      { action: 'department.create', args },
      () => {
        emitted += 1
      },
    )
    expect(second.isError).toBe(true)
    expect(emitted).toBe(0)
    expect(repos.configProposals.listPendingByRoom(room.id)).toHaveLength(1)

    // 第一张卡处理掉之后，同样的变更允许重新提议
    const pending = repos.configProposals.listPendingByRoom(room.id)
    await app.request(`/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/cancel`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    })
    const again = configApply(repos, room, 'persona-a', 'dup-3', {
      action: 'department.create',
      args,
    })
    expect(again.isError).toBe(false)
    expect(repos.configProposals.listPendingByRoom(room.id)).toHaveLength(1)
  })

  test('取消不写入任何配置', async () => {
    const { app, repos, adminCookie } = setup()
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    const before = repos.systemSettings.get('invite.defaultTtlMinutes')

    const proposed = configApply(repos, room, 'persona-1', 'msg-2', {
      action: 'system.set',
      args: { key: 'invite.defaultTtlMinutes', value: before + 1 },
    })
    expect(proposed.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)
    expect(pending).toHaveLength(1)

    const res = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/cancel`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(res.status).toBe(204)
    expect(repos.systemSettings.get('invite.defaultTtlMinutes')).toBe(before)
    expect(repos.configProposals.get(pending[0]!.id)?.status).toBe('cancelled')
  })

  test('未知动作与凭据类参数一律拒绝', async () => {
    const { app, repos, adminCookie } = setup()
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    const unknown = configApply(repos, room, 'p', 'm1', { action: 'model.setApiKey', args: {} })
    expect(unknown.isError).toBe(true)

    // 参数 schema 严格校验：夹带 apiKey 的请求直接失败，不会进审批卡
    const withSecret = configApply(repos, room, 'p', 'm2', {
      action: 'model.setEnabled',
      args: { modelConfigId: 'x', enabled: true, apiKey: 'sk-test-secret' },
    })
    expect(withSecret.isError).toBe(true)
    expect(repos.configProposals.listPendingByRoom(room.id)).toHaveLength(0)
  })

  test('config.get 不返回密钥，且非管理员回合只能读模型区段', async () => {
    const { app, repos, adminCookie } = setup()
    const cfgRes = await app.request('/api/model-configs', {
      method: 'POST',
      headers: { cookie: adminCookie, ...jsonHeaders },
      body: JSON.stringify({
        name: '本地配置',
        protocol: 'ollama',
        baseUrl: 'http://127.0.0.1:9',
        modelName: 'm',
        apiKey: 'sk-test-secret',
      }),
    })
    expect(cfgRes.status).toBeLessThan(300)
    const personaRes = await app.request('/api/personas', {
      method: 'POST',
      headers: { cookie: adminCookie, ...jsonHeaders },
      body: JSON.stringify({
        modelConfigId: ((await cfgRes.json()) as { id: string }).id,
        name: `点点-${randomUUID().slice(0, 6)}`,
      }),
    })
    const persona = (await personaRes.json()) as { id: string }
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    const snapshot = configGet(repos, room, { section: 'models' })
    expect(snapshot.isError).toBe(false)
    expect(snapshot.text).not.toContain('sk-test-secret')

    const personaRow = repos.personas.get(persona.id)!
    // 任何回合都能替用户配置模型：工具始终可用，但非管理员回合只能读到模型区段
    expect(buildToolsBlock(repos, room, personaRow, {}) ?? '').toContain('config.get')
    expect(buildToolsBlock(repos, room, personaRow, {}) ?? '').toContain(
      'config.requestApproval',
    )
    expect(buildToolsBlock(repos, room, personaRow, { configAccess: true }) ?? '').toContain(
      'config.get',
    )
    expect(buildToolsBlock(repos, room, personaRow, { configAccess: true }) ?? '').toContain(
      'config.requestApproval',
    )
    // 非管理员回合：读模型/分身可以，读成员/系统与提议受限动作都被拒绝
    const restricted = configGet(repos, room, { section: 'models' }, { limited: true })
    expect(restricted.isError).toBe(false)
    expect(configGet(repos, room, { section: 'personas' }, { limited: true }).isError).toBe(false)
    expect(configGet(repos, room, { section: 'members' }, { limited: true }).isError).toBe(true)
    const nonModel = configApply(
      repos,
      room,
      persona.id,
      'msg-1',
      { action: 'system.set', args: { key: 'invite.defaultTtlMinutes', value: 60 } },
      undefined,
      undefined,
      { limited: true },
    )
    expect(nonModel.isError).toBe(true)
    expect(repos.configProposals.listPendingByRoom(room.id)).toHaveLength(0)
  })

  test('persona.create 提议经确认后落库', async () => {
    const { app, repos, adminCookie, memberCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    const name = `新分身-${randomUUID().slice(0, 6)}`

    const proposed = configApply(repos, room, 'persona-1', 'pc-1', {
      action: 'persona.create',
      args: { name, modelConfigId },
    })
    expect(proposed.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)
    expect(pending).toHaveLength(1)
    const changes = JSON.parse(pending[0]!.changesJson) as Array<{ field: string; after: string }>
    expect(changes.map((c) => c.field)).toContain('name')

    const memberRes = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: memberCookie } },
    )
    expect(memberRes.status).toBe(403)

    const adminRes = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(adminRes.status).toBe(200)

    const created = repos.personas.list(DEFAULT_WORKSPACE_ID).find((p) => p.name === name)!
    expect(created).toBeTruthy()
  })

  test('persona.create 可一并绑定外部工具与追加技能', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    const server = repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '企业微信',
      nameKey: '企业微信',
      transport: 'stdio',
      command: 'bun',
    })
    repos.mcpServers.replaceTools(server.id, [
      {
        name: 'send_message',
        description: '发送企业微信消息',
        inputSchemaJson: '{"type":"object","properties":{"text":{"type":"string"}}}',
      },
      {
        name: 'list_departments',
        description: '列出部门',
        inputSchemaJson: '{"type":"object","properties":{}}',
      },
    ])
    repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '企微话术',
      description: '企业微信沟通话术',
      body: '对外沟通使用统一话术。',
    })
    const name = `企微分身-${randomUUID().slice(0, 6)}`

    const proposed = configApply(repos, room, 'persona-1', 'pc-tools-1', {
      action: 'persona.create',
      args: {
        name,
        modelConfigId,
        tools: [{ server: '企业微信', tools: ['send_message'] }],
        skills: ['企微话术'],
      },
    })
    expect(proposed.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)[0]!
    const changes = JSON.parse(pending.changesJson) as Array<{ field: string; after: string }>
    expect(changes.find((c) => c.field === 'tools')?.after).toContain('send_message')
    expect(changes.find((c) => c.field === 'skills')?.after).toContain('企微话术')

    const adminRes = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(adminRes.status).toBe(200)

    const created = repos.personas.list(DEFAULT_WORKSPACE_ID).find((p) => p.name === name)!
    expect(created).toBeTruthy()
    expect(
      repos.mcpServers.listBindings(created.id).map((b) => ({ serverId: b.serverId, toolName: b.toolName })),
    ).toEqual([{ serverId: server.id, toolName: 'send_message' }])
    const skill = repos.skills.list(DEFAULT_WORKSPACE_ID).find((s) => s.name === '企微话术')!
    expect(repos.skills.listIdsForPersona(created.id)).toContain(skill.id)
  })

  test('persona.create 的工具名写错时在提议阶段就报错，不留下空分身', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    const server = repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '企业微信',
      nameKey: '企业微信',
      transport: 'stdio',
      command: 'bun',
    })
    repos.mcpServers.replaceTools(server.id, [
      {
        name: 'send_message',
        description: '发送企业微信消息',
        inputSchemaJson: '{"type":"object","properties":{}}',
      },
    ])

    const proposed = configApply(repos, room, 'persona-1', 'pc-tools-2', {
      action: 'persona.create',
      args: {
        name: '写错工具的分身',
        modelConfigId,
        tools: [{ server: '企业微信', tools: ['send_mesage'] }],
      },
    })
    expect(proposed.isError).toBe(true)
    expect(proposed.text).toContain('send_mesage')
    expect(repos.configProposals.listPendingByRoom(room.id)).toHaveLength(0)
  })

  test('审批卡确认后写系统回执进时间线，取消也留回执', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    const name = `回执分身-${randomUUID().slice(0, 6)}`

    const proposed = configApply(repos, room, 'persona-1', 'rc-1', {
      action: 'persona.create',
      args: { name, modelConfigId },
    })
    expect(proposed.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)
    await app.request(`/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    })

    // 回执让「卡片已生效」这件事进时间线，分身不必等真人再开口才知道
    const receipt = repos.messages
      .listLatest(room.id, 5)
      .find((m) => m.type === 'system' && m.payloadJson.includes('config_receipt'))
    expect(receipt).toBeTruthy()
    const receiptPayload = JSON.parse(receipt!.payloadJson) as { text: string }
    expect(receiptPayload.text).toContain('【审批结果】')
    expect(receiptPayload.text).toContain('persona.create')
    expect(receiptPayload.text).toContain(name)

    // 取消同样留一条回执，说明未做任何修改
    const createdPersona = repos.personas
      .list(DEFAULT_WORKSPACE_ID)
      .find((p) => p.name === name)!
    const cancelled = configApply(repos, room, 'persona-2', 'rc-2', {
      action: 'room.addPersona',
      args: { personaId: createdPersona.id },
    })
    expect(cancelled.isError).toBe(false)
    const nextPending = repos.configProposals.listPendingByRoom(room.id)
    await app.request(`/api/rooms/${room.id}/config-proposals/${nextPending[0]!.id}/cancel`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    })
    const cancelReceipt = repos.messages
      .listLatest(room.id, 5)
      .filter((m) => m.type === 'system' && m.payloadJson.includes('config_receipt'))
      .pop()
    expect(cancelReceipt).toBeTruthy()
    expect((JSON.parse(cancelReceipt!.payloadJson) as { text: string }).text).toContain('取消')
  })

  test('persona.patch 改席位时冲突在提议阶段即失败', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const first = await createPersona(app, adminCookie, modelConfigId, '甲')
    const second = await createPersona(app, adminCookie, modelConfigId, '乙')
    repos.personas.update(first.id, { defaultSeatRole: 'facilitator' })
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    const conflicting = configApply(repos, room, 'persona-9', 'pp-1', {
      action: 'persona.patch',
      args: { personaId: second.id, defaultSeatRole: 'facilitator' },
    })
    expect(conflicting.isError).toBe(true)
    expect(repos.configProposals.listPendingByRoom(room.id)).toHaveLength(0)
  })

  test('room.addPersona 确认后在席；重复入席被拒', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const persona = await createPersona(app, adminCookie, modelConfigId, '助手')
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    const proposed = configApply(repos, room, 'persona-1', 'ra-1', {
      action: 'room.addPersona',
      args: { personaId: persona.id },
    })
    expect(proposed.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)
    expect(pending).toHaveLength(1)

    const res = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(res.status).toBe(200)
    expect(repos.roomMembers.findActiveByPersona(room.id, persona.id)).toBeTruthy()

    const again = configApply(repos, room, 'persona-1', 'ra-2', {
      action: 'room.addPersona',
      args: { personaId: persona.id },
    })
    expect(again.isError).toBe(true)
  })

  test('room.removePersona 移出主持人后清空职能开关', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const persona = await createPersona(app, adminCookie, modelConfigId, '主持')
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      userId: null,
      displayName: persona.name,
      seatRole: 'facilitator',
      isTempVisitor: false,
      online: false,
      costOwnerKind: 'config',
      costOwnerRef: modelConfigId,
    })
    repos.rooms.patch(room.id, {
      enabledFacilitator: true,
      facilitatorPersonaId: persona.id,
    })

    const proposed = configApply(repos, room, 'persona-1', 'rr-1', {
      action: 'room.removePersona',
      args: { personaId: persona.id },
    })
    expect(proposed.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)
    const res = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(res.status).toBe(200)
    expect(repos.roomMembers.findActiveByPersona(room.id, persona.id)).toBeNull()
    const updated = repos.rooms.get(room.id)!
    expect(updated.facilitatorPersonaId).toBeNull()
    expect(updated.enabledFacilitator).toBe(false)
  })

  test('skill.create + skill.bind 生效；内置技能不可改删', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const persona = await createPersona(app, adminCookie, modelConfigId, '写手')
    const room = repos.rooms.get(await createRoom(app, adminCookie))!
    const skillName = `技能-${randomUUID().slice(0, 6)}`

    const created = configApply(repos, room, 'persona-1', 'sk-1', {
      action: 'skill.create',
      args: { name: skillName, body: '先列提纲，再写正文。' },
    })
    expect(created.isError).toBe(false)
    let pending = repos.configProposals.listPendingByRoom(room.id)
    await app.request(`/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    })
    const skill = repos.skills.list(DEFAULT_WORKSPACE_ID).find((s) => s.name === skillName)!
    expect(skill).toBeTruthy()

    const bound = configApply(repos, room, 'persona-2', 'sk-2', {
      action: 'skill.bind',
      args: { personaId: persona.id, skillIds: [skill.id] },
    })
    expect(bound.isError).toBe(false)
    pending = repos.configProposals.listPendingByRoom(room.id)
    const bindRes = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(bindRes.status).toBe(200)
    expect(repos.skills.listIdsForPersona(persona.id)).toContain(skill.id)

    const builtin = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '内置样例',
      body: '正文',
      builtin: true,
    })
    const patchBuiltin = configApply(repos, room, 'persona-3', 'sk-3', {
      action: 'skill.patch',
      args: { skillId: builtin.id, name: '改名' },
    })
    expect(patchBuiltin.isError).toBe(true)
  })

  test('mcpServer.create 拒收 env；不带凭据可建；配额生效', async () => {
    const { app, repos, adminCookie } = setup()
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    const withSecret = configApply(repos, room, 'persona-1', 'mc-1', {
      action: 'mcpServer.create',
      args: {
        name: '泄露服务',
        transport: 'stdio',
        command: 'npx',
        env: { TOKEN: 'sk-test-secret' },
      },
    })
    expect(withSecret.isError).toBe(true)

    const created = configApply(repos, room, 'persona-1', 'mc-2', {
      action: 'mcpServer.create',
      args: { name: '本地工具', transport: 'stdio', command: 'npx' },
    })
    expect(created.isError).toBe(false)
    const pending = repos.configProposals.listPendingByRoom(room.id)
    expect(pending[0]!.inputJson).not.toContain('sk-test-secret')
    const beforeJson = pending[0]!.beforeJson
    expect(beforeJson).not.toContain('sk-test-secret')
    const res = await app.request(
      `/api/rooms/${room.id}/config-proposals/${pending[0]!.id}/confirm`,
      { method: 'POST', headers: { cookie: adminCookie } },
    )
    expect(res.status).toBe(200)
    expect(repos.mcpServers.listByWorkspace(DEFAULT_WORKSPACE_ID).some((s) => s.name === '本地工具')).toBe(
      true,
    )

    for (let i = 0; i < 20; i += 1) {
      repos.mcpServers.create({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: `配额服务-${i}`,
        nameKey: `配额服务-${i}`,
        transport: 'stdio',
        command: 'echo',
        argsJson: '[]',
        cwd: null,
        url: null,
        enabled: true,
      })
    }
    const over = configApply(repos, room, 'persona-2', 'mc-3', {
      action: 'mcpServer.create',
      args: { name: '超额服务', transport: 'stdio', command: 'echo' },
    })
    expect(over.isError).toBe(true)
  })

  test('config.get 新区段可读且不含密钥', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    const persona = await createPersona(app, adminCookie, modelConfigId, '可读分身')
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    for (const section of ['personas', 'rooms', 'skills', 'mcp'] as const) {
      const snapshot = configGet(repos, room, { section })
      expect(snapshot.isError).toBe(false)
      expect(snapshot.text).not.toContain('sk-test-secret')
    }
    const detailed = configGet(repos, room, { section: 'personas', id: persona.id })
    expect(detailed.isError).toBe(false)
    expect(detailed.text).toContain('性格设定')

    // 单数写法应被归一，不再整轮失败
    const singular = configGet(repos, room, { section: 'persona' })
    expect(singular.isError).toBe(false)
    expect(singular.text).toContain('## 分身')
  })

  test('config.get 中文区段名与口语说法被归一', async () => {
    const { app, repos, adminCookie } = setup()
    const modelConfigId = await createModel(app, adminCookie)
    await createPersona(app, adminCookie, modelConfigId, '中文区段分身')
    const room = repos.rooms.get(await createRoom(app, adminCookie))!

    // 实测截图里的三种失败写法：口语短语 + 中文区段名，均应可读
    for (const [section, heading] of [
      ['分身', '## 分身'],
      ['房间', '## 房间'],
      ['可提议动作清单', '## 可提议动作'],
      ['分身配置', '## 分身'],
      ['外部工具', '## 外部工具服务器'],
    ] as const) {
      const snapshot = configGet(repos, room, { section })
      expect(snapshot.isError).toBe(false)
      expect(snapshot.text).toContain(heading)
    }
  })
})

async function createModel(
  app: ReturnType<typeof createApp>,
  cookie: string,
): Promise<string> {
  const res = await app.request('/api/model-configs', {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify({
      name: `模型-${randomUUID().slice(0, 6)}`,
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:9',
      modelName: 'm',
      apiKey: 'sk-test-secret',
    }),
  })
  expect(res.status).toBeLessThan(300)
  return ((await res.json()) as { id: string }).id
}

async function createPersona(
  app: ReturnType<typeof createApp>,
  cookie: string,
  modelConfigId: string,
  prefix: string,
): Promise<{ id: string; name: string }> {
  const name = `${prefix}-${randomUUID().slice(0, 6)}`
  const res = await app.request('/api/personas', {
    method: 'POST',
    headers: { cookie, ...jsonHeaders },
    body: JSON.stringify({ modelConfigId, name }),
  })
  expect(res.status).toBe(201)
  return (await res.json()) as { id: string; name: string }
}
