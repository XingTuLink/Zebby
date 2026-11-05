import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { buildNativeTools, resolveNativeToolCalls } from '../src/mcp/native-tools.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup() {
  dbPath = join(tmpdir(), `zebby-native-tools-${randomUUID()}.db`)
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

function addServer(
  repos: Repositories,
  tools: Array<{ name: string; description: string }>,
  name = '搜索服务器',
) {
  const server = repos.mcpServers.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name,
    nameKey: name,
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
        properties: { query: { type: 'string' } },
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

describe('原生工具声明', () => {
  test('房间总开关关闭时不发任何声明', () => {
    const { repos, persona, room } = setup()
    repos.rooms.patch(room.id, { settingsJson: JSON.stringify({ toolsEnabled: false }) })
    expect(buildNativeTools(repos, repos.rooms.get(room.id)!, persona)).toBeNull()
  })

  test('历史 nativeToolsEnabled=false 被忽略：仍然声明 tools，降级改由请求失败自动处理', () => {
    const { repos, persona, room } = setup()
    repos.rooms.patch(room.id, { settingsJson: JSON.stringify({ nativeToolsEnabled: false }) })
    const set = buildNativeTools(repos, repos.rooms.get(room.id)!, persona)
    expect(set).not.toBeNull()
    expect(set!.definitions.length).toBeGreaterThan(0)
  })

  test('内置工具：函数名为 ASCII，参数保留完整 JSON Schema', () => {
    const { repos, persona, room } = setup()
    const set = buildNativeTools(repos, room, persona)!
    const list = set.definitions.find((def) => def.name === 'zebby_sheet_list')!
    expect(list).toBeDefined()
    expect(list.parameters).toEqual({
      type: 'object',
      properties: { file: { type: 'string', description: expect.any(String) } },
    })
    expect(set.resolve.get('zebby_sheet_list')).toEqual({ server: '内置工具', tool: 'sheet.list' })
    // 未开启 shell 的房间不声明 shell 系列
    expect(set.definitions.some((def) => def.name === 'zebby_shell_run')).toBe(false)
  })

  test('MCP 绑定：中文服务器名折成 ASCII 序号名，归属写在描述里', () => {
    const { repos, persona, room } = setup()
    const server = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'search' }])
    const set = buildNativeTools(repos, room, persona)!
    const def = set.definitions.find((item) => item.name === 'mcp_1_search')!
    expect(def).toBeDefined()
    expect(def.description).toContain('搜索服务器 / search')
    expect(def.parameters).toEqual({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    })
    expect(set.resolve.get('mcp_1_search')).toEqual({ server: '搜索服务器', tool: 'search' })
  })

  test('绑定顺序变化后，模型沿用旧序号名仍能还原到同一个工具', () => {
    const { repos, persona, room } = setup()
    const sheet = addServer(repos, [{ name: 'smartsheet', description: '表格读写' }], '表格服务器')
    const doc = addServer(repos, [{ name: 'get_base_info', description: '读取文档' }], '文档服务器')
    // 先按「表格在前」的旧顺序：smartsheet 占 mcp_1
    repos.mcpServers.setBindings(persona.id, [
      { serverId: sheet.id, toolName: 'smartsheet' },
      { serverId: doc.id, toolName: 'get_base_info' },
    ])
    const old = buildNativeTools(repos, room, persona)!
    expect(old.resolve.get('mcp_1_smartsheet')).toEqual({ server: '表格服务器', tool: 'smartsheet' })

    // 解除后重新绑定：新绑定的 createdAt 更晚，smartsheet 排到后面，序号漂移
    repos.mcpServers.setBindings(persona.id, [{ serverId: doc.id, toolName: 'get_base_info' }])
    repos.mcpServers.setBindings(persona.id, [
      { serverId: doc.id, toolName: 'get_base_info' },
      { serverId: sheet.id, toolName: 'smartsheet' },
    ])
    const next = buildNativeTools(repos, room, persona)!
    expect(next.resolve.get('mcp_1_smartsheet')).toBeUndefined()
    const { requests } = resolveNativeToolCalls(
      next,
      [{ id: 'call_1', name: 'mcp_1_smartsheet', arguments: '{"action":"get_sheets"}' }],
      3,
    )
    // 旧函数名按工具名 token 兜底还原，不再被记成未绑定的 native 调用
    expect(requests[0]).toMatchObject({ server: '表格服务器', tool: 'smartsheet' })
  })

  test('同名工具出现在多个服务器时不做猜测', () => {
    const { repos, persona, room } = setup()
    const a = addServer(repos, [{ name: 'search', description: '搜索 A' }], '服务器 A')
    const b = addServer(repos, [{ name: 'search', description: '搜索 B' }], '服务器 B')
    repos.mcpServers.setBindings(persona.id, [
      { serverId: a.id, toolName: 'search' },
      { serverId: b.id, toolName: 'search' },
    ])
    const set = buildNativeTools(repos, room, persona)!
    const { requests } = resolveNativeToolCalls(
      set,
      [{ id: 'call_1', name: 'mcp_9_search', arguments: '{}' }],
      3,
    )
    expect(requests[0]).toMatchObject({ server: 'native', tool: 'mcp_9_search' })
  })

  test('归档或停用的服务器不声明，即便还有绑定', () => {
    const { repos, persona, room } = setup()
    const server = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'search' }])
    repos.mcpServers.archive(server.id)
    const set = buildNativeTools(repos, room, persona)!
    expect(set.definitions.some((def) => def.name.startsWith('mcp_'))).toBe(false)
  })
})

describe('原生调用还原', () => {
  test('按函数名还原宿主工具，未命中的调用记成未绑定但保留', () => {
    const { repos, persona, room } = setup()
    const server = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'search' }])
    const set = buildNativeTools(repos, room, persona)!
    const { requests } = resolveNativeToolCalls(
      set,
      [
        { id: 'call_1', name: 'mcp_1_search', arguments: '{"query":"zebby"}' },
        { id: 'call_2', name: 'not_declared', arguments: 'not json' },
      ],
      3,
    )
    expect(requests[0]).toEqual({
      id: 'call_1',
      nativeName: 'mcp_1_search',
      server: '搜索服务器',
      tool: 'search',
      arguments: { query: 'zebby' },
    })
    // 未知函数名不静默丢弃：交给执行器按未绑定拒绝，下一轮能看到失败说明
    expect(requests[1]).toMatchObject({ id: 'call_2', server: 'native', tool: 'not_declared' })
    expect(requests[1]!.arguments).toEqual({})
  })

  test('超过单轮额度的调用被截断并计数', () => {
    const { repos, persona, room } = setup()
    const set = buildNativeTools(repos, room, persona)!
    const { requests, dropped } = resolveNativeToolCalls(
      set,
      [
        { id: 'a', name: 'zebby_sheet_list', arguments: '{}' },
        { id: 'b', name: 'zebby_sheet_list', arguments: '{}' },
      ],
      1,
    )
    expect(requests).toHaveLength(1)
    expect(dropped).toBe(1)
  })
})
