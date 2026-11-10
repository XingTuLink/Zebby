import { describe, expect, test, afterEach } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { createApp, type AppType } from '../src/app.js'
import { ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { SESSION_TTL_MS, hashSessionToken, newSessionToken } from '../src/auth/session.js'
import { sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
let skillsDir = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-skill-pkg-${randomUUID()}.db`)
  skillsDir = join(tmpdir(), `zebby-skill-store-${randomUUID()}`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const app = createApp({
    repos,
    cipher: createCipher(Buffer.from('k'.repeat(32))),
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    skillsDir,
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
  try {
    rmSync(assertSafeRemovalPath(skillsDir), { recursive: true, force: true })
  } catch {
    // 同上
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

function zipWith(files: Record<string, string>): Uint8Array {
  const zippable: Record<string, Uint8Array> = {}
  for (const [path, content] of Object.entries(files)) zippable[path] = strToU8(content)
  return zipSync(zippable)
}

function upload(app: AppType, cookie: string, bytes: Uint8Array, name = 'demo.zip') {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'application/zip' }), name)
  return app.request('/api/skills/import-package', { method: 'POST', headers: { cookie }, body: form })
}

describe('技能库 · 技能包导入', () => {
  test('上传 zip：解析 SKILL.md、落库 packageMeta 并把脚本解包到 skillsDir', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')

    const res = await upload(
      app,
      cookie,
      zipWith({
        'SKILL.md': '---\nname: 报表生成\n---\n\n运行 scripts/make.py 生成报表。',
        'scripts/make.py': 'print("report")\n',
      }),
    )
    expect(res.status).toBe(201)
    const skill: any = await res.json()
    expect(skill).toMatchObject({
      name: '报表生成',
      body: '运行 scripts/make.py 生成报表。',
      packageMeta: { files: 1, runtimes: ['python'] },
    })
    // 不下发本地绝对路径
    expect(skill.packagePath).toBeUndefined()
    expect(existsSync(join(skillsDir, skill.id, 'scripts', 'make.py'))).toBe(true)
    expect(repos.skills.get(skill.id)?.packageHash).toHaveLength(64)
    expect(typeof skill.packageMeta.bytes).toBe('number')

    const invalid = await upload(app, cookie, new Uint8Array([1, 2, 3, 4]))
    expect(invalid.status).toBe(400)
    expect(((await invalid.json()) as any).error.code).toBe('skill_package_invalid')
  })

  test('包内没有 SKILL.md 时拒绝导入', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = accountCookie(repos, 'host')
    const res = await upload(app, cookie, zipWith({ 'notes.md': '# 说明' }))
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).error.messageKey).toBe('skill.packageInvalid')
  })
})
