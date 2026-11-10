import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { mergeWorkspaceScope, workspaceScopeMatches, type WorkspaceScope } from '@zebby/shared'
import { createApp, type AppType } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { WorkspaceEvents } from '../src/domain/workspace-events.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { BuiltinTools } from '../src/tools/builtin.js'
import { seedAccountSession, sessionCookieHeader } from './helpers/auth.js'

let opened: OpenedDatabase | null = null
let scratchDir = ''

function setup(): { app: AppType; repos: Repositories; filesDir: string; events: WorkspaceEvents; calls: [string, WorkspaceScope][] } {
  // 临时目录一律由 mkdtempSync 生成绝对路径
  scratchDir = mkdtempSync(join(tmpdir(), `zebby-workspace-events-${randomUUID()}-`))
  opened = openDatabase({ path: join(scratchDir, 'test.db') })
  const repos = createRepositories(opened.db)
  const filesDir = join(scratchDir, 'files')
  const calls: [string, WorkspaceScope][] = []
  const events = new WorkspaceEvents((roomId, scope) => calls.push([roomId, scope]))
  const app = createApp({
    repos,
    cipher: createCipher(Buffer.from('k'.repeat(32))),
    avatarsDir: join(scratchDir, 'avatars'),
    roomFilesDir: filesDir,
    workspaceEvents: events,
  })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
  repos.rooms.create({
    id: 'room-1',
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: '房间-1',
    mode: 'free',
    departmentId: null,
    createdBy: 'local',
  })
  return { app, repos, filesDir, events, calls }
}

afterEach(() => {
  opened?.close()
  opened = null
  // 只删本用例 mkdtempSync 生成、且确实位于系统临时目录下的目录
  if (scratchDir && scratchDir.startsWith(tmpdir())) {
    try {
      rmSync(assertSafeRemovalPath(scratchDir), { recursive: true, force: true })
    } catch {
      // 临时目录偶发占用可留
    }
  }
  scratchDir = ''
})

describe('工作区变更通知器', () => {
  test('同一房间窗口内的多次变更合并为一次广播', async () => {
    const calls: [string, WorkspaceScope][] = []
    const events = new WorkspaceEvents((roomId, scope) => calls.push([roomId, scope]), 15)
    events.push('room-a', 'files')
    events.push('room-a', 'files')
    events.push('room-a', 'docs')
    // 尾沿：窗口结束前不广播
    expect(calls).toHaveLength(0)
    await Bun.sleep(60)
    expect(calls).toEqual([['room-a', 'all']])
    events.close()
  })

  test('不同房间各自计时，互不影响', async () => {
    const calls: [string, WorkspaceScope][] = []
    const events = new WorkspaceEvents((roomId, scope) => calls.push([roomId, scope]), 15)
    events.push('room-a', 'docs')
    events.push('room-b', 'files')
    await Bun.sleep(60)
    expect(calls.sort()).toEqual([
      ['room-a', 'docs'],
      ['room-b', 'files'],
    ])
    events.close()
  })

  test('flush 立即广播待处理变更', () => {
    const calls: [string, WorkspaceScope][] = []
    const events = new WorkspaceEvents((roomId, scope) => calls.push([roomId, scope]), 10_000)
    events.push('room-a', 'files')
    events.flush()
    expect(calls).toEqual([['room-a', 'files']])
    events.flush()
    expect(calls).toHaveLength(1)
    events.close()
  })
})

describe('scope 判定', () => {
  test('缺省 scope 视为两边都变，docs 与 files 分开命中', () => {
    expect(workspaceScopeMatches(undefined, 'docs')).toBe(true)
    expect(workspaceScopeMatches(undefined, 'files')).toBe(true)
    expect(workspaceScopeMatches('docs', 'docs')).toBe(true)
    expect(workspaceScopeMatches('docs', 'files')).toBe(false)
    expect(workspaceScopeMatches('files', 'docs')).toBe(false)
    expect(workspaceScopeMatches('all', 'docs')).toBe(true)
    expect(workspaceScopeMatches('all', 'files')).toBe(true)
  })

  test('合并规则：同类不变，异类升级为 all', () => {
    expect(mergeWorkspaceScope('docs', 'docs')).toBe('docs')
    expect(mergeWorkspaceScope('files', 'files')).toBe('files')
    expect(mergeWorkspaceScope('docs', 'files')).toBe('all')
    expect(mergeWorkspaceScope('all', 'files')).toBe('all')
  })
})

describe('工具与接口广播', () => {
  test('fs.write 成功后无条件广播（不依赖产物登记）', async () => {
    const { repos, filesDir, events, calls } = setup()
    repos.rooms.patch('room-1', {
      settingsJson: JSON.stringify({ shell: { enabled: true } }),
    })
    const tools = new BuiltinTools(repos, filesDir, (room) => events.push(room.id, 'files'))
    const result = await tools.run(
      'fs.write',
      { path: 'notes.txt', content: 'hello' },
      { room: repos.rooms.get('room-1')!, personaId: 'persona-1' },
    )
    expect(result.isError).toBe(false)
    events.flush()
    expect(calls).toEqual([['room-1', 'files']])
  })

  test('REST 写入文本文件只广播一次', async () => {
    const { app, repos, events, calls } = setup()
    const cookie = sessionCookieHeader(seedAccountSession(repos, 'local'))
    const saved = await app.request('/api/rooms/room-1/files/text', {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'notes.md', content: '# 标题\n' }),
    })
    expect(saved.status).toBe(200)
    events.flush()
    expect(calls).toEqual([['room-1', 'files']])
  })
})
