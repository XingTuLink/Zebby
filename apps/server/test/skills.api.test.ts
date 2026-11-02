import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { SKILL_BODY_MAX } from '@zebby/shared'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import {
  DEFAULT_WORKSPACE_ID,
  ensureDefaults,
  ensureOrgBootstrap,
} from '../src/domain.js'
import { SESSION_TTL_MS, hashSessionToken, newSessionToken } from '../src/auth/session.js'
import { sessionCookieHeader } from './helpers/auth.js'
import { DEFAULT_SKILLS, seedDefaultSkills } from '../src/domain/default-skills.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-skills-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const app = createApp({
    repos,
    cipher: createCipher(Buffer.from('k'.repeat(32))),
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
  })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
  return { app, repos }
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

/** 访客会话：仅用于验证组织级资源一律 403 */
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

/** 分身需要一个启用中的模型配置作为派生源 */
function seedPersona(repos: Repositories, name = '刺刺'): string {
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
    personality: '尖锐质疑',
  }).id
}

describe('技能库 · CRUD', () => {
  test('创建、列表、更新、归档：列表只回未归档，归档后更新返回 404', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const created = await app.request('/api/skills', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '安全评审',
        description: '以攻击者视角检查',
        body: '检查输入校验、权限边界与凭据泄露。',
        requires: ['github/search_repo'],
      }),
    })
    expect(created.status).toBe(201)
    const skill: any = await created.json()
    expect(skill).toMatchObject({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '安全评审',
      description: '以攻击者视角检查',
      body: '检查输入校验、权限边界与凭据泄露。',
      enabled: true,
      alwaysInject: false,
      requires: ['github/search_repo'],
      archivedAt: null,
    })

    const listed: any = await (await app.request('/api/skills', { headers: { cookie } })).json()
    expect(listed.skills).toHaveLength(1)
    expect(listed.skills[0].id).toBe(skill.id)

    // 空更新体不写库，原样返回
    const noop = await app.request(`/api/skills/${skill.id}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(noop.status).toBe(200)
    expect(((await noop.json()) as any).name).toBe('安全评审')

    const patched = await app.request(`/api/skills/${skill.id}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '安全评审（严格版）',
        enabled: false,
        alwaysInject: true,
        requires: ['github/search_repo', 'files/read_file'],
      }),
    })
    expect(patched.status).toBe(200)
    expect(await patched.json()).toMatchObject({
      name: '安全评审（严格版）',
      enabled: false,
      alwaysInject: true,
      requires: ['github/search_repo', 'files/read_file'],
      archivedAt: null,
    })

    const removed = await app.request(`/api/skills/${skill.id}`, { method: 'DELETE', headers: { cookie } })
    expect(removed.status).toBe(204)
    const afterArchive: any = await (await app.request('/api/skills', { headers: { cookie } })).json()
    expect(afterArchive.skills).toHaveLength(0)

    // 归档项不可再编辑，重复删除仍为 204
    expect(
      (
        await app.request(`/api/skills/${skill.id}`, {
          method: 'PATCH',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        })
      ).status,
    ).toBe(404)
    expect(
      (await app.request(`/api/skills/${skill.id}`, { method: 'DELETE', headers: { cookie } })).status,
    ).toBe(204)
    expect(
      (await app.request('/api/skills/missing', { method: 'DELETE', headers: { cookie } })).status,
    ).toBe(404)
  })

  test('归档区：includeArchived 可见、恢复后重新生效、永久删除清理绑定', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')
    const personaId = seedPersona(repos)
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '临时技能',
      body: '正文',
    })
    repos.skills.setForPersona(personaId, [skill.id])

    // 未归档的技能不允许永久删除
    const early = await app.request(`/api/skills/${skill.id}/permanent`, {
      method: 'DELETE',
      headers: { cookie },
    })
    expect(early.status).toBe(400)
    expect(((await early.json()) as any).error.messageKey).toBe('skill.notArchived')

    expect(
      (await app.request(`/api/skills/${skill.id}`, { method: 'DELETE', headers: { cookie } })).status,
    ).toBe(204)
    // 默认列表看不到归档项，显式请求才返回
    const normal: any = await (await app.request('/api/skills', { headers: { cookie } })).json()
    expect(normal.skills).toHaveLength(0)
    const withArchived: any = await (
      await app.request('/api/skills?includeArchived=1', { headers: { cookie } })
    ).json()
    expect(withArchived.skills).toHaveLength(1)
    expect(withArchived.skills[0].archivedAt).toBeNumber()
    // 归档期间绑定关系仍在
    expect(repos.skills.listIdsForPersona(personaId)).toEqual([skill.id])

    const restored = await app.request(`/api/skills/${skill.id}/restore`, {
      method: 'POST',
      headers: { cookie },
    })
    expect(restored.status).toBe(200)
    expect(((await restored.json()) as any).archivedAt).toBeNull()
    expect(repos.skills.listIdsForPersona(personaId)).toEqual([skill.id])

    // 再归档后永久删除：绑定随外键级联清除
    expect(
      (await app.request(`/api/skills/${skill.id}`, { method: 'DELETE', headers: { cookie } })).status,
    ).toBe(204)
    expect(
      (
        await app.request(`/api/skills/${skill.id}/permanent`, {
          method: 'DELETE',
          headers: { cookie },
        })
      ).status,
    ).toBe(204)
    expect(repos.skills.get(skill.id)).toBeNull()
    expect(repos.skills.listIdsForPersona(personaId)).toEqual([])
  })

  test('入参越界：空名、超长正文、未知字段一律 400', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const badName = await app.request('/api/skills', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '   ', body: '正文' }),
    })
    expect(badName.status).toBe(400)

    const longBody = await app.request('/api/skills', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '长技能', body: 'a'.repeat(SKILL_BODY_MAX + 1) }),
    })
    expect(longBody.status).toBe(400)

    const unknownKey = await app.request('/api/skills', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '越界', body: '正文', owner: 'me' }),
    })
    expect(unknownKey.status).toBe(400)
  })
})

describe('技能库 · Markdown 导入', () => {
  const importMd = (app: AppType, cookie: string, body: unknown) =>
    app.request('/api/skills/import', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  test('SKILL.md 风格：frontmatter 解析为名称与摘要，正文不含 frontmatter', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const res = await importMd(app, cookie, {
      fileName: 'security-review.md',
      content: [
        '---',
        'name: 安全评审',
        'description: 以攻击者视角检查输入与权限',
        'metadata:',
        '  short-description: 先查三类安全问题',
        'requires:',
        '  - github/search_repo',
        '  - files/read_file',
        '---',
        '',
        '# 安全评审',
        '',
        '1. 检查输入校验',
        '2. 检查权限边界',
      ].join('\n'),
    })
    expect(res.status).toBe(201)
    const skill: any = await res.json()
    expect(skill).toMatchObject({
      name: '安全评审',
      description: '先查三类安全问题',
      body: '1. 检查输入校验\n2. 检查权限边界',
      enabled: true,
      requires: ['github/search_repo', 'files/read_file'],
    })
    expect(skill.body).not.toContain('---')

    const listed: any = await (await app.request('/api/skills', { headers: { cookie } })).json()
    expect(listed.skills.map((s: any) => s.id)).toEqual([skill.id])
  })

  test('无 frontmatter 用一级标题命名；没有正文或正文超长时拒绝导入', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const res = await importMd(app, cookie, {
      fileName: 'fallback-name.md',
      content: '# 成本核算\n\n算清每一笔开销。',
    })
    expect(res.status).toBe(201)
    expect((await res.json()) as any).toMatchObject({
      name: '成本核算',
      description: '算清每一笔开销。',
    })

    const empty = await importMd(app, cookie, {
      fileName: 'empty.md',
      content: '---\nname: 只有头\n---\n',
    })
    expect(empty.status).toBe(400)
    expect(((await empty.json()) as any).error.messageKey).toBe('skill.importEmpty')

    const tooLarge = await importMd(app, cookie, {
      fileName: 'long.md',
      content: `# 长技能\n\n${'技'.repeat(SKILL_BODY_MAX + 1)}`,
    })
    expect(tooLarge.status).toBe(400)
    expect(((await tooLarge.json()) as any).error.messageKey).toBe('skill.tooLarge')
  })
})

describe('技能库 · 分身绑定', () => {
  test('全覆盖式绑定：替换、解除、未知技能 400、未知分身 404', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')
    const personaId = seedPersona(repos)
    const otherPersonaId = seedPersona(repos, '温温')

    const a = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '安全评审',
      body: '攻击者视角。',
    })
    const b = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '成本核算',
      body: '算清每一笔。',
    })

    const bind = (ids: string[], target = personaId) =>
      app.request(`/api/personas/${target}/skills`, {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ skillIds: ids }),
      })

    const bound: any = await (await bind([a.id, b.id, a.id])).json()
    expect(bound.skills.map((s: any) => s.id)).toEqual([a.id, b.id])

    // 覆盖式：只留一项
    const reduced: any = await (await bind([b.id])).json()
    expect(reduced.skills.map((s: any) => s.id)).toEqual([b.id])
    expect(repos.skills.listIdsForPersona(personaId)).toEqual([b.id])

    // 另一分身互不影响
    expect(((await (await app.request(`/api/personas/${otherPersonaId}/skills`, { headers: { cookie } })).json()) as any).skills).toEqual([])

    // 解除全部绑定
    const cleared: any = await (await bind([])).json()
    expect(cleared.skills).toEqual([])

    const unknown = await bind(['missing-skill'])
    expect(unknown.status).toBe(400)
    expect(((await unknown.json()) as any).error.code).toBe('skill_unavailable')

    // 归档技能不可再绑定
    repos.skills.archive(a.id)
    expect((await bind([a.id])).status).toBe(400)

    expect((await bind([b.id], 'missing-persona')).status).toBe(404)
    expect((await app.request('/api/personas/missing-persona/skills', { headers: { cookie } })).status).toBe(404)
  })

  test('内置技能不可修改、不可删除（403），也不影响普通技能', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')
    const builtin = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '内置样例',
      body: '正文',
      builtin: true,
    })

    const patched = await app.request(`/api/skills/${builtin.id}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '改个名' }),
    })
    expect(patched.status).toBe(403)
    expect(((await patched.json()) as any).error.messageKey).toBe('skill.builtinReadonly')

    const removed = await app.request(`/api/skills/${builtin.id}`, {
      method: 'DELETE',
      headers: { cookie },
    })
    expect(removed.status).toBe(403)
    expect(repos.skills.get(builtin.id)?.archivedAt).toBeNull()

    const normal = repos.skills.create({ workspaceId: DEFAULT_WORKSPACE_ID, name: '普通技能', body: '正文' })
    expect(
      (
        await app.request(`/api/skills/${normal.id}`, {
          method: 'PATCH',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ name: '普通技能 2' }),
        })
      ).status,
    ).toBe(200)
    expect(
      (await app.request(`/api/skills/${normal.id}`, { method: 'DELETE', headers: { cookie } })).status,
    ).toBe(204)
  })

  test('访客会话无法访问组织级技能资源（403）', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedPersona(repos)
    const cookie = visitorCookie(repos)

    expect((await app.request('/api/skills', { headers: { cookie } })).status).toBe(403)
    expect(
      (
        await app.request('/api/skills', {
          method: 'POST',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ name: '技能', body: '正文' }),
        })
      ).status,
    ).toBe(403)
  })

  test('导入时 applyToAllPersonas：追加绑定全部分身，且不覆盖原有技能', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')
    const cfg = repos.modelConfigs.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '本地 Ollama',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelName: 'qwen2.5:7b',
    })
    const first = repos.personas.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelConfigId: cfg.id,
      name: '甲',
    })
    const second = repos.personas.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelConfigId: cfg.id,
      name: '乙',
    })
    const kept = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '既有技能',
      body: '正文',
    })
    repos.skills.bind(second.id, kept.id)

    const res = await app.request('/api/skills/import', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'note.md',
        content: '---\nname: 测试技能\ndescription: 一句话描述\n---\n正文内容',
        applyToAllPersonas: true,
      }),
    })
    expect(res.status).toBe(201)
    const created = (await res.json()) as { id: string }

    expect(repos.skills.listIdsForPersona(first.id)).toContain(created.id)
    expect(repos.skills.listIdsForPersona(second.id)).toContain(created.id)
    // 追加而非覆盖：原有的绑定仍在
    expect(repos.skills.listIdsForPersona(second.id)).toContain(kept.id)

    // 不传标记则不绑定
    const plain = await app.request('/api/skills/import', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'plain.md', content: '---\nname: 普通\n---\n正文' }),
    })
    const plainSkill = (await plain.json()) as { id: string }
    expect(repos.skills.listIdsForPersona(first.id)).not.toContain(plainSkill.id)
  })
})

describe('默认技能播种', () => {
  test('首次启动写入默认技能并挂到已有分身，重复调用不重复写入', () => {
    const { repos } = setup()
    const personaId = seedPersona(repos)

    seedDefaultSkills(repos)
    const seeded = repos.skills.list(DEFAULT_WORKSPACE_ID)
    expect(seeded).toHaveLength(DEFAULT_SKILLS.length)
    // 可改可删：不是 builtin
    expect(seeded.every((skill) => skill.builtin === false)).toBe(true)
    expect(repos.skills.listIdsForPersona(personaId)).toHaveLength(DEFAULT_SKILLS.length)

    seedDefaultSkills(repos)
    expect(repos.skills.list(DEFAULT_WORKSPACE_ID)).toHaveLength(DEFAULT_SKILLS.length)
  })

  test('用户删光默认技能后，重启不会再回填', () => {
    const { repos } = setup()
    seedDefaultSkills(repos)
    for (const skill of repos.skills.list(DEFAULT_WORKSPACE_ID)) {
      repos.skills.remove(skill.id)
    }
    expect(repos.skills.list(DEFAULT_WORKSPACE_ID)).toHaveLength(0)

    // 模拟下一次启动
    seedDefaultSkills(repos)
    expect(repos.skills.list(DEFAULT_WORKSPACE_ID)).toHaveLength(0)
  })

  test('新建分身自动带上默认技能', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')
    seedDefaultSkills(repos)
    const cfg = repos.modelConfigs.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '本地 Ollama',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelName: 'qwen2.5:7b',
    })

    const res = await app.request('/api/personas', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '新分身', modelConfigId: cfg.id }),
    })
    expect(res.status).toBe(201)
    const persona = (await res.json()) as { id: string }
    expect(repos.skills.listIdsForPersona(persona.id)).toHaveLength(DEFAULT_SKILLS.length)
  })
})
