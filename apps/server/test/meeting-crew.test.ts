import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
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
  for (const d of avatarDirs) rmSync(assertSafeRemovalPath(d), { recursive: true, force: true })
  dbPaths = []
  avatarDirs = []
})

function setup() {
  const dbPath = join(tmpdir(), `zebby-crew-${randomUUID()}.db`)
  const opened = openDatabase({ path: dbPath })
  openedDbs.push(opened)
  dbPaths.push(dbPath)
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  const cipher: SecretCipher = createCipher(Buffer.from('k'.repeat(32)))
  const avatarsDir = join(tmpdir(), `zebby-crew-av-${randomUUID()}`)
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

async function makeModel(app: ReturnType<typeof createApp>, name = '本地配置') {
  const r = await jsonOk(app, '/api/model-configs', {
    method: 'POST',
    body: JSON.stringify({
      name,
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:9',
      modelName: 'm',
    }),
  })
  expect(r.status).toBe(201)
  return r.body.id as string
}

describe('分身默认议事角色', () => {
  test('创建/修改时同一角色只能有一个未归档分身；清除与归档可释放', async () => {
    const { app } = setup()
    const modelConfigId = await makeModel(app)

    const a = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId, name: '甲', defaultSeatRole: 'facilitator' }),
    })
    expect(a.status).toBe(201)
    expect(a.body.defaultSeatRole).toBe('facilitator')

    const dup = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId, name: '乙', defaultSeatRole: 'facilitator' }),
    })
    expect(dup.status).toBe(409)
    expect(dup.body.error.messageKey).toBe('persona.seatRoleTaken')

    const b = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId, name: '乙' }),
    })
    expect(b.status).toBe(201)
    expect(b.body.defaultSeatRole).toBeNull()

    const patchTaken = await jsonOk(app, `/api/personas/${b.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ defaultSeatRole: 'facilitator' }),
    })
    expect(patchTaken.status).toBe(409)

    const patchClerk = await jsonOk(app, `/api/personas/${b.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ defaultSeatRole: 'clerk' }),
    })
    expect(patchClerk.status).toBe(200)

    // 原占位分身清除角色后，另一分身可接手主持人
    const cleared = await jsonOk(app, `/api/personas/${a.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ defaultSeatRole: null }),
    })
    expect(cleared.status).toBe(200)
    const takeover = await jsonOk(app, `/api/personas/${b.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ defaultSeatRole: 'facilitator' }),
    })
    expect(takeover.status).toBe(200)

    // 归档后角色释放，新分身可再占
    expect((await app.request(`/api/personas/${b.body.id}`, { method: 'DELETE' })).status).toBe(
      204,
    )
    const c = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId, name: '丙', defaultSeatRole: 'facilitator' }),
    })
    expect(c.status).toBe(201)
  })
})

describe('一键议事班底', () => {
  test('没有可用模型 → 409 并提示先配模型', async () => {
    const { app } = setup()
    const r = await jsonOk(app, '/api/personas/meeting-crew', { method: 'POST' })
    expect(r.status).toBe(409)
    expect(r.body.error.code).toBe('model_not_configured')
    expect(r.body.error.messageKey).toBe('rooms.crewNeedModel')
  })

  test('默认模型补齐三个角色；再次调用复用已有分身', async () => {
    const { app } = setup()
    const modelConfigId = await makeModel(app)

    const first = await jsonOk(app, '/api/personas/meeting-crew', { method: 'POST' })
    expect(first.status).toBe(201)
    expect(first.body.personas).toHaveLength(3)
    expect(first.body.personas.map((p: any) => p.defaultSeatRole).sort()).toEqual([
      'clerk',
      'draftsperson',
      'facilitator',
    ])
    expect(first.body.personas.every((p: any) => p.modelConfigId === modelConfigId)).toBe(true)

    const second = await jsonOk(app, '/api/personas/meeting-crew', { method: 'POST' })
    expect(second.status).toBe(200)
    expect(second.body.personas.map((p: any) => p.id).sort()).toEqual(
      first.body.personas.map((p: any) => p.id).sort(),
    )
  })

  test('已有主持人时不重复创建，只补缺失角色', async () => {
    const { app } = setup()
    const modelConfigId = await makeModel(app)
    const custom = await jsonOk(app, '/api/personas', {
      method: 'POST',
      body: JSON.stringify({ modelConfigId, name: '主持甲', defaultSeatRole: 'facilitator' }),
    })
    expect(custom.status).toBe(201)

    const crew = await jsonOk(app, '/api/personas/meeting-crew', { method: 'POST' })
    expect(crew.status).toBe(201)
    expect(crew.body.personas).toHaveLength(3)
    const facilitator = crew.body.personas.find((p: any) => p.defaultSeatRole === 'facilitator')
    expect(facilitator.id).toBe(custom.body.id)
  })
})

describe('建房自动带入默认角色', () => {
  test('会议房未显式指派席位时按分身默认角色落座', async () => {
    const { app } = setup()
    await makeModel(app)
    const crew = await jsonOk(app, '/api/personas/meeting-crew', { method: 'POST' })
    const ids = crew.body.personas.map((p: any) => p.id as string)
    const roleOf = (id: string) =>
      crew.body.personas.find((p: any) => p.id === id).defaultSeatRole as string

    const room = await jsonOk(app, '/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ title: '自动落座', mode: 'meeting', personaIds: ids }),
    })
    expect(room.status).toBe(201)
    expect(room.body.room.enabledFacilitator).toBe(true)
    expect(room.body.room.enabledClerk).toBe(true)
    expect(room.body.room.enabledDraftsperson).toBe(true)

    const seats = new Map(
      room.body.members
        .filter((m: any) => m.memberKind === 'persona')
        .map((m: any) => [m.personaId as string, m.seatRole as string | null]),
    )
    for (const id of ids) expect(seats.get(id)).toBe(roleOf(id))
  })

  test('显式席位优先于默认角色', async () => {
    const { app } = setup()
    await makeModel(app)
    const crew = await jsonOk(app, '/api/personas/meeting-crew', { method: 'POST' })
    const facilitator = crew.body.personas.find(
      (p: any) => p.defaultSeatRole === 'facilitator',
    )
    const clerk = crew.body.personas.find((p: any) => p.defaultSeatRole === 'clerk')
    const draftsperson = crew.body.personas.find(
      (p: any) => p.defaultSeatRole === 'draftsperson',
    )

    // 把主持人默认角色分身的席位显式改成书记，原主持人席位空缺
    const room = await jsonOk(app, '/api/rooms', {
      method: 'POST',
      body: JSON.stringify({
        title: '显式优先',
        mode: 'meeting',
        personaIds: [facilitator.id, clerk.id, draftsperson.id],
        seatRoles: { clerk: facilitator.id },
      }),
    })
    expect(room.status).toBe(201)
    const seats = new Map(
      room.body.members
        .filter((m: any) => m.memberKind === 'persona')
        .map((m: any) => [m.personaId as string, m.seatRole as string | null]),
    )
    expect(seats.get(facilitator.id)).toBe('clerk')
    expect(seats.get(clerk.id)).toBeNull()
    expect(seats.get(draftsperson.id)).toBe('draftsperson')
  })
})
