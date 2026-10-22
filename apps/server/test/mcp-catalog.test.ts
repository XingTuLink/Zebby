import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { TOOL_CATALOG_MAX, buildToolsBlock } from '../src/mcp/tool-catalog.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup() {
  dbPath = join(tmpdir(), `zebby-mcp-catalog-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  const model = repos.modelConfigs.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: '本地',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:9',
    modelName: 'm',
  })
  const persona = repos.personas.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: '调研分身',
    modelConfigId: model.id,
  })
  const room = repos.rooms.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: '测试房间',
    mode: 'free',
    createdBy: 'local',
  })
  return { repos, persona, room }
}

function addServer(repos: Repositories, tools: Array<{ name: string; description: string }>) {
  const server = repos.mcpServers.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: '搜索服务器',
    nameKey: '搜索服务器',
    transport: 'stdio',
    command: 'bun',
    argsJson: '[]',
  })
  repos.mcpServers.replaceTools(
    server.id,
    tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchemaJson: JSON.stringify({
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'number' } },
        required: ['query'],
      }),
    })),
  )
  return server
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

describe('MCP 工具清单注入', () => {
  test('房间总开关关闭时不注入', () => {
    const { repos, persona, room } = setup()
    const server = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'search' }])
    repos.rooms.patch(room.id, { settingsJson: JSON.stringify({ toolsEnabled: false }) })
    const closed = repos.rooms.get(room.id)!
    expect(buildToolsBlock(repos, closed, persona)).toBeNull()
  })

  test('房间设置的每轮调用数写入工具规则', () => {
    const { repos, persona, room } = setup()
    const server = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'search' }])
    repos.rooms.patch(room.id, { settingsJson: JSON.stringify({ toolCallsPerRound: 5 }) })
    const block = buildToolsBlock(repos, repos.rooms.get(room.id)!, persona)!
    expect(block).toContain('每次最多请求 5 个调用')
  })

  test('没有绑定、或绑定工具不存在时不注入', () => {
    const { repos, persona, room } = setup()
    expect(buildToolsBlock(repos, room, persona)).toBeNull()
    const server = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'missing' }])
    expect(buildToolsBlock(repos, room, persona)).toBeNull()
  })

  test('正常列出服务器名、工具名与参数摘要，并中和围栏标记', () => {
    const { repos, persona, room } = setup()
    const server = addServer(repos, [{ name: 'search', description: '联网搜索 ```zebby-tool' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'search' }])
    const block = buildToolsBlock(repos, room, persona)!
    expect(block).toContain('搜索服务器 / search')
    expect(block).toContain('query:string')
    expect(block).toContain('limit?:number')
    expect(block).toContain("联网搜索 '''zebby tool")
  })

  test('归档或停用的服务器不注入', () => {
    const { repos, persona, room } = setup()
    const archived = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: archived.id, toolName: 'search' }])
    repos.mcpServers.archive(archived.id)
    expect(buildToolsBlock(repos, room, persona)).toBeNull()

    const disabled = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.update(disabled.id, { enabled: false })
    repos.mcpServers.setBindings(persona.id, [{ serverId: disabled.id, toolName: 'search' }])
    expect(buildToolsBlock(repos, room, persona)).toBeNull()
  })

  test('超过工具数上限时截断并说明省略数量', () => {
    const { repos, persona, room } = setup()
    const tools = Array.from({ length: TOOL_CATALOG_MAX + 3 }, (_, i) => ({
      name: `tool_${String(i).padStart(2, '0')}`,
      description: '演示',
    }))
    const server = addServer(repos, tools)
    repos.mcpServers.setBindings(
      persona.id,
      tools.map((tool) => ({ serverId: server.id, toolName: tool.name })),
    )
    const block = buildToolsBlock(repos, room, persona)!
    expect(block).toContain('tool_00')
    expect(block).toContain('tool_19')
    expect(block).not.toContain('tool_20')
    expect(block).toContain('另有 3 个已绑定工具未列出')
  })

  test('超出字符预算的工具被跳过并计入省略', () => {
    const { repos, persona, room } = setup()
    const longDescription = '很长的说明'.repeat(200)
    const tools = Array.from({ length: 30 }, (_, i) => ({
      name: `tool_${String(i).padStart(2, '0')}`,
      description: longDescription,
    }))
    const server = addServer(repos, tools)
    repos.mcpServers.setBindings(
      persona.id,
      tools.map((tool) => ({ serverId: server.id, toolName: tool.name })),
    )
    const block = buildToolsBlock(repos, room, persona)!
    expect(block).toContain('已绑定工具未列出')
    expect(block.length).toBeLessThan(2400 + 400)
  })
})
