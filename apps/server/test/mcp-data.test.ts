import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createRepositories,
  openDatabase,
  toSafeMcpServer,
  UniqueViolationError,
  type OpenedDatabase,
} from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup() {
  dbPath = join(tmpdir(), `zebby-mcp-data-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  return repos
}

afterEach(() => {
  opened?.close()
  opened = null
  if (dbPath) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true })
      } catch {
        // 临时文件偶发占用可留
      }
    }
  }
})

function baseServer(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: '搜索服务器',
    nameKey: '搜索服务器',
    transport: 'stdio' as const,
    command: 'bun',
    argsJson: '[]',
    ...overrides,
  }
}

describe('MCP 数据层', () => {
  test('迁移建表可用，重名服务器被唯一索引拒绝，归档后可同名重建', () => {
    const repos = setup()
    const first = repos.mcpServers.create(baseServer())
    expect(first.enabled).toBe(true)
    expect(() => repos.mcpServers.create(baseServer())).toThrow(UniqueViolationError)

    repos.mcpServers.archive(first.id)
    expect(repos.mcpServers.listByWorkspace(DEFAULT_WORKSPACE_ID)).toHaveLength(0)
    const rebuilt = repos.mcpServers.create(baseServer())
    expect(rebuilt.id).not.toBe(first.id)
    expect(repos.mcpServers.listByWorkspace(DEFAULT_WORKSPACE_ID, { includeArchived: true })).toHaveLength(2)
  })

  test('对外投影剔除 env / headers 密文', () => {
    const repos = setup()
    const row = repos.mcpServers.create(baseServer({ envEncrypted: 'cipher-env' }))
    const safe = toSafeMcpServer(row)
    expect(safe).not.toHaveProperty('envEncrypted')
    expect(safe).not.toHaveProperty('headersEncrypted')
    expect(repos.mcpServers.getSafe(row.id)).not.toHaveProperty('envEncrypted')
  })

  test('工具缓存整组替换并去重，绑定全覆盖写入且去重', () => {
    const repos = setup()
    const server = repos.mcpServers.create(baseServer())
    const tools = repos.mcpServers.replaceTools(server.id, [
      { name: 'search', description: '搜索', inputSchemaJson: '{}' },
      { name: 'search', description: '重复项', inputSchemaJson: '{}' },
      { name: 'fetch', description: '抓取', inputSchemaJson: '{}' },
    ])
    expect(tools.map((t) => t.name)).toEqual(['fetch', 'search'])
    expect(tools.find((t) => t.name === 'search')?.description).toBe('搜索')

    const refreshed = repos.mcpServers.replaceTools(server.id, [
      { name: 'fetch', description: '抓取', inputSchemaJson: '{}' },
    ])
    expect(refreshed.map((t) => t.name)).toEqual(['fetch'])

    const persona = repos.personas.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '调研分身',
      modelConfigId: repos.modelConfigs.create({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: '本地',
        protocol: 'ollama',
        baseUrl: 'http://127.0.0.1:9',
        modelName: 'm',
      }).id,
    })
    repos.mcpServers.setBindings(persona.id, [
      { serverId: server.id, toolName: 'fetch' },
      { serverId: server.id, toolName: 'fetch' },
    ])
    expect(repos.mcpServers.listBindings(persona.id)).toHaveLength(1)
    repos.mcpServers.setBindings(persona.id, [])
    expect(repos.mcpServers.listBindings(persona.id)).toHaveLength(0)
  })
})
