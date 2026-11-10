import { describe, expect, test, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { ToolRunner } from '../src/mcp/tool-runner.js'

let opened: OpenedDatabase | null = null
let scratchDir = ''

function setup() {
  // 临时目录一律由 mkdtempSync 生成绝对路径：清理只针对这一个目录，不触碰仓库
  scratchDir = mkdtempSync(join(tmpdir(), `zebby-mcp-resolution-${randomUUID()}-`))
  opened = openDatabase({ path: join(scratchDir, 'test.db') })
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
  return { repos, persona }
}

function addServer(
  repos: Repositories,
  name: string,
  tools: string[] = ['web_search'],
  workspaceId = DEFAULT_WORKSPACE_ID,
) {
  const server = repos.mcpServers.create({
    workspaceId,
    name,
    nameKey: name,
    transport: 'stdio',
    command: 'bun',
    argsJson: '[]',
  })
  repos.mcpServers.replaceTools(
    server.id,
    tools.map((tool) => ({
      name: tool,
      description: '联网搜索',
      inputSchemaJson: JSON.stringify({ type: 'object', properties: {} }),
    })),
  )
  return server
}

afterEach(() => {
  opened?.close()
  opened = null
  // 仅递归删除本用例 mkdtempSync 生成的临时目录，且必须确实位于系统临时目录下
  if (scratchDir && scratchDir.startsWith(tmpdir())) {
    try {
      rmSync(assertSafeRemovalPath(scratchDir), { recursive: true, force: true })
    } catch {
      // 临时目录偶发占用可留
    }
  }
  scratchDir = ''
})

describe('服务器匹配', () => {
  test('server 传服务器 id 也能命中', () => {
    const { repos, persona } = setup()
    const server = addServer(repos, '搜索服务器')
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'web_search' }])
    const [prepared] = new ToolRunner(repos, {} as never).prepare(persona, [
      { server: server.id, tool: 'web_search', arguments: {} },
    ])
    expect(prepared!.record.status).toBe('running')
    expect(prepared!.record.serverId).toBe(server.id)
    expect(prepared!.record.serverName).toBe('搜索服务器')
  })

  test('名字里的连续空白、不换行空格、全角空格折叠后仍命中', () => {
    const { repos, persona } = setup()
    const server = addServer(repos, '搜索 服务器')
    repos.mcpServers.setBindings(persona.id, [{ serverId: server.id, toolName: 'web_search' }])
    const runner = new ToolRunner(repos, {} as never)
    for (const name of ['  搜索   服务器  ', '搜索\u00a0服务器', '搜索\u3000服务器']) {
      const [prepared] = runner.prepare(persona, [
        { server: name, tool: 'web_search', arguments: {} },
      ])
      expect(prepared!.record.status).toBe('running')
      expect(prepared!.record.serverId).toBe(server.id)
    }
  })
})

describe('拒绝原因分类', () => {
  const runner = (repos: Repositories, pool: unknown = {}) =>
    new ToolRunner(repos, pool as never)

  test('解析不到但连接池里仍可用：返回 toolUnavailable 而不是 serverNotFound', () => {
    const { repos, persona } = setup()
    // 连接池是账号级的：另一工作区的服务器在池中可用，本工作区却解析不到
    const other = repos.workspaces.create({ id: randomUUID(), name: '另一工作区' })
    const server = addServer(repos, '搜索服务器', ['web_search'], other.id)
    const [prepared] = runner(repos, { usableServerIds: () => [server.id] }).prepare(persona, [
      { server: server.id, tool: 'web_search', arguments: {} },
    ])
    expect(prepared!.record.status).toBe('denied')
    expect(prepared!.record.deniedReason).toBe('toolUnavailable')
  })

  test('停用与归档服务器被省略括注写法引用时归到各自分类', () => {
    const { repos, persona } = setup()
    const disabled = addServer(repos, 'a-search（0.3.1）')
    repos.mcpServers.update(disabled.id, { enabled: false })
    const archived = addServer(repos, 'b-search（0.2.9）')
    repos.mcpServers.archive(archived.id)
    const instance = runner(repos)

    const [disabledCall] = instance.prepare(persona, [
      { server: 'a-search', tool: 'web_search', arguments: {} },
    ])
    expect(disabledCall!.record.deniedReason).toBe('serverDisabled')

    const [archivedCall] = instance.prepare(persona, [
      { server: 'b-search', tool: 'web_search', arguments: {} },
    ])
    expect(archivedCall!.record.deniedReason).toBe('serverArchived')
  })

  test('内置工具的合成服务器名 native 单独归类，不落到 serverNotFound', () => {
    const { repos, persona } = setup()
    const [prepared] = runner(repos).prepare(persona, [
      { server: 'native', tool: '不存在的函数', arguments: {} },
    ])
    expect(prepared!.record.status).toBe('denied')
    expect(prepared!.record.deniedReason).toBe('toolUnavailable')
  })

  test('拒绝时输出一行排查日志', () => {
    const { repos, persona } = setup()
    const original = console.warn
    const lines: string[] = []
    console.warn = (...args: unknown[]) => {
      lines.push(args.map((arg) => String(arg)).join(' '))
    }
    try {
      runner(repos).prepare(persona, [
        { server: '幽灵服务器', tool: 'web_search', arguments: {} },
      ])
    } finally {
      console.warn = original
    }
    expect(lines).toHaveLength(1)
    expect(lines[0]).toBe(
      '[mcp] 工具调用被拒绝 reason=serverNotFound server="幽灵服务器" tool="web_search"',
    )
  })
})
