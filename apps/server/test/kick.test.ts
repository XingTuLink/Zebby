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
import { sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories; configId: string } {
  dbPath = join(tmpdir(), `zebby-kick-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const app = createApp({
    repos,
    cipher,
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    roomFilesDir: join(tmpdir(), `files-${randomUUID()}`),
  })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
  const config = repos.modelConfigs.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: 'cfg',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'm',
  })
  return { app, repos, configId: config.id }
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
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
}

function issueAccountCookie(repos: Repositories, userId: string): string {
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

interface SeedResult {
  roomId: string
  hostMemberId: string
  visitorMemberId: string
  visitorSessionId: string
  personaMemberId: string
}

function seedRoom(repos: Repositories, configId: string, hostId: string): SeedResult {
  const roomId = randomUUID()
  repos.rooms.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    id: roomId,
    title: '桌',
    mode: 'free',
    departmentId: null,
    createdBy: hostId,
  })
  const hostMember = repos.roomMembers.create({
    roomId,
    memberKind: 'human',
    userId: hostId,
    displayName: '房主',
    costOwnerKind: 'config',
    costOwnerRef: configId,
  })
  const visitorToken = newSessionToken()
  const visitorMember = repos.roomMembers.create({
    roomId,
    memberKind: 'human',
    userId: null,
    displayName: '访客甲',
    isTempVisitor: true,
    costOwnerKind: 'config',
    costOwnerRef: configId,
  })
  const now = new Date()
  const visitorSessionId = hashSessionToken(visitorToken)
  repos.sessions.create({
    id: visitorSessionId,
    kind: 'visitor',
    userId: null,
    roomId,
    memberId: visitorMember.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  const persona = repos.personas.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    modelConfigId: configId,
    name: '分身甲',
  })
  const personaMember = repos.roomMembers.create({
    roomId,
    memberKind: 'persona',
    personaId: persona.id,
    displayName: '分身甲',
    costOwnerKind: 'config',
    costOwnerRef: configId,
  })
  return {
    roomId,
    hostMemberId: hostMember.id,
    visitorMemberId: visitorMember.id,
    visitorSessionId,
    personaMemberId: personaMember.id,
  }
}

describe('DELETE /api/rooms/:id/members/:memberId 移出席位', () => {
  test('房主移出访客：席位退席、会话撤销、返回剩余成员', async () => {
    const { app, repos, configId } = setup()
    seedUser(repos, 'host')
    const hostCookie = issueAccountCookie(repos, 'host')
    const seed = seedRoom(repos, configId, 'host')

    const res = await app.request(`/api/rooms/${seed.roomId}/members/${seed.visitorMemberId}`, {
      method: 'DELETE',
      headers: { cookie: hostCookie },
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as { members: Array<{ id: string }> }
    expect(body.members.some((m) => m.id === seed.visitorMemberId)).toBe(false)
    expect(repos.roomMembers.get(seed.visitorMemberId)!.leftAt).not.toBeNull()
    expect(repos.sessions.get(seed.visitorSessionId)!.revokedAt).not.toBeNull()
  })

  test('房主移出分身：席位退席并清空指向它的职能开关', async () => {
    const { app, repos, configId } = setup()
    seedUser(repos, 'host')
    const hostCookie = issueAccountCookie(repos, 'host')
    const seed = seedRoom(repos, configId, 'host')
    const personaMember = repos.roomMembers.get(seed.personaMemberId)!
    repos.roomMembers.assignSeatRole(seed.roomId, seed.personaMemberId, 'facilitator')
    repos.rooms.patch(seed.roomId, {
      enabledFacilitator: true,
      facilitatorPersonaId: personaMember.personaId,
    })

    const res = await app.request(`/api/rooms/${seed.roomId}/members/${seed.personaMemberId}`, {
      method: 'DELETE',
      headers: { cookie: hostCookie },
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as { members: Array<{ id: string }> }
    expect(body.members.some((m) => m.id === seed.personaMemberId)).toBe(false)
    expect(repos.roomMembers.get(seed.personaMemberId)!.leftAt).not.toBeNull()
    const room = repos.rooms.get(seed.roomId)!
    expect(room.enabledFacilitator).toBe(false)
    expect(room.facilitatorPersonaId).toBeNull()
  })

  test('房主本人不可被移出（400 cannot_kick_host）', async () => {
    const { app, repos, configId } = setup()
    seedUser(repos, 'host')
    const hostCookie = issueAccountCookie(repos, 'host')
    const seed = seedRoom(repos, configId, 'host')

    const res = await app.request(`/api/rooms/${seed.roomId}/members/${seed.hostMemberId}`, {
      method: 'DELETE',
      headers: { cookie: hostCookie },
    })

    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('cannot_kick_host')
    expect(repos.roomMembers.get(seed.hostMemberId)!.leftAt).toBeNull()
  })

  test('非房主账号无权移出（403）', async () => {
    const { app, repos, configId } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    const otherCookie = issueAccountCookie(repos, 'other')
    const seed = seedRoom(repos, configId, 'host')

    const res = await app.request(`/api/rooms/${seed.roomId}/members/${seed.visitorMemberId}`, {
      method: 'DELETE',
      headers: { cookie: otherCookie },
    })

    expect(res.status).toBe(403)
    expect(repos.roomMembers.get(seed.visitorMemberId)!.leftAt).toBeNull()
  })

  test('已退席成员重复移出返回 404', async () => {
    const { app, repos, configId } = setup()
    seedUser(repos, 'host')
    const hostCookie = issueAccountCookie(repos, 'host')
    const seed = seedRoom(repos, configId, 'host')
    repos.roomMembers.leave(seed.visitorMemberId)

    const res = await app.request(`/api/rooms/${seed.roomId}/members/${seed.visitorMemberId}`, {
      method: 'DELETE',
      headers: { cookie: hostCookie },
    })

    expect(res.status).toBe(404)
  })
})
