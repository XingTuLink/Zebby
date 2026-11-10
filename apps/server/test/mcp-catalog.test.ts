import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { TOOL_CATALOG_BUDGET, TOOL_CATALOG_MAX, buildToolsBlock } from '../src/mcp/tool-catalog.js'
import { ToolRunner } from '../src/mcp/tool-runner.js'
import { BuiltinTools } from '../src/tools/builtin.js'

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

  test('没有绑定或绑定工具不存在时仍列出内置工具，不列 MCP 工具', () => {
    const { repos, persona, room } = setup()
    const empty = buildToolsBlock(repos, room, persona)!
    expect(empty).toContain('内置工具 / sheet.read')
    expect(empty).toContain('内置工具 / run_js')
    expect(empty).not.toContain('web.fetch')
    const server = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'missing' }])
    const block = buildToolsBlock(repos, room, persona)!
    expect(block).toContain('内置工具 / sheet.write')
    expect(block).not.toContain('搜索服务器 / search')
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

  test('归档或停用的服务器不注入，但内置工具仍在', () => {
    const { repos, persona, room } = setup()
    const archived = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.setBindings(persona.id, [{ serverId: archived.id, toolName: 'search' }])
    repos.mcpServers.archive(archived.id)
    const archivedBlock = buildToolsBlock(repos, room, persona)!
    expect(archivedBlock).toContain('内置工具 / sheet.list')
    expect(archivedBlock).not.toContain('搜索服务器 / search')

    const disabled = addServer(repos, [{ name: 'search', description: '联网搜索' }])
    repos.mcpServers.update(disabled.id, { enabled: false })
    repos.mcpServers.setBindings(persona.id, [{ serverId: disabled.id, toolName: 'search' }])
    const disabledBlock = buildToolsBlock(repos, room, persona)!
    expect(disabledBlock).toContain('内置工具 / sheet.list')
    expect(disabledBlock).not.toContain('搜索服务器 / search')
  })

  test('超过工具数上限时，其余工具进入紧凑行并保留必填参数', () => {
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
    // 内置工具先占名额，其余 MCP 工具按预算展开；超出的进入紧凑行
    const expanded = TOOL_CATALOG_MAX - 8
    const lastExpanded = `tool_${String(expanded - 1).padStart(2, '0')}`
    const firstOverflow = `tool_${String(expanded).padStart(2, '0')}`
    expect(block).toContain(lastExpanded)
    expect(block).not.toContain(`${firstOverflow}：`)
    expect(block).toContain(`${firstOverflow}(query:string)`)
    expect(block).toContain('必填参数')
  })

  test('shell 未开启时不列 shell/fs 工具，开启后列出', () => {
    const { repos, persona, room } = setup()
    const off = buildToolsBlock(repos, room, persona)!
    expect(off).not.toContain('shell.run')
    expect(off).not.toContain('fs.read')
    repos.rooms.patch(room.id, { settingsJson: JSON.stringify({ shell: { enabled: true } }) })
    const on = buildToolsBlock(repos, repos.rooms.get(room.id)!, persona)!
    expect(on).toContain('shell.run')
    expect(on).toContain('fs.write')
  })

  test('超出字符预算的工具进入紧凑行：服务器分组且带必填参数', () => {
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
    expect(block).toContain('tool_00')
    const compact = block.slice(block.indexOf('（其余已绑定工具'))
    // 同一服务器只写一次前缀，每个溢出工具都带必填参数
    expect(compact.match(/搜索服务器 \//g)).toHaveLength(1)
    expect(compact).toContain('(query:string)')
    // 清单预算 4000 + 溢出紧凑行 600 + 前后固定提示语（内置工具增多时随之上浮）
    expect(block.length).toBeLessThan(TOOL_CATALOG_BUDGET + 1600)
  })
})

describe('MCP 工具授权解析', () => {
  const runner = (repos: Repositories) => new ToolRunner(repos, {} as never)

  test('模型省略服务器名末尾的版本括注：仍命中启用中的服务器', () => {
    const { repos, persona } = setup()
    const server = addServer(
      repos,
      [{ name: 'web_search', description: '联网搜索' }],
      'z-search（0.3.1）',
    )
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'web_search' }])
    const [prepared] = runner(repos).prepare(persona, [
      { server: 'z-search', tool: 'web_search', arguments: {} },
    ])
    expect(prepared!.record.status).toBe('running')
  })

  test('同名启用服务器多于一台：不猜测，仍按未授权拒绝', () => {
    const { repos, persona } = setup()
    const first = addServer(
      repos,
      [{ name: 'web_search', description: '联网搜索' }],
      'z-search（0.3.1）',
    )
    const second = addServer(
      repos,
      [{ name: 'web_search', description: '联网搜索' }],
      'z-search（0.3.2）',
    )
    repos.mcpServers.setBindings(persona.id, [
      { serverId: first.id, toolName: 'web_search' },
      { serverId: second.id, toolName: 'web_search' },
    ])
    const [prepared] = runner(repos).prepare(persona, [
      { server: 'z-search', tool: 'web_search', arguments: {} },
    ])
    expect(prepared!.record.status).toBe('denied')
    expect(prepared!.record.deniedReason).toBe('serverAmbiguous')
  })

  test('模型写的是停用服务器的完整名字：回退到同名唯一启用服务器', () => {
    const { repos, persona } = setup()
    const active = addServer(
      repos,
      [{ name: 'web_search', description: '联网搜索' }],
      'z-search（0.3.1）',
    )
    const disabled = addServer(
      repos,
      [{ name: 'web_search', description: '联网搜索' }],
      'z-search（0.2.9）',
    )
    repos.mcpServers.update(disabled.id, { enabled: false })
    repos.mcpServers.setBindings(persona.id, [{ serverId: active.id, toolName: 'web_search' }])
    const [prepared] = runner(repos).prepare(persona, [
      { server: 'z-search（0.2.9）', tool: 'web_search', arguments: {} },
    ])
    // 精确名命中的是停用旧版本，但归一名字只有一台启用服务器，回退后放行
    expect(prepared!.record.status).toBe('running')
    expect(prepared!.record.serverId).toBe(active.id)
  })
})

describe('拒绝原因区分', () => {
  const runner = (repos: Repositories) => new ToolRunner(repos, {} as never)

  test('未勾选、服务器停用、服务器归档、工具下线、服务器不存在分别给出原因', () => {
    const { repos, persona } = setup()
    const server = addServer(repos, [{ name: 'web_search', description: '联网搜索' }])

    const [unbound] = runner(repos).prepare(persona, [
      { server: '搜索服务器', tool: 'web_search', arguments: {} },
    ])
    expect(unbound!.record.deniedReason).toBe('notBound')

    repos.mcpServers.update(server.id, { enabled: false })
    const [disabled] = runner(repos).prepare(persona, [
      { server: '搜索服务器', tool: 'web_search', arguments: {} },
    ])
    expect(disabled!.record.deniedReason).toBe('serverDisabled')

    repos.mcpServers.update(server.id, { enabled: true })
    repos.mcpServers.archive(server.id)
    const [archived] = runner(repos).prepare(persona, [
      { server: '搜索服务器', tool: 'web_search', arguments: {} },
    ])
    expect(archived!.record.deniedReason).toBe('serverArchived')

    const fresh = addServer(repos, [{ name: 'web_search', description: '联网搜索' }], '新服务器')
    repos.mcpServers.setBindings(persona.id, [{ serverId: fresh.id, toolName: 'missing' }])
    const [missing] = runner(repos).prepare(persona, [
      { server: '新服务器', tool: 'missing', arguments: {} },
    ])
    expect(missing!.record.deniedReason).toBe('toolMissing')

    const [notFound] = runner(repos).prepare(persona, [
      { server: '不存在的服务器', tool: 'web_search', arguments: {} },
    ])
    expect(notFound!.record.deniedReason).toBe('serverNotFound')
  })

  test('内置工具区分房间工具闸、shell 开关与管理员身份', () => {
    const { repos, persona, room } = setup()
    const builtinRunner = new ToolRunner(repos, {} as never, new BuiltinTools(repos, tmpdir()))

    const [shell] = builtinRunner.prepare(
      persona,
      [{ server: '内置工具', tool: 'shell.run', arguments: {} }],
      'running',
      { room, personaId: persona.id },
    )
    expect(shell!.record.deniedReason).toBe('shellOff')

    const [config] = builtinRunner.prepare(
      persona,
      [{ server: '内置工具', tool: 'task.list', arguments: {} }],
      'running',
      { room, personaId: persona.id },
    )
    expect(config!.record.deniedReason).toBe('configOff')

    const offRoom = repos.rooms.patch(room.id, {
      settingsJson: JSON.stringify({ toolsEnabled: false }),
    })!
    const [closed] = builtinRunner.prepare(
      persona,
      [{ server: '内置工具', tool: 'task.list', arguments: {} }],
      'running',
      { room: offRoom, personaId: persona.id },
    )
    expect(closed!.record.deniedReason).toBe('roomToolsOff')
  })
})

describe('外部工具目录检索', () => {
  /** 直接建服务器并写入带自定义 schema 的工具，用于检索与详情断言 */
  function addWecomServer(repos: Repositories) {
    const server = repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '企业微信',
      nameKey: '企业微信',
      transport: 'stdio',
      command: 'bun',
      argsJson: '[]',
    })
    repos.mcpServers.replaceTools(server.id, [
      {
        name: 'send_message',
        description: '发送企业微信消息',
        inputSchemaJson: JSON.stringify({
          type: 'object',
          properties: { user: { type: 'string' }, text: { type: 'string' } },
          required: ['user', 'text'],
        }),
      },
      {
        name: 'list_departments',
        description: '列出部门',
        inputSchemaJson: JSON.stringify({ type: 'object', properties: {} }),
      },
    ])
    return server
  }

  test('tool.search 命中未绑定工具，给出服务器 id、必填参数与绑定提示', async () => {
    const { repos, persona, room } = setup()
    const server = addWecomServer(repos)
    const builtin = new BuiltinTools(repos, tmpdir())
    const result = await builtin.run(
      'tool.search',
      { query: '消息' },
      { room, personaId: persona.id },
    )
    expect(result.isError).toBe(false)
    expect(result.text).toContain('企业微信')
    expect(result.text).toContain(server.id)
    expect(result.text).toContain('send_message')
    expect(result.text).toContain('必填：user:string, text:string')
    expect(result.text).toContain('未绑定的工具无法直接调用')
    expect(result.text).not.toContain('list_departments')
  })

  test('tool.search 支持分页，并提示下一页 offset', async () => {
    const { repos, persona, room } = setup()
    const server = addServer(
      repos,
      Array.from({ length: 5 }, (_, index) => ({
        name: `tool_${index}`,
        description: `第 ${index} 个工具`,
      })),
    )
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'tool_0' }])
    const builtin = new BuiltinTools(repos, tmpdir())
    const result = await builtin.run(
      'tool.search',
      { limit: 2, offset: 2 },
      { room, personaId: persona.id },
    )
    expect(result.text).toContain('命中 5 个')
    expect(result.text).toContain('本次返回 3—4 个')
    expect(result.text).toContain('还有 1 个，用 offset=4 继续')
  })

  test('tool.search 的 bound 范围只看本分身已绑定的工具', async () => {
    const { repos, persona, room } = setup()
    const server = addWecomServer(repos)
    repos.mcpServers.setBindings(persona.id, [
      { serverId: server.id, toolName: 'send_message' },
    ])
    const builtin = new BuiltinTools(repos, tmpdir())
    const result = await builtin.run(
      'tool.search',
      { scope: 'bound' },
      { room, personaId: persona.id },
    )
    expect(result.text).toContain('send_message')
    expect(result.text).not.toContain('list_departments')
  })

  test('tool.describe 返回完整说明与参数，未绑定时明确不能调用', async () => {
    const { repos, persona, room } = setup()
    addWecomServer(repos)
    const builtin = new BuiltinTools(repos, tmpdir())
    const result = await builtin.run(
      'tool.describe',
      { server: '企业微信', tool: 'send_message' },
      { room, personaId: persona.id },
    )
    expect(result.isError).toBe(false)
    expect(result.text).toContain('发送企业微信消息')
    expect(result.text).toContain('未绑定')
    expect(result.text).toContain('"required":["user","text"]')
  })

  test('tool.describe 找不到工具时列出可用工具名', async () => {
    const { repos, persona, room } = setup()
    addWecomServer(repos)
    const builtin = new BuiltinTools(repos, tmpdir())
    const result = await builtin.run(
      'tool.describe',
      { server: '企业微信', tool: '不存在' },
      { room, personaId: persona.id },
    )
    expect(result.isError).toBe(true)
    expect(result.text).toContain('send_message')
    expect(result.text).toContain('list_departments')
  })

  test('工具清单附带连接器目录：给出服务器 id、工具数并指路 tool.search', () => {
    const { repos, persona, room } = setup()
    const server = addWecomServer(repos)
    const block = buildToolsBlock(repos, room, persona)!
    expect(block).toContain('外部工具服务器')
    expect(block).toContain(`企业微信（id: ${server.id}）：2 个工具，已绑定 0 个`)
    expect(block).toContain('tool.search')
    expect(block).toContain('内置工具 / tool.describe')
  })
})
