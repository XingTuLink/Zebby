import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCipher, type FetchLike } from '@zebby/model-gateway'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@zebby/db'
import { createApp } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults } from '../src/domain.js'
import { RoomHub } from '../src/ws/room-channel.js'
import { InvokeService } from '../src/speech/invoke.js'
import { asAuthedApp, seedAccountSession } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
let hub: RoomHub | null = null

/** 模型端只回一句固定正文，重点在于捕获服务端实际发出的 system prompt */
function mockFetch(): FetchLike {
  return (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    captured.push(body)
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (frame: unknown) =>
          controller.enqueue(
            encoder.encode(`data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`),
          )
        send({ choices: [{ delta: { content: '收到。' } }] })
        send({ usage: { prompt_tokens: 10, completion_tokens: 4 } })
        send('[DONE]')
        controller.close()
      },
    })
    return Promise.resolve(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
  }
}

let captured: any[] = []

function setup() {
  captured = []
  dbPath = join(tmpdir(), `zebby-skill-accept-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  hub = new RoomHub(repos)
  const invoker = new InvokeService(repos, cipher, hub, mockFetch())
  const app = createApp({ repos, cipher, avatarsDir: tmpdir(), manager: hub.manager, invoker })
  ensureDefaults(repos)
  return { app: asAuthedApp(app, seedAccountSession(repos)), repos }
}

afterEach(() => {
  hub = null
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

/** 捕获到的 system 正文（网关会把 system 放在 messages[0]） */
function capturedSystem(): string {
  const body = captured.at(-1)
  const messages: any[] = body?.messages ?? []
  return messages
    .filter((m) => m.role === 'system')
    .map((m) => String(m.content))
    .join('\n\n')
}

async function waitCaptured(timeoutMs = 3000): Promise<string> {
  const start = Date.now()
  for (;;) {
    if (captured.length > 0) return capturedSystem()
    if (Date.now() - start > timeoutMs) throw new Error('等待模型请求超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function seedPersonaAndRoom(
  app: ReturnType<typeof createApp>,
  repos: Repositories,
  mode: 'free' | 'meeting',
): Promise<{ personaId: string; roomId: string }> {
  const cfg = repos.modelConfigs.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: 'cfg',
    protocol: 'openai_compatible',
    baseUrl: 'http://mock.local/v1',
    modelName: 'echo',
  })
  const persona = repos.personas.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    modelConfigId: cfg.id,
    name: '刺刺',
    personality: '你是严格的代码审查者，只指出问题，不做平衡表述。',
  })
  const res = await app.request('/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: '验收房',
      mode,
      personaIds: [persona.id],
      ...(mode === 'meeting' ? { seatRoles: { facilitator: persona.id } } : {}),
      settings: mode === 'free' ? { autoReply: 'off' } : undefined,
    }),
  })
  const roomId = ((await res.json()) as any).room.id as string
  return { personaId: persona.id, roomId }
}

async function invoke(app: ReturnType<typeof createApp>, roomId: string): Promise<void> {
  const res = await app.request(`/api/rooms/${roomId}/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: 'all' }),
  })
  expect(res.status).toBe(202)
}

describe('阶段 1 验收 · 技能注入真实链路', () => {
  test('挂「安全评审」技能后，发给模型的 system 确实带上该视角，且紧跟性格设定', async () => {
    const { app, repos } = setup()
    const { personaId, roomId } = await seedPersonaAndRoom(app, repos, 'free')
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '安全评审',
      body: '先检查外部输入是否校验，再检查权限边界能否绕过。',
      alwaysInject: true,
    })
    repos.skills.setForPersona(personaId, [skill.id])

    await invoke(app, roomId)
    const system = await waitCaptured()

    expect(system).toContain('你的性格与表达风格：你是严格的代码审查者')
    expect(system).toContain('## 技能：安全评审')
    expect(system).toContain('先检查外部输入是否校验，再检查权限边界能否绕过。')
    expect(system.indexOf('你的性格与表达风格')).toBeLessThan(system.indexOf('## 技能：安全评审'))
    expect(system).toContain('以角色定位为准')
  })

  test('议事模式挂技能：职能提示仍然完整存在且位于技能之后', async () => {
    const { app, repos } = setup()
    const { personaId, roomId } = await seedPersonaAndRoom(app, repos, 'meeting')
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '安全评审',
      body: '优先检查权限边界。',
      alwaysInject: true,
    })
    repos.skills.setForPersona(personaId, [skill.id])

    await invoke(app, roomId)
    const system = await waitCaptured()

    expect(system).toContain('## 技能：安全评审')
    expect(system).toContain('# 你的会议职能')
    expect(system.indexOf('## 技能：安全评审')).toBeLessThan(system.indexOf('# 你的会议职能'))
    // 角色卡原文未被技能替换或覆盖
    expect(system).toContain('你是严格的代码审查者')
  })

  test('未挂技能：提示词与现状一致，不出现任何技能区块', async () => {
    const { app, repos } = setup()
    const { roomId } = await seedPersonaAndRoom(app, repos, 'free')

    await invoke(app, roomId)
    const system = await waitCaptured()

    expect(system).toContain('你的性格与表达风格：你是严格的代码审查者')
    expect(system).not.toContain('【技能】')
    expect(system).not.toContain('## 技能：')
  })
})
