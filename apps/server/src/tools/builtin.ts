import type { Repositories, RoomRow, RoomTaskRow } from '@zebby/db'
import type { SecretCipher } from '@zebby/model-gateway'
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
import { toolDescribe, toolSearch } from './catalog.js'
import { mediaGenerate } from './media.js'
import { logRead, logSummary } from './logs.js'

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
  /**
   * always=始终列出；shell=房间开启 shell 后才列出；config=管理员发言触发时才列出；
   * image/video=工作区配置了对应能力的默认模型后才列出；
   * diagnostics=房间开启诊断且为管理员回合才列出；
   * shell-disabled=房间未开启 shell 时才列出（用于主动请求开启）。
   */
  availability?:
    | 'always'
    | 'shell'
    | 'config'
    | 'image'
    | 'video'
    | 'diagnostics'
    | 'shell-disabled'
  /** 只读工具：无落盘副作用，可与其他只读调用并发执行 */
  readOnly?: boolean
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
    readOnly: true,
    description: '列出本房间的 Excel 文件；给出 file 时列出该工作簿的工作表与行列数',
    inputSchema: {
      type: 'object',
      properties: { file: { type: 'string', description: '工作区里的 xlsx 文件名（可选）' } },
    },
  },
  {
    name: 'sheet.read',
    readOnly: true,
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
    readOnly: true,
    description:
      '按名字加载本分身已绑定的技能全文（技能索引里未展开的那些），返回技能正文；需要按某项专门流程做事时调用',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '技能名，取自技能索引' } },
      required: ['name'],
    },
  },
  {
    name: 'tool.search',
    availability: 'always',
    readOnly: true,
    description:
      '检索外部工具（MCP）目录：按关键词或服务器查工具名、说明与必填参数，支持 offset 翻页。上下文里只展开了部分工具，工具很多时先用它找到工具名；scope=bound 只看本分身已绑定的工具',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，匹配服务器名、工具名与说明；省略则列出全部' },
        server: { type: 'string', description: '只看某台服务器（服务器名或 id，可选）' },
        scope: { type: 'string', description: 'all（缺省，含未绑定工具）或 bound（只看已绑定）' },
        limit: { type: 'number', description: '返回条数，缺省 20，上限 50' },
        offset: { type: 'number', description: '翻页偏移，缺省 0' },
      },
    },
  },
  {
    name: 'tool.describe',
    availability: 'always',
    readOnly: true,
    description:
      '查看某个外部工具的完整说明与参数 schema（先用 tool.search 拿到服务器与工具名）；未绑定的工具会说明需要管理员勾选，或在 persona.create 提案里带上',
    inputSchema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: '服务器名或 id' },
        tool: { type: 'string', description: '工具名' },
      },
      required: ['server', 'tool'],
    },
  },
  {
    name: 'config.get',
    availability: 'always',
    readOnly: true,
    description:
      '读取 Zebby 配置（模型、向量化、系统、成员/部门/角色、分身、房间、技能、外部工具）；section 可省略。非管理员回合只能读到模型与分身区段（models / personas）。新增模型前先用它核对已有模型与动作清单；要补一个具备某种能力的分身时先查 personas 区段',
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
    availability: 'always',
    description:
      '生成配置审批卡并推送到房间：任何回合都可以提议 model.create / model.patch / model.delete（替用户配模型）、persona.create（新建分身）、room.addPersona（拉分身入席）；其余动作（房间设置、技能、外部工具、系统、成员）仅管理员回合可用。调用成功即代表卡片已推送，持配置权限的真人确认后才写入；不要只说"已发审批卡"。用户给出的地址、模型名、密钥等信息不齐时必须先向用户追问，不要臆造；密钥在审批卡里只会显示 ***',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '动作 id，如 model.create / model.patch / persona.create / room.addPersona / skill.bind / mcpServer.create / system.set',
        },
        args: { type: 'object', description: '动作参数对象，字段见 config.get 的动作清单' },
      },
      required: ['action', 'args'],
    },
  },
  {
    name: 'room.delegate',
    availability: 'always',
    description:
      '把任务转派给本房间另一个分身：在席立即接手一轮；task 要自包含（目标、输入、验收），不能转给自己或真人',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '目标分身的名字或 id' },
        task: { type: 'string', description: '完整任务说明：要交付什么、边界、输入在哪、验收标准' },
      },
      required: ['target', 'task'],
    },
  },
  {
    name: 'image.generate',
    availability: 'image',
    description:
      '按提示词生成图片（使用默认生图模型），保存到房间工作区并挂产物卡；提示词要具体（主体、风格、构图、光线）',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '画面描述，尽量具体' },
        size: { type: 'string', description: '尺寸，如 1024x1024，缺省由模型决定' },
        name: { type: 'string', description: '可选文件名（不含扩展名）' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'video.generate',
    availability: 'video',
    description:
      '按提示词生成短视频（使用默认生视频模型，异步任务需等待），保存到房间工作区并挂产物卡',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '画面与镜头描述' },
        size: { type: 'string', description: '分辨率/画幅，如 1280x720，缺省由模型决定' },
        seconds: { type: 'number', description: '期望时长（秒），上游按自身档位取整' },
        name: { type: 'string', description: '可选文件名（不含扩展名）' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'shell.requestEnable',
    availability: 'shell-disabled',
    description:
      '房间还没开启命令执行时，用它向真人推送「开启命令执行」确认弹窗。说明用途后调用；管理员确认前不要声称已经跑过命令，也不要改用别的工具绕开',
    inputSchema: { type: 'object', properties: {} },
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
    readOnly: true,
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
    readOnly: true,
    description:
      '列出本房间的定时任务与最近运行结果；仅在管理员发言触发的回合可用',
    inputSchema: {
      type: 'object',
      properties: {
        includeDisabled: { type: 'boolean', description: '是否包含停用任务，缺省 true' },
      },
    },
  },
  {
    name: 'log.read',
    availability: 'diagnostics',
    readOnly: true,
    description:
      '只读查看最近运行日志与失败记录（服务端已脱敏、按预算截断）：默认只看 WARN/ERROR，读取 INFO 需显式传 level=info；仅管理员可用，且房间需开启运行日志诊断',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'server=服务端日志（缺省）、web=前端错误日志、sidecar=桌面壳日志、task-runs=定时任务失败、tool-calls=工具调用失败',
        },
        level: { type: 'string', description: '最低级别：error、warn（缺省）、info（需显式指定）' },
        sinceMinutes: { type: 'number', description: '回看分钟数，缺省 30，上限 1440' },
        keyword: { type: 'string', description: '关键词过滤（不区分大小写，可选，最多 80 字）' },
        limit: { type: 'number', description: '最多返回条数，缺省 50，上限 500' },
      },
    },
  },
  {
    name: 'log.summary',
    availability: 'diagnostics',
    readOnly: true,
    description:
      '只读汇总最近日志的错误摘要：各级别计数、高频错误指纹与最近错误时间，不展开全文；参数与 log.read 相同；仅管理员可用',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'server=服务端日志（缺省）、web=前端错误日志、sidecar=桌面壳日志、task-runs=定时任务失败、tool-calls=工具调用失败',
        },
        level: { type: 'string', description: '最低级别：error、warn（缺省）、info（需显式指定）' },
        sinceMinutes: { type: 'number', description: '回看分钟数，缺省 30，上限 1440' },
        keyword: { type: 'string', description: '关键词过滤（不区分大小写，可选，最多 80 字）' },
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
    /** 配置提案里附带的密钥需要加密落库；未注入时拒绝接收密钥 */
    private readonly cipher?: SecretCipher,
    /** 运行日志目录（<dataDir>/logs）；未注入时日志诊断工具不可用 */
    private readonly logsDir: string | null = null,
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
        case 'tool.search':
          return toolSearch(this.repos, context, args)
        case 'tool.describe':
          return toolDescribe(this.repos, context, args)
        case 'room.delegate': {
          if (!context.delegate) {
            return builtinError('当前回合不支持转派：请在发言里写清分工，让真人点名')
          }
          const target = typeof args.target === 'string' ? args.target.trim() : ''
          const task = typeof args.task === 'string' ? args.task.trim() : ''
          if (!target) return builtinError('必须给出目标分身（target：名字或 id）')
          if (!task) return builtinError('必须给出任务说明（task）')
          return context.delegate(target, task)
        }
        case 'shell.run':
          return await shellRun(this.repos, this.filesDir, context, args, artifact)
        case 'fs.read':
          return fsRead(this.filesDir, context, args)
        case 'fs.write':
          return await fsWrite(this.repos, this.filesDir, context, args, artifact)
        case 'image.generate':
          return await mediaGenerate(this.repos, this.filesDir, this.cipher, context, 'image', args, artifact)
        case 'video.generate':
          return await mediaGenerate(this.repos, this.filesDir, this.cipher, context, 'video', args, artifact)
        case 'shell.requestEnable': {
          if (!context.messageId) return builtinError('缺少触发消息，无法生成确认弹窗')
          const result = configApply(
            this.repos,
            context.room,
            context.personaId,
            context.messageId,
            { action: 'room.shell', args: { enabled: true } },
            this.onConfigProposed,
            this.cipher,
          )
          if (result.isError) {
            return result
          }
          return {
            text:
              '「开启命令执行」的确认弹窗已推送给持配置权限的真人。' +
              '在对方确认前不要声称已经执行过任何命令，也不要改用其他工具绕过。',
            isError: false,
          }
        }
        case 'config.get':
          // 非管理员回合也能读模型与分身目录：替用户配模型、找具备能力的分身补人
          return configGet(this.repos, context.room, args, {
            limited: context.configAccess !== true,
          })
        case 'config.requestApproval': {
          if (!context.messageId) return builtinError('缺少触发消息，无法生成审批卡')
          return configApply(
            this.repos,
            context.room,
            context.personaId,
            context.messageId,
            args,
            this.onConfigProposed,
            this.cipher,
            { limited: context.configAccess !== true },
          )
        }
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
        case 'log.read':
          return await logRead(this.repos, this.logsDir, this.cipher, context, args)
        case 'log.summary':
          return await logSummary(this.repos, this.logsDir, this.cipher, context, args)
        default:
          return builtinError(`未知的内置工具 ${tool}`)
      }
    } catch (err) {
      return builtinError(err instanceof Error ? err.message : String(err))
    }
  }
}
