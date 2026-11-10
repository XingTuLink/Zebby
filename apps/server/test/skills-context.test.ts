import { describe, expect, test, afterEach } from 'bun:test'
import { rmSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { buildPersonaContext } from '../src/speech/context.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults } from '../src/domain.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'

let opened: OpenedDatabase | null = null
let dbPath = ''

function setup(): Repositories {
  dbPath = join(tmpdir(), `zebby-skill-ctx-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  ensureDefaults(repos)
  return repos
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
})

/** 最小可注入房间：一个分身席位，可指定议事职能 */
function seedRoom(repos: Repositories, mode: 'free' | 'meeting', seatRole: string | null = null) {
  const cfg = repos.modelConfigs.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    name: 'cfg',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'm',
  })
  const room = repos.rooms.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: '评审室',
    mode,
    createdBy: 'local',
  })
  const persona = repos.personas.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    modelConfigId: cfg.id,
    name: '刺刺',
    personality: '你是严格的代码审查者，只指出问题，不做平衡表述。',
  })
  repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'persona',
    personaId: persona.id,
    displayName: '刺刺',
    seatRole,
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })
  return { room, persona }
}

const systemText = (repos: Repositories, room: any, persona: any) =>
  buildPersonaContext(repos, room, persona, Date.now())
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')

/** 带房间文档根目录的注入：技能包会物化到 .work/skills/<id> */
const systemTextWithFiles = (repos: Repositories, room: any, persona: any, filesDir: string) =>
  buildPersonaContext(repos, room, persona, Date.now(), { filesDir })
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')

describe('技能注入 · 自由轨', () => {
  test('绑定技能后紧跟性格设定注入，并原样带出技能正文', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '安全评审',
      body: '检查输入校验、权限边界与凭据泄露。',
    })
    repos.skills.setForPersona(persona.id, [skill.id])

    const text = systemText(repos, room, persona)
    expect(text).toContain('## 技能：安全评审')
    expect(text).toContain('检查输入校验、权限边界与凭据泄露。')
    // 紧跟性格设定之后
    expect(text.indexOf('你的性格与表达风格')).toBeLessThan(text.indexOf('## 技能：安全评审'))
    expect(text.indexOf('## 技能：安全评审')).toBeLessThan(text.indexOf('话题完全开放'))
    // 明确技能不得覆盖角色定位
    expect(text).toContain('以角色定位为准')
  })

  test('未绑定技能时提示词与现状一致：不出现技能区块', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const text = systemText(repos, room, persona)
    expect(text).not.toContain('【技能】')
    expect(text).not.toContain('## 技能：')
  })

  test('停用或归档的技能不注入，其余技能照常注入', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const kept = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '成本核算',
      body: '算清每一笔开销。',
      alwaysInject: true,
    })
    const disabled = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '停用技能',
      body: '不应出现的正文。',
      enabled: false,
    })
    const archived = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '归档技能',
      body: '归档正文不应出现。',
    })
    repos.skills.archive(archived.id)
    repos.skills.setForPersona(persona.id, [kept.id, disabled.id, archived.id])

    const text = systemText(repos, room, persona)
    expect(text).toContain('## 技能：成本核算')
    expect(text).not.toContain('停用技能')
    expect(text).not.toContain('归档技能')
  })

  test('技能声明的依赖会写入提示，未绑定的依赖标出未授权', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const server = repos.mcpServers.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: 'github',
      nameKey: 'github',
      transport: 'stdio',
      command: 'npx',
    })
    repos.mcpServers.replaceTools(server.id, [
      { name: 'search_repo', description: '搜仓库', inputSchemaJson: '{}' },
    ])
    repos.mcpServers.setBindings(persona.id, [
      { serverId: server.id, toolName: 'search_repo' },
    ])
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '检索评审',
      body: '先搜相关仓库再评审。',
      alwaysInject: true,
      requires: ['github/search_repo', 'files/read_file'],
    })
    repos.skills.setForPersona(persona.id, [skill.id])

    const text = systemText(repos, room, persona)
    expect(text).toContain('依赖工具：github/search_repo、files/read_file')
    expect(text).toContain('缺少依赖：files/read_file')
  })

  test('bin: 依赖走运行时探测，未知 bin 标记缺少依赖', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '脚本任务',
      body: '按步骤执行脚本。',
      alwaysInject: true,
      requires: ['bin:not-a-real-bin'],
    })
    repos.skills.setForPersona(persona.id, [skill.id])

    const text = systemText(repos, room, persona)
    expect(text).toContain('依赖工具：bin:not-a-real-bin')
    expect(text).toContain('缺少依赖：bin:not-a-real-bin')
    expect(text).not.toContain('当前未授权')
  })

  test('带脚本的技能包会物化到 .work/skills/<id> 并提示位置与执行环境', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const root = mkdtempSync(join(tmpdir(), 'zebby-skill-ctx-files-'))
    const pkgDir = join(root, 'pkg')
    mkdirSync(join(pkgDir, 'scripts'), { recursive: true })
    writeFileSync(join(pkgDir, 'scripts', 'hello.py'), 'print(1)\n')
    try {
      const skill = repos.skills.create({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: '脚本技能',
        body: '运行 scripts/hello.py。',
        alwaysInject: true,
        packagePath: pkgDir,
        packageHash: 'h1',
        packageMeta: JSON.stringify({ files: 1, bytes: 9, runtimes: ['python'] }),
      })
      repos.skills.setForPersona(persona.id, [skill.id])

      const text = systemTextWithFiles(repos, room, persona, root)
      expect(text).toContain(`【本技能附带脚本】位置：.work/skills/${skill.id}/`)
      // 房间默认未开启命令执行
      expect(text).toContain('执行环境：当前房间未开启命令执行，脚本不可运行')
      expect(existsSync(join(root, room.id, '.work', 'skills', skill.id, 'scripts', 'hello.py'))).toBe(
        true,
      )
    } finally {
      rmSync(assertSafeRemovalPath(root), { recursive: true, force: true })
    }
  })
})

describe('技能注入 · 议事轨', () => {
  test('技能与职能 prompt 并存：角色定位不被技能冲掉', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'meeting', 'facilitator')
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '安全评审',
      body: '优先检查权限边界。',
    })
    repos.skills.setForPersona(persona.id, [skill.id])

    const text = systemText(repos, room, persona)
    expect(text).toContain('只指出问题，不做平衡表述')
    expect(text).toContain('# 你的会议职能')
    expect(text).toContain('## 技能：安全评审')
    expect(text.indexOf('你的性格与表达风格')).toBeLessThan(text.indexOf('## 技能：安全评审'))
    expect(text.indexOf('## 技能：安全评审')).toBeLessThan(text.indexOf('# 你的会议职能'))
  })
})

describe('技能注入 · 按需展开', () => {
  test('命中话题的技能整块注入全文，不做字符截断；工作区资料预算不受挤占', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    repos.roomDocs.create({
      roomId: room.id,
      title: '背景',
      mime: 'text/plain',
      text: '工作区背景正文',
      uploaderId: 'local',
    })
    const big = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '安全评审',
      body: '技'.repeat(4000),
    })
    repos.skills.setForPersona(persona.id, [big.id])

    const text = systemText(repos, room, persona)
    // 房间标题「评审室」命中技能名，完整正文全部注入
    expect(text.includes('技'.repeat(4000))).toBe(true)
    expect(text).not.toContain('超出注入上限')
    expect(text).toContain('工作区背景正文')
  })

  test('未命中且非常驻的技能只出现在索引里：带名称与描述，不带正文', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '合同审阅',
      description: '逐条核对违约条款与付款节点',
      body: '这一段正文不应该被展开。',
    })
    repos.skills.setForPersona(persona.id, [skill.id])

    const text = systemText(repos, room, persona)
    expect(text).toContain('- 合同审阅：逐条核对违约条款与付款节点')
    expect(text).not.toContain('这一段正文不应该被展开。')
  })

  test('常驻技能不依赖话题匹配，始终完整注入', () => {
    const repos = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const skill = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '合同审阅',
      description: '逐条核对违约条款与付款节点',
      body: '常驻正文。',
      alwaysInject: true,
    })
    repos.skills.setForPersona(persona.id, [skill.id])

    const text = systemText(repos, room, persona)
    expect(text).toContain('## 技能：合同审阅')
    expect(text).toContain('常驻正文。')
    expect(text).not.toContain('本轮未展开')
  })
})
