/**
 * 测试用 MCP stdio 服务器：提供 echo / fail / slow 三个工具。
 * 由测试以 `bun <本文件>` 启动，避免依赖 npx 或网络。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const server = new McpServer({ name: 'zebby-mock', version: '1.0.0' })

server.tool('echo', '回显输入文本', { text: z.string() }, async ({ text }) => ({
  content: [{ type: 'text', text: `echo:${text}` }],
}))

server.tool('fail', '总是返回错误', {}, async () => ({
  content: [{ type: 'text', text: '工具内部失败' }],
  isError: true,
}))

server.tool('slow', '延迟指定毫秒后返回', { ms: z.number().int().optional() }, async ({ ms }) => {
  await new Promise((resolve) => setTimeout(resolve, ms ?? 30_000))
  return { content: [{ type: 'text', text: 'slow done' }] } as never
})

await server.connect(new StdioServerTransport())
