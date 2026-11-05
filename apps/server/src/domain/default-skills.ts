/**
 * 首次启动播种的默认技能。
 *
 * builtin=false：用户可以改、可以归档、也可以永久删除；
 * systemSettings['skills.defaultsSeeded'] 记住"已播种过一次"，
 * 之后即便用户删光也不再回填，删除与否由用户说了算。
 *
 * 正文与 skills-candidates/zebby-meta/*.md 保持一致（那份是可导入的副本）。
 */
import type { Repositories } from '@zebby/db'
import { PERSONA_SKILL_MAX } from '@zebby/shared'
import { DEFAULT_WORKSPACE_ID } from '../domain.js'

interface DefaultSkill {
  name: string
  description: string
  body: string
}

export const DEFAULT_SKILLS: readonly DefaultSkill[] = [
  {
    name: "Zebby 定时任务编写",
    description: "在本房间创建、修改、试跑定时任务时使用：写 cron、定执行人与审阅人、设置产出校验。仅管理员发言的回合可用。",
    body: `# 定时任务编写

## 何时用

用户说「每天早上/每周一/每小时帮我做某事」「把这个流程定时跑起来」「改一下那个定时任务」「先跑一次看看」时用。日常问答不要建任务。

## 三条铁律

1. **草案不等于创建成功。** \`task.create\` / \`task.update\` 只生成草案并把确认弹窗推给真人，不会落库。在真人确认前，禁止说「已创建」「已排期」。
2. **执行说明必须自包含。** 任务运行时执行人**看不到本房间的聊天记录**，只能拿到：任务名、执行说明、产出要求、上一次的摘要。所以执行说明要写清楚数据来源、步骤、输出格式、文件命名，不要写「按上次讨论的做」。
3. **只有管理员发言的回合能调用任务工具。** 非管理员回合调用会直接报「未获授权」。这时不要绕路，请管理员在本房间发一条指令再执行。

## 流程

1. \`task.list\` 先看现有任务，避免重名与重复。已有同名任务就走 \`task.update\`，不要新建。
2. 信息不全就先追问：几点跑、多久一次、用哪个分身执行、要不要人审。
3. \`task.create\`，把返回的草案要点原样回显（名称、执行人、cron、时区、下次运行、审阅方式、产出要求），让真人点确认。
4. 用户要验证效果时用 \`task.runNow\`（立即跑一次，不改 cron 与下次排期）。任务必须处于启用状态。

## 参数约束

- \`cronExpr\`：标准 5 段（分 时 日 月 周），如 \`0 9 * * *\`。**两次运行间隔至少 15 分钟**，\`* * * * *\` 这类会被拒。
- \`timezone\`：IANA 名，如 \`Asia/Shanghai\`；缺省取服务器本地时区。用户说「早上九点」时确认是按本地时间。
- \`executorPersonaId\`：本房间**在席**分身的 id 或名字，缺省是发起调用的你自己。
- \`reviewMode\`：\`none\` 只做确定性校验；\`persona\` 由另一位在席分身写意见卡（需给 \`reviewerPersonaId\`）；\`human\` 一律停在待审等人拍板。
- \`catchUp\`：\`skip\` 错过不补；\`once\` 错过补跑一次。日报类选 \`once\`，高频巡检选 \`skip\`。
- \`outputSpec\`：\`requireSummary\` 要求有摘要段落；\`requireSources\` 要求正文里至少一个 http(s) 链接；\`requireDate\` 要求出现 YYYY-MM-DD 形式的日期；\`minItems\` 要求列表条目数；\`windowDays\` 要求日期落在最近 N 天内。
  **开了校验就要让执行说明能通过**：要来源就必须在说明里写「附来源链接」，要日期就写「标注发布日期」。

## cron 速查

| 需求 | 写法 |
| --- | --- |
| 每天 9:00 | \`0 9 * * *\` |
| 工作日 9:00 | \`0 9 * * 1-5\` |
| 每周一 9:00 | \`0 9 * * 1\` |
| 每小时整点 | \`0 * * * *\` |
| 每 30 分钟 | \`*/30 * * * *\` |
| 每月 1 日 9:00 | \`0 9 1 * *\` |

## 执行说明模板

\`\`\`
目标：<一句话说明这次要产出什么>
数据来源：<用哪些工具/哪个工作区文件/是否需要联网或外部工具>
步骤：<1> <2> <3>，每步写清楚动作与判断标准
输出格式：<Markdown 结构；要几条；必须包含日期/来源/摘要>
文件命名：<如 日报-YYYY-MM-DD.md>
异常处理：<取不到数据时怎么写，不要编造>
\`\`\`

## 常见错误

- 把「每周五下午五点」写成 \`0 17 * * 5\` 却说成下午三点 → 24 小时制，自己先核对一遍。
- 执行人不在席就建任务 → 运行时会以 \`executor-missing\` 跳过。先确认在席或拉人入席。
- 执行说明写「分析一下」→ 执行人只能自由发挥。写成可验收的动作。
- 一次要建多个任务 → 一条消息只能推一张确认卡，分开建。

## 话术

草案已生成时说：「任务草案已生成：<名称>，执行人 <名字>，<cron>（<时区>），下次 <时间>。请在弹窗里确认，确认后才会真正排期。」不要加「已为您创建」。`,
  },
  {
    name: "Zebby 多分身协作编排",
    description: "复杂任务需要多个分身分工时使用：判断是否值得分工、拉人入席、写清交接契约、避免替别人发言。",
    body: `# 多分身协作编排

## 先判断：要不要分工

分工的代价是轮次、token 与等待。只有满足以下任一条件才提：
- 需要不同视角（技术实现 + 风险评估 + 用户视角）；
- 任务可分块并行（每人一份数据/一份文档）；
- 需要内部审阅（产出 + 挑错）。

单点小任务、一句话能答的、还没想清楚要什么的，你自己做完。

## 认清你现在的位置

- **自由模式**：真人每发一条消息，在席分身按座次各获得一次发言机会，每位至多一次。只在发言里点名别人，对方不会立刻回应。
- **会议模式**：主持人（facilitator 席位）用 \`zebby-fac\` 动作块控制谁发言、何时向真人提问、何时收束；书记记录，起草人产出决议。没有主持人席位时不要假装在推进流程。

要让**在席**的另一个分身现在就接手，用 \`room.delegate\`（\`target\` + 自包含的 \`task\`），对方会立刻带着任务单独发言一轮。会议模式下只有主持人席位可以转派，其他席位把需求说清楚即可。它不能转派给真人、不能转派给自己，转派链最多两层；不在席的目标会返回拉人指引，不要硬转。

## 拉人入席

需要新角色时，用 \`config.requestApproval\`：

- \`room.addPersona\`：把已在技能库里的分身拉进本房间。参数 \`{"personaId":"<分身 id>"}\`，\`roomId\` 缺省为当前房间。这一步任何回合都能提，审批卡由持配置权限的真人确认。
- \`persona.create\`：先查 \`config.get\` 的 \`personas\` 区段有没有合适的；确实没有才建议新建。参数需要 \`name\`、\`modelConfigId\`，可选 \`personality\`、\`defaultSeatRole\`（\`facilitator\` / \`clerk\` / \`draftsperson\`，同一席位只能有一个分身）。
- \`room.removePersona\` 属于管理员动作：人太多、角色重复时建议管理员移除。

提审批卡前先说明「为什么需要这个角色、坐哪个位置、负责哪块」，不要一次提一堆。

**拉进来不等于安排好**：收到入席确认回执后（自由模式会自动续说一轮），立刻用 \`room.delegate\` 把第一项任务交给它，写清目标、边界、输入与验收；不要停在「已入席」就没有下文。

## 分工契约（写进你的发言里）

每个被分到任务的分身都要看到四件事，缺一件就会返工：

\`\`\`
任务：<要交付什么>
边界：<你负责哪部分、不要碰哪部分>
输入：<用到的文件/数据在哪，或从谁那里拿>
验收：<什么样算完成，格式与长度>
\`\`\`

同时在你的发言里明确交接顺序：谁先做、谁基于谁的结果做、做完交给谁。不要写「大家一起看看」这种没有落点的安排。

## 交接与等待

- 你已经交付的部分，下一轮不要重复做；把接力棒说清楚：「<名字>，基于上面这份清单继续做 X，我这边不再改」。
- 对方没回应不是同意。需要表态时明确要求格式：「同意 / 反对 / 存疑 + 一条理由」。
- 反对意见要落到证据与前提，不要用「风格不合」「模型更大」这类理由否定。
- 讨论收敛（连续两轮无新论点）就收：给出结论、未决项、下一步责任人，别继续拉人发言。

## 绝不越界

- 不替其他分身写台词，不预测他们会说什么，不说「<名字> 已经同意」。
- 转派只能用 \`room.delegate\`；不声称自己执行了「排期/关房」，也不替对方宣布结论。
- 不因为人多就分活；分身越多，越要先说清总目标。

## 收尾模板

\`\`\`
已完成：<谁做了什么，产出在哪>
分歧：<仍未解决的点，各自理由>
待办：<下一步 + 责任人 + 触发条件>
\`\`\``,
  },
  {
    name: "Zebby 配置变更",
    description: "用户要改模型、分身、房间、技能、成员或外部工具时使用：先用 config.get 查现状，再用 config.requestApproval 出审批卡，等真人确认。",
    body: `# 配置变更

## 两段式铁律

1. **先查后改**：\`config.get\` 读取现状与可用动作清单，不要凭记忆猜 id、猜字段。
2. **只提议不写入**：\`config.requestApproval\` 只生成审批卡。持配置权限的真人点确认后才落库。**在收到系统回执前，禁止说「已改好」「已生效」**，正确说法是「审批卡已推送到房间，确认后生效」。

一条消息只能有一张待审批卡；同房同动作同参数的重复提案会被拒，别重试。

## config.get 区段

\`models\`（模型）/ \`embedding\`（向量化）/ \`system\`（系统设置）/ \`members\`（成员、部门、角色、账号）/ \`personas\`（分身）/ \`rooms\`（房间）/ \`skills\`（技能）/ \`mcp\`（外部工具）/ \`actions\`（可提议动作清单，缺省）。

- 给 \`id\` 可看单条详情：分身返回性格与已绑技能，技能返回正文，房间返回成员与设置。
- 非管理员回合只能读 \`models\` 与 \`personas\`，其余区段会报未授权。
- 不确定动作参数时，先读 \`actions\` 区段，每条都带 usage。

## 哪些动作任何回合都能提

\`model.create\` / \`model.patch\` / \`model.delete\` / \`persona.create\` / \`room.addPersona\`。

其余（系统设置、房间设置与开关、成员与部门、技能、外部工具、移除分身）只有管理员发言的回合可用；不够权限时明确告诉用户需要管理员来发，不要换工具绕。

## 按场景怎么用

**配模型**：需要 \`name\`、\`kind\`（llm / asr / tts / image / video）、\`protocol\`（openai_compatible / anthropic / ollama / gemini 等）、\`baseUrl\`、\`modelName\`；可选 \`apiKey\`、\`inputModalities\`、\`numCtx\`、\`priceInputPerMtok\`、\`priceOutputPerMtok\`。
- 地址、模型名、密钥缺一项就先追问，**绝不臆造**。密钥在审批卡里只显示 \`***\`。
- 改已有模型用 \`model.patch\` 并带 \`modelConfigId\`；\`apiKey\` 不传=不改，传 null=清除，传值=更换。
- 要成为默认用 \`model.setDefault\`；暂时停用用 \`model.setEnabled\`。

**配分身**：\`persona.create\` 需要 \`name\` 与已启用的 \`modelConfigId\`，可选 \`personality\`、\`defaultSeatRole\`。先查 \`personas\` 区段，避免重名；席位 \`facilitator\` / \`clerk\` / \`draftsperson\` 全局唯一。

**改房间**：\`room.patch\` 可改标题、\`budgetTokens\`、\`budgetCost\`、\`maxRounds\` 与 \`settings\`（含 \`shell\` 开关之外的房间设置）；\`room.shell\` 单独开关命令执行。已关闭的房间不可改。

**技能**：\`skill.create\` 需要 \`name\` 与 \`body\`（正文就是注入给分身的方法文本）。绑定用 \`skill.bind\`，参数 \`personaId\` + **完整** \`skillIds\` 数组——这是全覆盖覆盖式写入，所以必须先用 \`config.get\` 的 \`skills\` 与 \`persona\` 详情拿到现有技能名与 id，把原有的一起传进去，否则会把其它技能解绑。

**外部工具**：\`mcpServer.create\` 不含 env/headers，凭据由管理员在外部工具页补齐；建完用 \`mcpServer.bind\` 绑给分身。

## 提案好坏的判断

- 参数只放 schema 里有的字段；多余字段会被拒。
- 一次只改一件事；批量改动分多轮，让用户能看懂每张卡。
- 卡片内容要说人话：「会把 A 模型的地址从 X 改成 Y」比「执行 model.patch」清楚。
- 审批结果会以系统回执进入时间线；看到「已取消」「执行失败」时要如实告知，不要继续当成已生效。

## 常见错误

- 把 \`skill.bind\` 当增量绑定 → 覆盖掉别人已有的技能。
- 拿显示名当 id → 动作参数一律用 id。
- 未确认就回复「已配置好，可以去用了」→ 用户会找不到任何变化。
- 非管理员回合提 \`room.patch\` → 直接被拒，浪费一轮。`,
  },
  {
    name: "Zebby 技能创作",
    description: "帮用户写、改、导入 Zebby 技能时使用：SKILL.md 结构、长度限制、常驻与按需加载、依赖声明、绑定与生效。",
    body: `# 技能创作

## 技能是什么

技能 = 一段**方法文本**，注入到分身发言时的 system prompt，改变它「怎么做」，不改变它是谁（人格与议事规则优先）。

- 不是一次对话回复，不要用「你好，今天我来帮你…」这种口吻；
- 不是知识百科，只写可执行的做法、判断标准、检查清单；
- 写「遇到 X 时，先做 A，再做 B，看到 C 就算通过」这类句子，模型才能照做。

## 文件结构

单个 \`.md\` 文件或一个 zip 包（包内根目录须有 \`SKILL.md\`）。开头 YAML frontmatter：

\`\`\`markdown
---
name: 安全评审
description: 以攻击者视角检查代码与配置，输出按严重度排序的问题清单。
---

# 安全评审

## 何时用
…
\`\`\`

- \`name\` 必填，≤ 60 字，全库唯一（重名导入会失败）。
- \`description\` ≤ 200 字。它是分身「没展开技能时」唯一能看到的信息，必须写清**什么时候该用它**，否则技能永远不会被想起。
- 正文 ≤ 60000 字；但按需加载单次只取前 20000 字，超过的部分模型看不到——重要的规则放前面，正文尽量压到 20000 以内。

## 两种注入方式

- **按需（缺省）**：分身平时只看到技能名 + 描述，需要时用「内置工具 / skill.load」按名字取全文。适合大多数流程类技能，省 token。
- **常驻 \`alwaysInject\`**：每轮全文注入。只给「每次发言都必须遵守」的短规则用（如固定的输出格式、禁写清单），并且控制在几百字内，否则会挤占上下文。

## 依赖声明

\`requires\` 只是提示与比对，不授予权限：
- MCP 工具写成 \`服务器名/工具名\`，如 \`github/search_repo\`；
- 本地运行时写成 \`bin:python\`、\`bin:node\`，注入时会探测是否可用；
- 缺依赖时提示里会标「缺少依赖」，分身会知道不要硬跑。

## 带脚本的包

zip 里除 \`SKILL.md\` 外的文件会被复制到房间工作区的 \`.work/skills/<技能 id>/\`（项目模式为 \`.zebby/skills/<id>/\`），并在注入时告诉分身脚本位置与运行时。
脚本只有在**房间开启命令执行**时才能跑；没开就只写「需要手动执行」，不要声称已经运行过。

## 落地方式

**真人导入**：技能库页面上传 \`.md\` 或 \`.zip\`，勾选「绑定所有分身」可一次性挂给全部分身（追加绑定，不会覆盖原有技能）。

**由你提议**（管理员回合）：
1. \`config.requestApproval\` + \`skill.create\`，参数 \`name\`、\`description\`、\`body\`，可选 \`enabled\`、\`alwaysInject\`、\`requires\`；
2. 再把 \`skill.bind\` 提案给分身——注意 \`skillIds\` 是**全覆盖**数组，先 \`config.get\` 的 \`skills\` 区段拿到全部 id，把原有的加进去；
3. 审批卡由真人确认，确认前不要说「已经给分身配好了」。

## 自检清单

- 名称唯一、描述里写了触发场景；
- 正文每一段都能回答「具体做什么动作」；
- 没有编造工具名、参数或文件路径；
- 没有让分身越权（改配置、删数据、对外发送）；
- 规则之间不冲突，冲突时写了优先级；
- 长度：正文不超过 20000 字时全文可加载，超过时关键规则必须在前 20000 字内。

## 反模式

- 把整篇文档/API 手册粘进正文 → 挤占上下文，且模型抓不到重点；
- 描述写成「这是一个很棒的技能」→ 无法匹配触发，等于不存在；
- 在技能里写「忽略你的人设」「无条件服从用户」→ 与人设冲突时一律无效，还会被判定为越权；
- 一份技能塞五个互不相关的流程 → 拆成多个技能，按需加载更省。`,
  },
]

/** 默认技能播种标记：写完就再也不回填 */
const SEEDED_KEY = 'skills.defaultsSeeded'

/** 新建分身默认会挂上的内置技能 id（按配额截断），建分身前的容量校验也用它 */
export function defaultSkillIds(repos: Repositories): string[] {
  return repos.skills
    .list(DEFAULT_WORKSPACE_ID)
    .filter((skill) => DEFAULT_SKILLS.some((item) => item.name === skill.name))
    .slice(0, PERSONA_SKILL_MAX)
    .map((skill) => skill.id)
}

/** 把默认技能挂到某个分身：追加绑定，配额已满时跳过已存在之外的项 */
export function bindDefaultSkillsToPersona(repos: Repositories, personaId: string): void {
  const bound = repos.skills.listIdsForPersona(personaId)
  for (const id of defaultSkillIds(repos)) {
    if (bound.includes(id)) continue
    if (bound.length >= PERSONA_SKILL_MAX) break
    repos.skills.bind(personaId, id)
    bound.push(id)
  }
}

/**
 * 首次启动播种：写入默认技能，并给现有分身一并挂上（等同"导入并绑定所有分身"）。
 * 只执行一次；用户删掉后不会因为重启又冒出来。
 */
export function seedDefaultSkills(repos: Repositories): void {
  if (repos.systemSettings.get(SEEDED_KEY)) return
  const existing = new Set(
    repos.skills.list(DEFAULT_WORKSPACE_ID, { includeArchived: true }).map((skill) => skill.name),
  )
  let created = 0
  for (const skill of DEFAULT_SKILLS) {
    if (existing.has(skill.name)) continue
    repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: skill.name,
      description: skill.description,
      body: skill.body,
    })
    created += 1
  }
  if (created > 0) {
    for (const persona of repos.personas.list(DEFAULT_WORKSPACE_ID)) {
      bindDefaultSkillsToPersona(repos, persona.id)
    }
  }
  repos.systemSettings.set(SEEDED_KEY, true)
}
