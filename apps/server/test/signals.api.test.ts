import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { createCipher, type SecretCipher } from '@zebby/model-gateway'
import type { PersonaSignalsResponse } from '@zebby/shared'
import { createApp } from '../src/app.js'
import { ensureDefaults } from '../src/domain.js'
import { InvokeService } from '../src/speech/invoke.js'
import { RoomHub } from '../src/ws/room-channel.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

type ErrorEnvelope = { error: { code: string; messageKey: string } }

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup() {
  dbPath = join(tmpdir(), `zebby-signalapi-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher: SecretCipher = createCipher(Buffer.from('k'.repeat(32)))
  const hub = new RoomHub(repos)
  const invoker = new InvokeService(repos, cipher, hub)
  const app = createApp({
    repos,
    cipher,
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    manager: hub.manager,
    invoker,
  })
  ensureDefaults(repos)

  const ws = repos.workspaces.get('default')!
  const cfg = repos.modelConfigs.create({
    workspaceId: ws.id,
    name: 'cfg',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'm',
    enabled: true,
  })
  const persona = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '点点' })
  const room = repos.rooms.create({ workspaceId: ws.id, title: '评审室', mode: 'free', createdBy: 'local' })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'human',
    personaId: null,
    userId: 'local',
    displayName: '我',
    costOwnerKind: 'config',
    costOwnerRef: '',
  })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'persona',
    personaId: persona.id,
    displayName: '点点',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })
  const personaMessage = (text = '分身说了点什么') =>
    repos.messages.create({
      roomId: room.id,
      senderKind: 'persona',
      senderId: persona.id,
      personaId: persona.id,
      modelConfigId: cfg.id,
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text }),
      status: 'done',
      searchText: text,
    })

  return { app: asAuthedApp(app, seedAccountSession(repos)), repos, room, persona, cfg, personaMessage }
}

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

const json = (body: unknown) => ({
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('花/茄 REST', () => {
  test('连投两朵花→计数 2；撤一朵→1', async () => {
    const { app, room, personaMessage } = setup()
    const m = personaMessage()
    const url = `/api/rooms/${room.id}/messages/${m.id}/reactions`

    const r1 = await app.request(url, json({ kind: 'flower' }))
    expect(r1.status).toBe(200)
    expect(await r1.json()).toEqual({ flower: 1, tomato: 0 })

    const r2 = await app.request(url, json({ kind: 'flower' }))
    expect(await r2.json()).toEqual({ flower: 2, tomato: 0 })

    const r3 = await app.request(`${url}?kind=flower`, { method: 'DELETE' })
    expect(await r3.json()).toEqual({ flower: 1, tomato: 0 })
  })

  test('真人消息/不存在消息不得投票', async () => {
    const { app, repos, room } = setup()
    const human = repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: 'local',
      personaId: null,
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text: '嗨' }),
      status: 'done',
      searchText: '嗨',
    })
    const r = await app.request(
      `/api/rooms/${room.id}/messages/${human.id}/reactions`,
      json({ kind: 'flower' }),
    )
    expect(r.status).toBe(400)
    const r2 = await app.request(
      `/api/rooms/${room.id}/messages/nope/reactions`,
      json({ kind: 'flower' }),
    )
    expect(r2.status).toBe(404)
  })

  test('房间关闭后花茄写入被拒', async () => {
    const { app, repos, room, personaMessage } = setup()
    const m = personaMessage()
    repos.rooms.setStatus(room.id, 'closed')
    const r = await app.request(
      `/api/rooms/${room.id}/messages/${m.id}/reactions`,
      json({ kind: 'tomato' }),
    )
    expect(r.status).toBe(409)
  })
})

describe('分身标签 REST', () => {
  test('贴标签后 GET signals 可见，再投同标签只一票；撤票后消失', async () => {
    const { app, persona } = setup()
    const tagsUrl = `/api/personas/${persona.id}/tags`
    const r1 = await app.request(tagsUrl, json({ text: ' 死板 ' }))
    expect(r1.status).toBe(200)
    const body1 = (await r1.json()) as PersonaSignalsResponse
    expect(body1.tags).toHaveLength(1)
    expect(body1.tags[0]).toMatchObject({ text: '死板', votes: 1, mine: true })

    await app.request(tagsUrl, json({ text: '死板' }))
    const body2 = (await (
      await app.request(`/api/personas/${persona.id}/signals`)
    ).json()) as PersonaSignalsResponse
    expect(body2.tags).toHaveLength(1)
    expect(body2.tags[0]!.votes).toBe(1)

    const del = await app.request(
      `/api/personas/${persona.id}/tags/${body1.tags[0]!.id}/vote`,
      { method: 'DELETE' },
    )
    expect(del.status).toBe(200)
    const body3 = (await del.json()) as PersonaSignalsResponse
    expect(body3.tags).toHaveLength(0)
  })

  test('攻击性标签 400 tag_rejected；纯 emoji 400 tag_empty', async () => {
    const { app, persona } = setup()
    const tagsUrl = `/api/personas/${persona.id}/tags`
    const abusive = await app.request(tagsUrl, json({ text: '弱智' }))
    expect(abusive.status).toBe(400)
    const abusiveBody = (await abusive.json()) as ErrorEnvelope
    expect(abusiveBody.error.code).toBe('tag_rejected')

    const empty = await app.request(tagsUrl, json({ text: '😀😀' }))
    expect(empty.status).toBe(400)
    const emptyBody = (await empty.json()) as ErrorEnvelope
    expect(emptyBody.error.code).toBe('tag_empty')
  })

  test('房主撤下标签', async () => {
    const { app, persona } = setup()
    const created = (await (
      await app.request(`/api/personas/${persona.id}/tags`, json({ text: '话密' }))
    ).json()) as PersonaSignalsResponse
    const r = await app.request(
      `/api/personas/${persona.id}/tags/${created.tags[0]!.id}`,
      { method: 'DELETE' },
    )
    expect(r.status).toBe(200)
    expect(((await r.json()) as PersonaSignalsResponse).tags).toHaveLength(0)
  })
})

describe('纪要导出', () => {
  test('已签字进最终决议区；草案只进草案区；无密钥材料', async () => {
    const { app, repos, room } = setup()
    repos.decisions.create({
      roomId: room.id,
      body: '最终拍板：采用方案甲。',
      status: 'signed',
      signedBy: 'local',
      signedAt: new Date(),
    })
    repos.decisions.create({
      roomId: room.id,
      body: '暂定方案乙，还在讨论。',
      status: 'draft',
      windowExpiresAt: new Date(Date.now() + 60_000),
    })

    const res = await app.request(`/api/rooms/${room.id}/export?format=md`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/markdown')
    const md = await res.text()

    const finalSection = md.split('## 二、')[0]!
    expect(finalSection).toContain('采用方案甲')
    expect(finalSection).not.toContain('方案乙')
    expect(md).toContain('暂定方案乙')
    expect(md).toContain('未签字')
    expect(md).not.toContain('PRIVATE KEY')
    expect(md).not.toContain('master.key')
    // 默认不带趣味附录
    expect(md).not.toContain('趣味信号')
  })

  test('include=signals 才带花茄附录', async () => {
    const { app, room, personaMessage } = setup()
    const m = personaMessage()
    await app.request(
      `/api/rooms/${room.id}/messages/${m.id}/reactions`,
      json({ kind: 'flower' }),
    )
    const md = await (
      await app.request(`/api/rooms/${room.id}/export?format=md&include=signals`)
    ).text()
    expect(md).toContain('趣味信号')
    expect(md).toContain('撒花 1')
    // 附录不得进入结论区
    expect(md.indexOf('趣味信号')).toBeGreaterThan(md.indexOf('## 二、'))
  })

  test('未支持格式 400', async () => {
    const { app, room } = setup()
    expect((await app.request(`/api/rooms/${room.id}/export?format=pdf`)).status).toBe(400)
  })
})

describe('预算硬顶', () => {
  test('done 用量已超 token 上限：invoke 被 409 budget_exceeded 拒绝', async () => {
    const { app, repos, room, personaMessage } = setup()
    const m = personaMessage('先产生用量')
    repos.messages.finish(m.id, { status: 'done', tokensIn: 80, tokensOut: 40, cost: 0.01 })
    repos.rooms.patch(room.id, { budgetTokens: 100 })

    const r = await app.request(`/api/rooms/${room.id}/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'all' }),
    })
    expect(r.status).toBe(409)
    expect(((await r.json()) as ErrorEnvelope).error.code).toBe('budget_exceeded')

    // budget_hit 审计落账
    const logs = repos.eventLogs.listByRoom(room.id).filter((e) => e.kind === 'budget_hit')
    expect(logs.length).toBeGreaterThan(0)
  })
})
