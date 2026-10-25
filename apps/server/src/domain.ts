import type { Repositories } from '@zebby/db'

/** 单机版固定的默认工作区与本地用户 id */
export const DEFAULT_WORKSPACE_ID = 'default'
export const LOCAL_PROFILE_ID = 'local'

/** 首次启动补齐默认工作区与本地用户资料行 */
export function ensureDefaults(repos: Repositories): void {
  if (!repos.workspaces.get(DEFAULT_WORKSPACE_ID)) {
    repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  }
  repos.userProfiles.upsert(LOCAL_PROFILE_ID)
}

/**
 * 把已有资料行接管为账号：users 为空且资料表有行时，为每个资料建一条无密码的管理员账号
 * （username = 资料 id），使既有房间与席位的 user_id 归属不因引入账号而失效。
 */
export function ensureAuthBootstrap(repos: Repositories): void {
  if (repos.users.count() > 0) return
  for (const profile of repos.userProfiles.list()) {
    repos.users.create({
      id: profile.id,
      username: profile.id,
      passwordHash: null,
      orgRole: 'admin',
      status: 'active',
      createdAt: profile.createdAt,
    })
  }
}

/** 幂等补齐内置角色（admin / member）：已存在同名行原样保留，不覆盖后台调过的权限 */
export function ensureOrgBootstrap(repos: Repositories): void {
  repos.roles.ensureBuiltinRoles()
}

/** 内置写作技能：所有分身默认可用，内容随版本维护 */
export const BUILTIN_WRITE_SKILL_ID = 'builtin-write'
const BUILTIN_WRITE_NAME = '文档写作'
const BUILTIN_WRITE_DESC = '需要把讨论整理成文档、报表或归档时使用'

const BUILTIN_WRITE_BODY = [
  '# 文档写作',
  '当讨论形成值得留存的结论，或用户明确要求保存、归档、整理成文档时，可以把本轮发言整理成文档提案。',
  '',
  '## 输出方式',
  '正文写在这条消息里，最后单独附一个围栏块：',
  '```zebby-write',
  '{"dir":"<一个目录名>","file":"<文件名>.<扩展名>","title":"<文档标题>"}',
  '```',
  '',
  '## 产物类型',
  '- .md：结论、纪要、方案，默认选它。',
  '- .html：需要排版、图表或交互展示的报告，可直接预览。必须是自包含的单文件：样式和脚本全部内联，禁止引用外部 CDN、外链图片、字体或接口，否则离线打开会缺内容。',
  '- .csv：结构化表格数据，首行为表头。',
  '',
  '规则：',
  '- 正文必须是自包含的产物，而不是聊天口吻；Markdown 要有标题、小节、结论、待办。',
  '- dir 和 file 只用普通名字，不含斜杠、..、盘符或控制字符；file 只能用 .md / .html / .csv 结尾。',
  '- 正文不超过 10 万字符；HTML 里的图表用内联 SVG 或轻量脚本实现，不要内嵌大型图形库。',
  '- 一轮只输出一个写块，放在消息最末尾；没有写作必要时不要输出。',
  '- 这是提案，房主确认后才写盘；不要声称文件已经创建。',
  '',
  '## 会议模式',
  '只有当前写手席位（起草人优先，其次秘书，最后主持人）的提案会被受理；其他席位不要输出写块，把内容正常说出来即可。',
  '',
  '## 自由模式',
  '所有分身都可以提出写作，但仍需房主确认。',
].join('\n')

/** 新分身自动挂载全部系统内置技能 */
export function bindBuiltinSkills(repos: Repositories, personaId: string): void {
  for (const skill of repos.skills.list(DEFAULT_WORKSPACE_ID)) {
    if (skill.builtin) repos.skills.bind(personaId, skill.id)
  }
}

/** 首次启动创建工作区级内置技能，并把已有分身纳入默认绑定 */
export function ensureBuiltinSkills(repos: Repositories): void {
  const existing = repos.skills.get(BUILTIN_WRITE_SKILL_ID)
  if (existing) {
    // 内置内容随版本维护：只同步文案与注入策略，保留启用状态和分身绑定
    if (
      existing.name !== BUILTIN_WRITE_NAME ||
      existing.description !== BUILTIN_WRITE_DESC ||
      existing.body !== BUILTIN_WRITE_BODY ||
      !existing.alwaysInject
    ) {
      repos.skills.update(existing.id, {
        name: BUILTIN_WRITE_NAME,
        description: BUILTIN_WRITE_DESC,
        body: BUILTIN_WRITE_BODY,
        alwaysInject: true,
      })
    }
    return
  }
  const row = repos.skills.create({
    id: BUILTIN_WRITE_SKILL_ID,
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: BUILTIN_WRITE_NAME,
    description: BUILTIN_WRITE_DESC,
    body: BUILTIN_WRITE_BODY,
    // 写作块的格式必须每轮都明确，不能被话题匹配漏掉
    alwaysInject: true,
    builtin: true,
  })
  for (const persona of repos.personas.list(DEFAULT_WORKSPACE_ID)) {
    repos.skills.bind(persona.id, row.id)
  }
}
