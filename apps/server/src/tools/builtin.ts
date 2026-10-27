import type { Repositories, RoomRow } from '@zebby/db'
import { builtinError, type BuiltinToolContext, type BuiltinToolResult } from './common.js'
import { sheetList, sheetRead, sheetWrite } from './sheet.js'
import { runJs } from './run-js.js'
import { webFetch } from './web-fetch.js'

export { ARTIFACT_DIR, builtinError } from './common.js'
export type { BuiltinToolContext, BuiltinToolResult } from './common.js'

/** 内置工具在工具块里使用的 server 名（模型可写 ASCII 别名） */
export const BUILTIN_SERVER_NAME = '内置工具'
const BUILTIN_SERVER_ALIASES = new Set([
  'builtin',
  'zebby',
  '内置',
  '内置工具',
  BUILTIN_SERVER_NAME,
])

export interface BuiltinToolDef {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, { type: string; description?: string }>
    required?: string[]
  }
}

/** 注入给模型的内置工具清单；与 MCP 工具同一套调用语法 */
export const BUILTIN_TOOLS: readonly BuiltinToolDef[] = [
  {
    name: 'sheet.list',
    description: '列出本房间的 Excel 文件；给出 file 时列出该工作簿的工作表与行列数',
    inputSchema: {
      type: 'object',
      properties: { file: { type: 'string', description: '工作区里的 xlsx 文件名（可选）' } },
    },
  },
  {
    name: 'sheet.read',
    description: '读取 Excel 指定区域，返回制表符分隔的表格文本',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '工作区里的 xlsx 文件名' },
        sheet: { type: 'string', description: '工作表名（缺省第一张）' },
        range: { type: 'string', description: '区域，如 A1:D20（缺省从头读取）' },
        maxRows: { type: 'number', description: '最多读取行数，缺省 50，上限 200' },
        maxCols: { type: 'number', description: '最多读取列数，缺省 12，上限 30' },
      },
      required: ['file'],
    },
  },
  {
    name: 'sheet.write',
    description:
      '把二维数组写入 Excel 并另存为新文件（不覆盖已有文件）；给出 file 时基于原工作簿复制修改',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '要基于的 xlsx 文件名（可选，缺省新建工作簿）' },
        sheet: { type: 'string', description: '工作表名（缺省沿用/新建 Sheet1）' },
        output: { type: 'string', description: '新文件名，必须以 .xlsx 结尾' },
        rows: { type: 'array', description: '二维数组，每个元素是一行单元格值' },
        startCell: { type: 'string', description: '起始单元格，如 B2（缺省 A1）' },
        append: { type: 'boolean', description: '为 true 时追加到现有最后一行之后' },
      },
      required: ['output', 'rows'],
    },
  },
  {
    name: 'run_js',
    description:
      '在受限沙箱同步执行 JavaScript；可用 console、listFiles、readFile、writeFile，写出的文件会存为工作区产物',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: '要执行的 JavaScript，必须同步完成' },
        files: { type: 'array', description: '需要读取的工作区文件名列表（可选）' },
        timeoutMs: { type: 'number', description: '执行超时毫秒，缺省 3000，上限 10000' },
      },
      required: ['code'],
    },
  },
  {
    name: 'web.fetch',
    description:
      '抓取指定 URL 的网页正文并转换为 Markdown 返回；支持 HTTP/HTTPS，带 SSRF 防护（拒绝内网、localhost）',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要读取的网页地址，必须是 http 或 https' },
        maxBytes: {
          type: 'number',
          description: '响应体读取上限字节数，缺省 5MB，上限 5MB（可按需调小以节省 token）',
        },
      },
      required: ['url'],
    },
  },
]

/** 模型写的 server 名是否指向内置工具（容忍 ASCII 别名与大小写） */
export function isBuiltinServerName(name: string): boolean {
  return BUILTIN_SERVER_ALIASES.has(name.trim().toLowerCase())
}

export function findBuiltinTool(name: string): BuiltinToolDef | null {
  const normalized = name.trim()
  return BUILTIN_TOOLS.find((tool) => tool.name === normalized) ?? null
}

/** 内置工具调度器：工作表读写与受限脚本执行 */
export class BuiltinTools {
  constructor(
    private readonly repos: Repositories,
    private readonly filesDir: string,
    /** 产物落盘后的回调：广播 workspace.updated、触发向量索引 */
    private readonly onArtifact?: (room: RoomRow) => void,
  ) {}

  async run(
    tool: string,
    args: Record<string, unknown>,
    context: BuiltinToolContext,
  ): Promise<BuiltinToolResult> {
    const artifact = () => this.onArtifact?.(context.room)
    try {
      switch (tool.trim()) {
        case 'sheet.list':
          return await sheetList(this.repos, context.room, args)
        case 'sheet.read':
          return await sheetRead(this.repos, context.room, args)
        case 'sheet.write':
          return await sheetWrite(this.repos, this.filesDir, context, args, artifact)
        case 'run_js':
          return await runJs(this.repos, this.filesDir, context, args, artifact)
        case 'web.fetch':
          return await webFetch(this.repos, this.filesDir, context, args)
        default:
          return builtinError(`未知的内置工具 ${tool}`)
      }
    } catch (err) {
      return builtinError(err instanceof Error ? err.message : String(err))
    }
  }
}
