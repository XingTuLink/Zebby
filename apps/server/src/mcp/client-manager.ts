import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { McpServerRow, Repositories } from '@zebby/db'
import type { SecretCipher } from '@zebby/model-gateway'
import { McpSecretError, parseArgs, unsealSecrets } from './secrets.js'

/** 常驻连接上限：超出按最久未用关闭 */
const MAX_CONNECTIONS = 8
/** 空闲回收阈值 */
const IDLE_CLOSE_MS = 5 * 60_000
/** 空闲扫描间隔 */
const SWEEP_INTERVAL_MS = 60_000
/** tools/list 的超时：元数据操作应当很快 */
const LIST_TOOLS_TIMEOUT_MS = 10_000
/** stderr 只保留尾部，避免子进程刷屏吃内存 */
const STDERR_TAIL_MAX = 4096

export interface McpToolDescriptor {
  name: string
  description: string
  inputSchemaJson: string
}

export interface McpCallResult {
  /** 工具是否自报失败（isError） */
  isError: boolean
  /** 拼平后的文本内容；图片等非文本项以占位符表示 */
  text: string
}

export interface McpProbeOutcome {
  ok: boolean
  errorKey: string | null
  latencyMs: number
  tools: McpToolDescriptor[]
  stderrTail?: string
}

/** 运行期错误统一带 messageKey，由上层决定如何呈现 */
export class McpRuntimeError extends Error {
  constructor(
    readonly errorKey: string,
    readonly stderrTail?: string,
  ) {
    super(errorKey)
    this.name = 'McpRuntimeError'
  }
}

interface CachedConnection {
  fingerprint: string
  client: Client
  transport: Transport
  tools: McpToolDescriptor[]
  lastUsedAt: number
  stderrTail: string
}

/** 取子进程需要的最小环境变量；用户配置的 env 在其后合并覆盖 */
function baseEnv(): Record<string, string> {
  const names = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'ComSpec',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'npm_config_cache',
  ]
  const out: Record<string, string> = {}
  for (const name of names) {
    const value = process.env[name]
    if (value !== undefined) out[name] = value
  }
  return out
}

function fingerprint(row: McpServerRow): string {
  return [
    row.updatedAt.getTime(),
    row.transport,
    row.command ?? '',
    row.argsJson,
    row.cwd ?? '',
    row.url ?? '',
    row.enabled ? '1' : '0',
  ].join(':')
}

function errnoName(err: unknown): string {
  if (err instanceof Error) return err.name
  return ''
}

/** SDK 的请求超时以 McpError(-32001) 抛出，兼容不同版本 */
function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as { code?: number }).code
  return code === -32001 || /timed out|timeout/i.test(err.message)
}

/** 拼平工具返回：text 项逐段保留，非文本项给占位说明 */
function flattenContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const typed = item as { type?: string; text?: string; mimeType?: string; uri?: string }
    if (typed.type === 'text' && typeof typed.text === 'string') {
      parts.push(typed.text)
    } else if (typed.type === 'image') {
      parts.push(`[图片 ${typed.mimeType ?? ''}]`.trim())
    } else if (typed.type === 'audio') {
      parts.push(`[音频 ${typed.mimeType ?? ''}]`.trim())
    } else if (typed.type === 'resource' && typed.uri) {
      parts.push(`[资源 ${typed.uri}]`)
    }
  }
  return parts.join('\n')
}

function timeoutError(errorKey: string): McpRuntimeError {
  return new McpRuntimeError(errorKey)
}

/** 等待 Promise 并与超时赛跑，超时触发清理 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  errorKey: string,
  onTimeout: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout()
          reject(timeoutError(errorKey))
        }, timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * MCP 连接池：懒连接、同连接串行调用、空闲回收、配置变更重连。
 * 连接是账号级常驻资源，与房间生命周期解耦；房间中止只取消当次调用。
 */
export class McpClientManager {
  private readonly connections = new Map<string, CachedConnection>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly sweepTimer: ReturnType<typeof setInterval>

  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
  ) {
    this.sweepTimer = setInterval(() => void this.closeIdle(), SWEEP_INTERVAL_MS)
    this.sweepTimer.unref?.()
  }

  /** 读取并校验服务器行：归档或停用一律按不可用处理 */
  private requireUsable(serverId: string): McpServerRow {
    const row = this.repos.mcpServers.get(serverId)
    if (!row || row.archivedAt !== null || !row.enabled) {
      throw new McpRuntimeError('mcp.serverUnavailable')
    }
    return row
  }

  /**
   * 传输候选：stdio 单一；HTTP 先 Streamable HTTP，握手失败再退 SSE。
   * 两个候选共享同一份脱敏后的 stderr 采集。
   */
  private buildTransports(row: McpServerRow): Array<{
    transport: Transport
    stderrTail: () => string
  }> {
    if (row.transport === 'stdio') {
      let stderr = ''
      const env = { ...baseEnv(), ...unsealSecrets(this.cipher, row.envEncrypted) }
      const transport = new StdioClientTransport({
        command: row.command ?? '',
        args: parseArgs(row.argsJson),
        cwd: row.cwd ?? undefined,
        env,
        stderr: 'pipe',
      })
      transport.stderr?.on('data', (chunk: Buffer | string) => {
        stderr = (stderr + String(chunk)).slice(-STDERR_TAIL_MAX)
      })
      return [{ transport, stderrTail: () => stderr }]
    }
    const url = new URL(row.url ?? '')
    const headers = unsealSecrets(this.cipher, row.headersEncrypted)
    const requestInit = Object.keys(headers).length > 0 ? { headers } : undefined
    if (row.transport === 'sse') {
      // 显式选 SSE：只走 SSEClientTransport，不先试 Streamable HTTP
      return [
        {
          transport: new SSEClientTransport(url, requestInit ? { requestInit } : undefined),
          stderrTail: () => '',
        },
      ]
    }
    // http：Streamable HTTP 优先，握手失败 fallback SSE
    return [
      {
        transport: new StreamableHTTPClientTransport(url, requestInit ? { requestInit } : undefined),
        stderrTail: () => '',
      },
      {
        transport: new SSEClientTransport(url, requestInit ? { requestInit } : undefined),
        stderrTail: () => '',
      },
    ]
  }

  private async connect(row: McpServerRow, timeoutMs: number): Promise<CachedConnection> {
    let lastError: unknown = null
    let lastStderr = ''
    for (const candidate of this.buildTransports(row)) {
      const client = new Client({ name: 'zebby', version: '0.5.0' }, { capabilities: {} })
      const closeQuietly = () => {
        void client.close().catch(() => undefined)
      }
      try {
        await withTimeout(
          client.connect(candidate.transport),
          timeoutMs,
          'mcp.connectTimeout',
          closeQuietly,
        )
        const listed = await withTimeout(
          client.listTools(undefined, { timeout: LIST_TOOLS_TIMEOUT_MS }),
          LIST_TOOLS_TIMEOUT_MS,
          'mcp.listToolsFailed',
          closeQuietly,
        )
        const tools = (listed.tools ?? []).map((tool) => ({
          name: tool.name,
          description: tool.description ?? '',
          inputSchemaJson: JSON.stringify(tool.inputSchema ?? {}),
        }))
        return {
          fingerprint: fingerprint(row),
          client,
          transport: candidate.transport,
          tools,
          lastUsedAt: Date.now(),
          stderrTail: candidate.stderrTail(),
        }
      } catch (err) {
        closeQuietly()
        lastError = err
        lastStderr = candidate.stderrTail()
        if (err instanceof McpRuntimeError && err.errorKey === 'mcp.connectTimeout') break
        if (err instanceof McpSecretError) break
      }
    }
    if (lastError instanceof McpRuntimeError) {
      throw lastError.stderrTail ? lastError : new McpRuntimeError(lastError.errorKey, lastStderr || undefined)
    }
    if (lastError instanceof McpSecretError) throw lastError
    throw new McpRuntimeError('mcp.connectFailed', lastStderr || undefined)
  }

  /** 复用同配置的连接；配置变更后重建 */
  private async ensureConnection(row: McpServerRow): Promise<CachedConnection> {
    const cached = this.connections.get(row.id)
    if (cached && cached.fingerprint === fingerprint(row)) {
      cached.lastUsedAt = Date.now()
      return cached
    }
    if (cached) await this.close(row.id)
    if (this.connections.size >= MAX_CONNECTIONS) {
      const oldest = [...this.connections.entries()].sort(
        (a, b) => a[1].lastUsedAt - b[1].lastUsedAt,
      )[0]
      if (oldest) await this.close(oldest[0])
    }
    const connection = await this.connect(row, row.connectTimeoutMs)
    this.connections.set(row.id, connection)
    return connection
  }

  /** 同一服务器上的调用串行执行，兼容不支持并发的 stdio server */
  private enqueue<T>(serverId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(serverId) ?? Promise.resolve()
    const next = previous.then(task, task)
    const queued = next.catch(() => undefined)
    this.queues.set(serverId, queued)
    void queued.then(() => {
      if (this.queues.get(serverId) === queued) this.queues.delete(serverId)
    })
    return next
  }

  /** 连接池里持有连接、且当前可用（未归档、已启用）的服务器 id */
  usableServerIds(): string[] {
    return [...this.connections.keys()].filter((id) => {
      const row = this.repos.mcpServers.get(id)
      return row !== null && row.archivedAt === null && row.enabled
    })
  }

  /** 读取工具清单；force 表示绕过缓存重新握手 */
  async listTools(serverId: string): Promise<McpToolDescriptor[]> {
    const row = this.requireUsable(serverId)
    const connection = await this.ensureConnection(row)
    return connection.tools
  }

  /** 执行一次工具调用；取消以 signal 透传给 SDK */
  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal } = {},
  ): Promise<McpCallResult> {
    const row = this.requireUsable(serverId)
    return this.enqueue(serverId, async () => {
      if (options.signal?.aborted) throw new McpRuntimeError('mcp.callAborted')
      const connection = await this.ensureConnection(row)
      connection.lastUsedAt = Date.now()
      try {
        const result = (await connection.client.callTool(
          { name: toolName, arguments: args },
          undefined,
          { timeout: row.callTimeoutMs, signal: options.signal },
        )) as {
          content?: unknown
          isError?: boolean
          structuredContent?: unknown
        }
        const text =
          flattenContent(result.content) ||
          (result.structuredContent ? JSON.stringify(result.structuredContent) : '')
        return { isError: Boolean(result.isError), text }
      } catch (err) {
        if (options.signal?.aborted || errnoName(err) === 'AbortError') {
          throw new McpRuntimeError('mcp.callAborted')
        }
        if (errnoName(err) === 'TimeoutError' || isTimeoutError(err)) {
          await this.close(serverId)
          throw new McpRuntimeError('mcp.callTimeout')
        }
        throw new McpRuntimeError('mcp.callFailed', connection.stderrTail || undefined)
      }
    })
  }

  /** 测试连接：握手 + 拉取工具清单，失败也返回结构化结果 */
  async probe(serverId: string): Promise<McpProbeOutcome> {
    const started = Date.now()
    try {
      const row = this.repos.mcpServers.get(serverId)
      if (!row) throw new McpRuntimeError('mcp.notFound')
      await this.close(serverId)
      const connection = await this.connect(row, row.connectTimeoutMs)
      this.connections.set(row.id, connection)
      return {
        ok: true,
        errorKey: null,
        latencyMs: Date.now() - started,
        tools: connection.tools,
      }
    } catch (err) {
      const errorKey = err instanceof McpRuntimeError ? err.errorKey : 'mcp.connectFailed'
      const stderrTail = err instanceof McpRuntimeError ? err.stderrTail : undefined
      return {
        ok: false,
        errorKey,
        latencyMs: Date.now() - started,
        tools: [],
        ...(stderrTail ? { stderrTail } : {}),
      }
    }
  }

  /** 配置变更或归档后立即断开，下次调用重新握手 */
  async invalidate(serverId: string): Promise<void> {
    await this.close(serverId)
  }

  private async close(serverId: string): Promise<void> {
    const cached = this.connections.get(serverId)
    if (!cached) return
    this.connections.delete(serverId)
    try {
      await cached.transport.close()
    } catch {
      // 子进程已退出或连接已断：忽略
    }
  }

  private async closeIdle(): Promise<void> {
    const now = Date.now()
    const idle = [...this.connections.entries()].filter(
      ([, connection]) => now - connection.lastUsedAt > IDLE_CLOSE_MS,
    )
    await Promise.all(idle.map(([serverId]) => this.close(serverId)))
  }

  /** 进程退出前统一关闭，避免 stdio 子进程残留 */
  async closeAll(): Promise<void> {
    clearInterval(this.sweepTimer)
    await Promise.all([...this.connections.keys()].map((serverId) => this.close(serverId)))
  }
}
