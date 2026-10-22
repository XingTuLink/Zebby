import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { createCipher, type SecretCipher } from '@zebby/model-gateway'
import { McpClientManager } from '../src/mcp/client-manager.js'
import {
  McpSecretError,
  parseArgs,
  redactArguments,
  redactKnownSecrets,
  sealSecrets,
  secretKeys,
  unsealSecrets,
} from '../src/mcp/secrets.js'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'

const fixture = join(import.meta.dir, 'fixtures', 'mock-mcp-stdio.ts')

let opened: OpenedDatabase | null = null
let manager: McpClientManager | null = null
let dbPath = ''

function setup(): { repos: ReturnType<typeof createRepositories>; cipher: SecretCipher; mcp: McpClientManager } {
  dbPath = join(tmpdir(), `zebby-mcp-client-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  manager = new McpClientManager(repos, cipher)
  return { repos, cipher, mcp: manager }
}

function stdioServer(
  repos: ReturnType<typeof createRepositories>,
  overrides: Record<string, unknown> = {},
) {
  return repos.mcpServers.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: `mock-${randomUUID().slice(0, 6)}`,
    nameKey: `mock-${randomUUID().slice(0, 6)}`,
    transport: 'stdio',
    command: process.execPath,
    argsJson: JSON.stringify([fixture]),
    connectTimeoutMs: 20_000,
    callTimeoutMs: 5_000,
    ...overrides,
  })
}

afterEach(async () => {
  await manager?.closeAll()
  manager = null
  opened?.close()
  opened = null
  if (dbPath) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true })
      } catch {
        // 子进程刚退出时文件可能短暂占用
      }
    }
  }
})

describe('MCP 连接池', () => {
  test('stdio 握手后可列工具并调用，失败结果带 isError', async () => {
    const { repos, mcp } = setup()
    const server = stdioServer(repos)

    const tools = await mcp.listTools(server.id)
    expect(tools.map((tool) => tool.name).sort()).toEqual(['echo', 'fail', 'slow'])
    expect(tools.find((tool) => tool.name === 'echo')?.description).toBe('回显输入文本')

    const ok = await mcp.callTool(server.id, 'echo', { text: '你好' })
    expect(ok.isError).toBe(false)
    expect(ok.text).toBe('echo:你好')

    const failed = await mcp.callTool(server.id, 'fail', {})
    expect(failed.isError).toBe(true)
    expect(failed.text).toContain('工具内部失败')
  }, 30_000)

  test('调用超时会断开连接并给出 mcp.callTimeout', async () => {
    const { repos, mcp } = setup()
    const server = stdioServer(repos, { callTimeoutMs: 300 })
    await expect(mcp.callTool(server.id, 'slow', { ms: 30_000 })).rejects.toMatchObject({
      errorKey: 'mcp.callTimeout',
    })
  }, 30_000)

  test('停用或归档的服务器拒绝调用', async () => {
    const { repos, mcp } = setup()
    const disabled = stdioServer(repos, { enabled: false })
    await expect(mcp.listTools(disabled.id)).rejects.toMatchObject({
      errorKey: 'mcp.serverUnavailable',
    })
    const archived = stdioServer(repos)
    repos.mcpServers.archive(archived.id)
    await expect(mcp.callTool(archived.id, 'echo', { text: 'x' })).rejects.toMatchObject({
      errorKey: 'mcp.serverUnavailable',
    })
  })

  test('测试连接返回工具清单与延迟', async () => {
    const { repos, mcp } = setup()
    const server = stdioServer(repos)
    const probe = await mcp.probe(server.id)
    expect(probe.ok).toBe(true)
    expect(probe.errorKey).toBeNull()
    expect(probe.tools).toHaveLength(3)
    expect(probe.latencyMs).toBeGreaterThanOrEqual(0)
  }, 30_000)
})

describe('MCP 凭据与打码', () => {
  test('env 整体加解密，空值落 null，密文损坏抛错', () => {
    const cipher = createCipher(Buffer.from('k'.repeat(32)))
    const sealed = sealSecrets(cipher, { GITHUB_TOKEN: 'ghp_abcdef', EMPTY: '' })
    expect(sealed).not.toBeNull()
    expect(sealed).not.toContain('ghp_abcdef')
    expect(unsealSecrets(cipher, sealed)).toEqual({ GITHUB_TOKEN: 'ghp_abcdef', EMPTY: '' })
    expect(secretKeys(cipher, sealed)).toEqual(['EMPTY', 'GITHUB_TOKEN'])
    expect(sealSecrets(cipher, {})).toBeNull()
    expect(() => unsealSecrets(cipher, 'not-a-cipher')).toThrow(McpSecretError)
    expect(secretKeys(cipher, 'not-a-cipher')).toEqual([])
  })

  test('参数按敏感键名打码，文本中已知凭据被替换', () => {
    expect(
      redactArguments({ query: 'x', apiKey: 'sk-live-123', nested: { password: 'p' } }),
    ).toEqual({ query: 'x', apiKey: '***', nested: { password: '***' } })
    expect(redactKnownSecrets('结果里出现了 ghp_abcdef 值', ['ghp_abcdef'])).toBe(
      '结果里出现了 *** 值',
    )
    expect(parseArgs('["--yes"]')).toEqual(['--yes'])
    expect(parseArgs('损坏')).toEqual([])
  })
})
