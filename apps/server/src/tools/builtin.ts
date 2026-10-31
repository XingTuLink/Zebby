import type { Repositories, RoomRow, RoomTaskRow } from '@zebby/db'
import { TASK_NAME_MAX, type ConfigProposalDto, type TaskDraft } from '@zebby/shared'
import { builtinError, type BuiltinToolContext, type BuiltinToolResult } from './common.js'
import { parseTaskDraft, taskCreate, taskList, taskRunNow, taskUpdate } from './task.js'
import { sheetList, sheetRead, sheetWrite } from './sheet.js'
import { runJs } from './run-js.js'
import { docWrite } from './doc-write.js'
import { pdfWrite } from './pdf-write.js'
import { shellRun } from './shell/run.js'
import { fsRead, fsWrite } from './fs/tools.js'
import { configApply, configGet } from './config.js'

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
  /** always=始终列出；shell=房间开启 shell 后才列出；config=管理员发言触发时才列出 */
  availability?: 'always' | 'shell' | 'config'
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
    description: '把二维数组写入 Excel，另存为 .xlsx；给出 file 时基于原工作簿修改',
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
      '在受限沙箱同步执行 JavaScript（console/listFiles/readFile/writeFile），写出的文件存为产物',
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
    name: 'doc.write',
    description: '把 Markdown 写成 Word (.docx)；多份内容合并进同一文档',
    inputSchema: {
      type: 'object',
      properties: {
        output: { type: 'string', description: '新文件名，必须以 .docx 结尾（可省略）' },
        title: { type: 'string', description: '可选的文档大标题（居中，默认不加）' },
        content: { type: 'string', description: 'Markdown 正文（支持 # 标题、- 列表、``` 代码块、> 引用、--- 分割线）' },
        sections: {
          type: 'array',
          description:
            '可选，结构化段落数组，每项包含 type（heading/paragraph/bullet/numbered/quote/code/title/divider）、text、level',
        },
      },
      required: ['output'],
    },
  },
  {
    name: 'pdf.write',
    description: '把 Markdown 写成 PDF，使用服务器可用的中文字体；多份内容合并进同一文档',
    inputSchema: {
      type: 'object',
      properties: {
        output: { type: 'string', description: '新文件名，必须以 .pdf 结尾（可省略）' },
        title: { type: 'string', description: '可选的文档大标题（居中，默认不加）' },
        content: { type: 'string', description: 'Markdown 正文（支持 # 标题、- 列表、``` 代码块、> 引用、--- 分割线）' },
        sections: {
          type: 'array',
          description:
            '可选，结构化段落数组，每项包含 type（heading/paragraph/bullet/numbered/quote/code/title/divider）、text、level',
        },
      },
      required: ['output'],
    },
  },
  {
    name: 'skill.load',
    description:
      '按名字加载本分身已绑定的技能全文（技能索引里未展开的那些），返回技能正文；需要按某项专门流程做事时调用',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '技能名，取自技能索引' } },
      required: ['name'],
    },
  },
  {
    name: 'config.get',
    availability: 'config',
    description:
      '读取 Zebby 配置（模型、向量化、系统、成员/部门/角色、分身、房间、技能、外部工具）；section 可省略，缺省返回全量快照与可提议动作清单；仅在管理员发言触发的回合可用',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description:
            '读取区段：models / embedding / system / members / personas / rooms / skills / mcp / actions（中英文均可，如 分身 / 房间 / 技能 / 外部工具；单数 persona / room / skill 也可以）',
        },
        id: {
          type: 'string',
          description: '可选，单条详情的对象 id（配合 personas / rooms / skills / mcp 区段，技能返回正文）',
        },
      },
    },
  },
  {
    name: 'config.requestApproval',
    availability: 'config',
    description:
      '生成并弹出配置审批卡（分身、房间、技能、外部工具与全局配置）：调用成功即代表卡片已推送到房间，管理员确认后才写入。想让分身改配置就直接调用本工具并传 action + args；不要只口头说"已发审批卡"。禁止提交 env/headers/口令等凭据，删除均为归档',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '动作 id，如 persona.create / room.addPersona / skill.bind / mcpServer.create / system.set',
        },
        args: { type: 'object', description: '动作参数对象，字段见 config.get 的动作清单' },
      },
      required: ['action', 'args'],
    },
  },
  {
    name: 'shell.run',
    availability: 'shell',
    description:
      '在房间工作区执行一条命令，返回退出码与 stdout/stderr（需房间开启 shell）；超时上限 120 秒。写出的文件会自动登记为工作区产物',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的整条命令' },
        cwd: { type: 'string', description: '相对房间工作区的执行目录（可选）' },
        timeoutMs: { type: 'number', description: '超时毫秒，缺省 30000，上限 120000' },
        env: { type: 'object', description: '可选的环境变量（只接受白名单键）' },
      },
      required: ['command'],
    },
  },
  {
    name: 'fs.read',
    availability: 'shell',
    description:
      '读取房间工作区内的文本文件并返回带行号的内容；默认 200 行、上限 2000 行，敏感文件默认跳过',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对房间工作区的文件路径' },
        offset: { type: 'number', description: '起始行号（从 1 开始，缺省 1）' },
        limit: { type: 'number', description: '最多读取行数，缺省 200，上限 2000' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs.write',
    availability: 'shell',
    description:
      '写入或追加房间工作区内的文本文件（单文件上限 1 MB）；写出的文件会自动登记为工作区产物',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对房间工作区的文件路径' },
        content: { type: 'string', description: '要写入的文本内容' },
        mode: { type: 'string', description: 'overwrite（缺省）或 append' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'task.create',
    availability: 'config',
    description:
      '生成本房间定时任务草案（不落库，只返回草案与下次运行时间，需真人确认后创建）：给出名称、执行说明与 cron 表达式；仅在管理员发言触发的回合可用',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: `任务名称，最多 ${TASK_NAME_MAX} 字` },
        description: { type: 'string', description: '自然语言执行说明' },
        cronExpr: { type: 'string', description: '标准 5 段 cron，如 0 9 * * *' },
        timezone: { type: 'string', description: 'IANA 时区，缺省取服务器本地时区' },
        executorPersonaId: { type: 'string', description: '执行人分身 id 或名字（可选）' },
        reviewMode: { type: 'string', description: 'none / persona / human，缺省 none' },
        reviewerPersonaId: { type: 'string', description: 'reviewMode=persona 时的审阅人 id 或名字' },
        catchUp: { type: 'string', description: 'skip / once，缺省 skip' },
        outputSpec: {
          type: 'object',
          description: '产出要求：requireSummary/requireSources/requireDate/minItems/windowDays',
        },
      },
      required: ['name', 'description', 'cronExpr'],
    },
  },
  {
    name: 'task.update',
    availability: 'config',
    description:
      '生成房间定时任务的修改草案（不落库，只返回变更内容供真人确认）：按 id 或名称指认任务，传入要改的字段；仅在管理员发言触发的回合可用',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务 id 或名称' },
        name: { type: 'string', description: '新的任务名称' },
        description: { type: 'string', description: '新的执行说明' },
        cronExpr: { type: 'string', description: '新的 cron 表达式' },
        timezone: { type: 'string', description: '新的时区' },
        executorPersonaId: { type: 'string', description: '新的执行人 id 或名字' },
        reviewMode: { type: 'string', description: 'none / persona / human' },
        reviewerPersonaId: { type: 'string', description: '新的审阅人 id 或名字' },
        catchUp: { type: 'string', description: 'skip / once' },
        outputSpec: { type: 'object', description: '新的产出要求' },
        enabled: { type: 'boolean', description: '是否启用' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'task.runNow',
    availability: 'config',
    description:
      '立即运行一次房间定时任务（一次性，不修改 cron 与下次排期）：按 id 或名称指认任务；仅在管理员发言触发的回合可用',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string', description: '任务 id 或名称' } },
      required: ['taskId'],
    },
  },
  {
    name: 'task.list',
    availability: 'config',
    description:
      '列出本房间的定时任务与最近运行结果；仅在管理员发言触发的回合可用',
    inputSchema: {
      type: 'object',
      properties: {
        includeDisabled: { type: 'boolean', description: '是否包含停用任务，缺省 true' },
      },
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

/** 单次加载的技能正文上限：技能全文也不该把本轮上下文吃满 */
const SKILL_LOAD_BODY_MAX = 20_000

/**
 * 按名字加载本分身已绑定的技能全文。
 * 上下文里只给未展开技能的名称与描述，模型需要具体做法时按索引名字来取；
 * 只认已绑定给本分身的技能，避免越权读别人或库里的技能。
 */
function skillLoad(
  repos: Repositories,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
): BuiltinToolResult {
  const raw = typeof args.name === 'string' ? args.name.trim() : ''
  if (!raw) return builtinError('必须给出技能名 name')
  const rows = repos.skills.listForPersona(context.personaId)
  const normalize = (value: string) => value.trim().toLowerCase()
  const hit =
    rows.find((row) => row.name === raw) ??
    rows.find((row) => normalize(row.name) === normalize(raw))
  if (!hit) {
    const available = rows.map((row) => row.name).join('、')
    return builtinError(
      available
        ? `没有绑定名为「${raw}」的技能；可加载的技能：${available}`
        : `没有绑定名为「${raw}」的技能；你当前没有可加载的技能`,
    )
  }
  const body = hit.body.trim()
  if (!body) return builtinError(`技能「${hit.name}」没有正文，无法加载`)
  const text =
    body.length > SKILL_LOAD_BODY_MAX
      ? `${body.slice(0, SKILL_LOAD_BODY_MAX)}\n（技能正文超出加载上限，后续内容已省略）`
      : body
  return { text: `【技能：${hit.name}】\n${text}`, isError: false }
}

/** 内置工具调度器：工作表读写与受限脚本执行 */
export class BuiltinTools {
  /** 手动运行定时任务的入口；执行服务就绪后由 index.ts 注入 */
  private runTask?: (task: RoomTaskRow) => void

  constructor(
    private readonly repos: Repositories,
    private readonly filesDir: string,
    /** 产物落盘后的回调：广播 workspace.updated、触发向量索引 */
    private readonly onArtifact?: (room: RoomRow) => void,
    /** 配置提案登记后的回调：广播审批卡 */
    private readonly onConfigProposed?: (room: RoomRow, proposal: ConfigProposalDto) => void,
    /** 任务草案生成后的回调：登记待确认提案并推送弹窗事件 */
    private readonly onTaskProposed?: (
      room: RoomRow,
      draft: TaskDraft,
      messageId?: string,
      turnId?: string,
    ) => void,
  ) {}

  /** 注入手动运行入口：避免构造顺序上先建工具、后建执行服务的循环依赖 */
  setTaskRunner(runner: (task: RoomTaskRow) => void): void {
    this.runTask = runner
  }

  /** 草案成功生成时交给上层登记并推送；解析失败静默跳过，不影响工具结果 */
  private proposeTask(context: BuiltinToolContext, result: BuiltinToolResult): void {
    if (result.isError || !this.onTaskProposed) return
    const draft = parseTaskDraft(result.text)
    if (draft && draft.roomId === context.room.id) {
      this.onTaskProposed(context.room, draft, context.messageId, context.turnId)
    }
  }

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
        case 'doc.write':
          return await docWrite(this.repos, this.filesDir, context, args, artifact)
        case 'pdf.write':
          return await pdfWrite(this.repos, this.filesDir, context, args, artifact)
        case 'skill.load':
          return skillLoad(this.repos, context, args)
        case 'shell.run':
          return await shellRun(this.repos, this.filesDir, context, args, artifact)
        case 'fs.read':
          return fsRead(this.filesDir, context, args)
        case 'fs.write':
          return await fsWrite(this.repos, this.filesDir, context, args, artifact)
        case 'config.get':
          if (!context.configAccess) {
            return builtinError('未获授权：全局配置工具仅对管理员发言触发的回合开放')
          }
          return configGet(this.repos, context.room, args)
        case 'config.requestApproval':
          if (!context.configAccess || !context.messageId) {
            return builtinError('未获授权：全局配置工具仅对管理员发言触发的回合开放')
          }
          return configApply(
            this.repos,
            context.room,
            context.personaId,
            context.messageId,
            args,
            this.onConfigProposed,
          )
        case 'task.create': {
          if (!context.configAccess) {
            return builtinError('未获授权：定时任务工具仅对管理员发言触发的回合开放')
          }
          const result = taskCreate(this.repos, context.room, context.personaId, args)
          this.proposeTask(context, result)
          return result
        }
        case 'task.update': {
          if (!context.configAccess) {
            return builtinError('未获授权：定时任务工具仅对管理员发言触发的回合开放')
          }
          const result = taskUpdate(this.repos, context.room, args)
          this.proposeTask(context, result)
          return result
        }
        case 'task.runNow':
          if (!context.configAccess) {
            return builtinError('未获授权：定时任务工具仅对管理员发言触发的回合开放')
          }
          return taskRunNow(this.repos, context.room, args, this.runTask)
        case 'task.list':
          if (!context.configAccess) {
            return builtinError('未获授权：定时任务工具仅对管理员发言触发的回合开放')
          }
          return taskList(this.repos, context.room, args)
        default:
          return builtinError(`未知的内置工具 ${tool}`)
      }
    } catch (err) {
      return builtinError(err instanceof Error ? err.message : String(err))
    }
  }
}
