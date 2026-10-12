import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { ensureAuthBootstrap, ensureDefaults } from '../src/domain.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup() {
  dbPath = join(tmpdir(), `zebby-auth-boot-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  return createRepositories(opened.db)
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // 临时文件清理失败不影响测试结论
    }
  }
})

describe('ensureAuthBootstrap', () => {
  test('资料行接管为无密码管理员账号，历史房间归属不变', () => {
    const repos = setup()
    ensureDefaults(repos)
    // 引入账号前的历史房间，归属固定为 'local'
    repos.rooms.create({
      workspaceId: 'default',
      title: '旧房间',
      mode: 'free',
      createdBy: 'local',
    })

    ensureAuthBootstrap(repos)

    const account = repos.users.get('local')
    expect(account).not.toBeNull()
    expect(account?.username).toBe('local')
    expect(account?.orgRole).toBe('admin')
    expect(account?.passwordHash).toBeNull()
    expect(account?.status).toBe('active')
    expect(repos.rooms.listByWorkspace('default')[0]?.createdBy).toBe('local')
  })

  test('幂等：账号已存在时不再新增', () => {
    const repos = setup()
    ensureDefaults(repos)
    ensureAuthBootstrap(repos)
    ensureAuthBootstrap(repos)
    expect(repos.users.count()).toBe(1)
  })

  test('无资料行时不建账号', () => {
    const repos = setup()
    ensureAuthBootstrap(repos)
    expect(repos.users.count()).toBe(0)
  })
})
