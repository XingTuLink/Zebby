import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher, type SecretCipher } from '@zebby/model-gateway'
import { createApp } from '../src/app.js'
import { RoomHub } from '../src/ws/room-channel.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟
    }
  }
})

function setup(): { app: ReturnType<typeof createApp>; repos: Repositories; roomId: string } {
  dbPath = join(tmpdir(), `zebby-dec-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher: SecretCipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const ws = repos.workspaces.create({ name: '本地' })
  const room = repos.rooms.create({ workspaceId: ws.id, title: '室', mode: 'meeting', createdBy: 'local' })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'human',
    userId: 'local',
    displayName: '栈上月明',
    costOwnerKind: 'config',
    costOwnerRef: '',
  })
  // 无 drafter 注入：起草路由返回 503
  const app = createApp({
    repos,
    cipher,
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    manager: hub.manager,
  })
  return { app: asAuthedApp(app, seedAccountSession(repos)), repos, roomId: room.id }
}

const makeDecision = (repos: Repositories, roomId: string, windowMs: number | null) =>
  repos.decisions.create({
    roomId,
    body: '# 决议草案\n采用方案 A。',
    status: 'draft',
    windowExpiresAt: windowMs === null ? null : new Date(Date.now() + windowMs),
  })

describe('决议 REST', () => {
  test('列表：决议倒序，异议原文与异议人展示名一并返回', async () => {
    const { app, repos, roomId } = setup()
    const d1 = makeDecision(repos, roomId, 60_000)
    const d2 = makeDecision(repos, roomId, 60_000)
    repos.decisions.addObjection({
      decisionId: d2.id,
      raiserKind: 'human',
      raiserId: 'local',
      content: '预算未核',
    })
    const res = await app.request(`/api/rooms/${roomId}/decisions`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.decisions.map((d: { id: string }) => d.id)).toEqual([d2.id, d1.id])
    expect(body.decisions[0].objections).toHaveLength(1)
    expect(body.decisions[0].objections[0].raiserName).toBe('栈上月明')
    expect(body.decisions[0].objections[0].content).toBe('预算未核')
  })

  test('窗口开放：异议 201 且状态立即落 partial_consensus', async () => {
    const { app, repos, roomId } = setup()
    const d = makeDecision(repos, roomId, 60_000)
    const res = await app.request(`/api/rooms/${roomId}/decisions/${d.id}/objections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '反对方案 A' }),
    })
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.status).toBe('partial_consensus')
    expect(body.objections.map((o: { content: string }) => o.content)).toContain('反对方案 A')
    expect(repos.decisions.get(d.id)?.status).toBe('partial_consensus')
  })

  test('空异议 400；窗口关闭后异议 409；列表惰性结算无异议为 consensus', async () => {
    const ctx = setup()
    const dOpen = makeDecision(ctx.repos, ctx.roomId, 60_000)
    const bad = await ctx.app.request(`/api/rooms/${ctx.roomId}/decisions/${dOpen.id}/objections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: ' ' }),
    })
    expect(bad.status).toBe(400)

    const dExpired = makeDecision(ctx.repos, ctx.roomId, -1000)
    const closed = await ctx.app.request(
      `/api/rooms/${ctx.roomId}/decisions/${dExpired.id}/objections`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '迟来的异议' }),
      },
    )
    expect(closed.status).toBe(409)

    const list = await ctx.app.request(`/api/rooms/${ctx.roomId}/decisions`)
    const lb: any = await list.json()
    const expired = lb.decisions.find((x: { id: string }) => x.id === dExpired.id)
    expect(expired.status).toBe('consensus')

    // 窗口关闭但有异议：惰性结算为 partial_consensus
    const dDisputed = makeDecision(ctx.repos, ctx.roomId, -1000)
    ctx.repos.decisions.addObjection({
      decisionId: dDisputed.id,
      raiserKind: 'human',
      raiserId: 'local',
      content: '窗口前提的异议',
    })
    const list2 = await ctx.app.request(`/api/rooms/${ctx.roomId}/decisions`)
    const lb2: any = await list2.json()
    const disputed = lb2.decisions.find((x: { id: string }) => x.id === dDisputed.id)
    expect(disputed.status).toBe('partial_consensus')
  })

  test('房主签字：关闭窗口并 signed；异议原文保留；重复签字 409', async () => {
    const { app, repos, roomId } = setup()
    const d = makeDecision(repos, roomId, 60_000)
    repos.decisions.addObjection({
      decisionId: d.id,
      raiserKind: 'human',
      raiserId: 'local',
      content: '仍有异议，但房主裁决归档',
    })
    const res = await app.request(`/api/rooms/${roomId}/decisions/${d.id}/sign`, { method: 'POST' })
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.status).toBe('signed')
    expect(body.signedBy).toBe('local')
    expect(body.signedAt).not.toBeNull()
    expect(body.objections).toHaveLength(1)
    // 签字成功留审计：谁签的、最终状态、当时有几条异议
    const signedEvent = repos.eventLogs
      .listByRoom(roomId)
      .find((e) => e.kind === 'decision_signed')
    expect(JSON.parse(signedEvent!.payloadJson)).toMatchObject({
      decisionId: d.id,
      signedBy: 'local',
      status: 'signed',
      objections: 1,
    })

    const again = await app.request(`/api/rooms/${roomId}/decisions/${d.id}/sign`, { method: 'POST' })
    expect(again.status).toBe(409)
    // 被拒同样留审计：此前 409 既无请求日志也无事件，线上无从定位
    const rejected = repos.eventLogs
      .listByRoom(roomId)
      .filter((e) => e.kind === 'decision_sign_rejected')
      .map((e) => JSON.parse(e.payloadJson) as { decisionId: string; reason: string; status: number })
    expect(rejected).toContainEqual({ decisionId: d.id, reason: 'already_signed', status: 409 })
    const obj = await app.request(`/api/rooms/${roomId}/decisions/${d.id}/objections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '签字后异议' }),
    })
    expect(obj.status).toBe(409)
  })

  test('不存在 / 跨房决议 404；无起草服务时起草 503', async () => {
    const { app, roomId } = setup()
    const missing = await app.request(`/api/rooms/${roomId}/decisions/nope/objections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'x' }),
    })
    expect(missing.status).toBe(404)

    const draft = await app.request(`/api/rooms/${roomId}/decisions/draft`, { method: 'POST' })
    expect(draft.status).toBe(503)
  })
})
