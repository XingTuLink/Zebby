import { describe, expect, test, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase } from '@zebby/db'
import { buildPersonaContext } from '../src/speech/context.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { recordShellChange } from '../src/tools/shell/changes.js'
import type { ContentPart } from '@zebby/core'

/** 把 ChatMessage.content union 折叠成纯文本（数组则把所有 text part 拼起来） */
function contentText(c: string | ContentPart[]): string {
  if (typeof c === 'string') return c
  return c.filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join('\n')
}

let opened: OpenedDatabase | null = null
let dbPath = ''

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

function setup(mode: 'free' | 'meeting') {
  dbPath = join(tmpdir(), `zebby-ctx-${randomUUID()}.db`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const ws = repos.workspaces.create({ name: '本地' })
  const cfg = repos.modelConfigs.create({
    workspaceId: ws.id,
    name: 'cfg',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'm',
  })
  const room = repos.rooms.create({
    workspaceId: ws.id,
    title: '评审室',
    mode,
    createdBy: 'local',
  })
  const persona = repos.personas.create({
    workspaceId: ws.id,
    modelConfigId: cfg.id,
    name: '刺刺',
    personality: '尖锐质疑',
  })
  const humanSeat = repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'human',
    userId: 'local',
    displayName: '栈上月明',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })
  const personaSeat = repos.roomMembers.create({
    roomId: room.id,
    memberKind: 'persona',
    personaId: persona.id,
    displayName: '刺刺',
    costOwnerKind: 'config',
    costOwnerRef: cfg.id,
  })

  function say(
    who: 'human' | 'persona',
    text: string,
    extra: {
      pinned?: boolean
      status?: 'done' | 'streaming'
      at?: number
    } = {},
  ) {
    const row = repos.messages.create({
      roomId: room.id,
      senderKind: who,
      senderId: who === 'human' ? 'local' : persona.id,
      personaId: who === 'persona' ? persona.id : null,
      type: 'text',
      payloadJson: JSON.stringify({ type: 'text', text }),
      status: extra.status ?? 'done',
      searchText: text,
      ...(extra.at !== undefined ? { createdAt: new Date(extra.at) } : {}),
    })
    if (extra.pinned) repos.messages.setPinned(row.id, true)
    return row
  }

  return { repos, room, persona, humanSeat, personaSeat, say, ws, cfg }
}

describe('ContextBuilder 双轨', () => {
  test('自由模式：只有核心层 + 窗口原文，不含钉住/看板区块', () => {
    const { repos, room, persona, say } = setup('free')
    say('human', '先说一句')
    const pinned = say('persona', '被钉的关键结论', { pinned: true })

    const msgs = buildPersonaContext(repos, room, persona, Date.now())
    const joined = msgs.map((m) => contentText(m.content)).join('\n')
    expect(joined).toContain('先说一句')
    // 钉住消息在自由轨仍作为普通窗口原文在场，但历史行不带消息 ID（防模型复读前缀）
    expect(joined).toContain('被钉的关键结论')
    expect(joined).not.toContain(`[${pinned.id}]`)
    expect(joined).not.toContain('【钉住发言')
    expect(joined).not.toContain('【待决看板】')
    // 自由模式不注入真人逐字保护（压缩规则仅会议轨需要）
    expect(joined).not.toContain('真人发言是逐字证据')
  })

  test('自由模式：历史窗口先过滤工具与空壳续答，再按条数截取', () => {
    const { repos, room, persona, say } = setup('free')
    say('human', '这是一条必须保留的真人消息')
    for (let i = 0; i < 30; i += 1) {
      repos.messages.create({
        roomId: room.id,
        senderKind: 'system',
        senderId: null,
        personaId: persona.id,
        type: 'tool',
        status: 'done',
        payloadJson: JSON.stringify({
          type: 'tool',
          round: 1,
          invokeId: `inv-${i}`,
          parentMessageId: 'm-1',
          calls: [],
        }),
      })
      repos.messages.create({
        roomId: room.id,
        senderKind: 'persona',
        senderId: persona.id,
        personaId: persona.id,
        type: 'text',
        status: 'done',
        payloadJson: JSON.stringify({ type: 'text', text: '' }),
      })
    }

    const joined = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('这是一条必须保留的真人消息')
  })

  test('历史字符预算：超出后整条丢弃并告知省略条数', () => {
    const { repos, room, persona, say } = setup('free')
    for (let i = 1; i <= 20; i += 1) say('human', `第${i}条${'长'.repeat(900)}`)

    const msgs = buildPersonaContext(repos, room, persona, Date.now())
    const system = contentText(msgs.find((m) => m.role === 'system')!.content)
    expect(system).toContain('条讨论因上下文预算未注入')
    const history = msgs.filter((m) => m.role !== 'system').map((m) => contentText(m.content))
    expect(history.length).toBeLessThan(20)
    expect(history.at(-1)).toContain('第20条')
  })

  test('历史图片超出保留条数时在正文标注未附', () => {
    const { repos, room, persona } = setup('free')
    for (let i = 1; i <= 4; i += 1) {
      repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: 'local',
        type: 'text',
        status: 'done',
        payloadJson: JSON.stringify({
          type: 'text',
          text: `图${i}`,
          imageAssetIds: [`asset-${i}`],
        }),
      })
    }

    const joined = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('［图片/视频未附：超出上下文预算］')
  })

  test('自由模式：历史注入会截断已落库的控制标记', () => {
    const { repos, room, persona, say } = setup('free')
    say('human', '看这里 <|DSML||calls>{"server":"企业微信"}')
    const joined = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('看这里')
    expect(joined).not.toContain('<|DSML')
    expect(joined).not.toContain('企业微信')
  })

  test('收口轮撤掉工具清单，环境说明已用尽，收口指令覆盖所有调用语法', () => {
    const { repos, room, persona } = setup('free')
    const joined = buildPersonaContext(repos, room, persona, Date.now(), {
      toolsExhausted: true,
    })
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).not.toContain('【可用工具】')
    expect(joined).toContain('工具调用次数已经用完')
    expect(joined).toContain('DSML')
    expect(joined).toContain('XML')
    expect(joined).toContain('JSON')
  })

  test('常规轮数刚用完：工具仍可用，但要求模型明确判断继续还是收口', () => {
    const { repos, room, persona } = setup('free')
    const joined = buildPersonaContext(repos, room, persona, Date.now(), {
      toolBudgetDecision: true,
    })
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('【可用工具】')
    expect(joined).toContain('工具额度到达常规上限')
    expect(joined).toContain('再发起最后一轮')
    expect(joined).not.toContain('工具调用已结束')
  })

  test('自由模式：本分身近期工具记录压成记账块，其他分身的记录不进入', () => {
    const { repos, room, persona, ws, cfg } = setup('free')
    const other = repos.personas.create({
      workspaceId: ws.id,
      modelConfigId: cfg.id,
      name: '旁观者',
    })
    const toolRow = (owner: string, toolName: string, summary: string) =>
      repos.messages.create({
        roomId: room.id,
        senderKind: 'system',
        senderId: null,
        personaId: owner,
        type: 'tool',
        status: 'done',
        payloadJson: JSON.stringify({
          type: 'tool',
          round: 1,
          invokeId: 'inv-1',
          parentMessageId: 'm-1',
          calls: [
            {
              callId: 'c-1',
              serverId: 'builtin',
              serverName: '内置工具',
              toolName,
              arguments: {},
              status: 'ok',
              resultSummary: summary,
            },
          ],
          artifacts: [{ name: '报告.md', path: '报告.md', mime: 'text/markdown', size: 12 }],
        }),
        searchText: null,
      })
    toolRow(persona.id, 'doc.write', '已写入 12 行')
    toolRow(other.id, 'sheet.write', '别人的调用')

    const msgs = buildPersonaContext(repos, room, persona, Date.now() + 10)
    const joined = msgs.map((m) => contentText(m.content)).join('\n')
    expect(joined).toContain('【你最近的工具执行记录】')
    expect(joined).toContain('doc.write → 成功：已写入 12 行')
    expect(joined).toContain('产出 报告.md')
    expect(joined).not.toContain('别人的调用')
  })

  test('工具记账窗口：保留最近 20 条并标注省略', () => {
    const { repos, room, persona } = setup('free')
    const conclusion = '关键结论'.repeat(50)
    for (let i = 1; i <= 24; i += 1) {
      repos.messages.create({
        roomId: room.id,
        senderKind: 'system',
        senderId: null,
        personaId: persona.id,
        type: 'tool',
        status: 'done',
        payloadJson: JSON.stringify({
          type: 'tool',
          round: 1,
          invokeId: `inv-${i}`,
          parentMessageId: 'm-1',
          calls: [
            {
              callId: `c-${i}`,
              serverId: 'builtin',
              serverName: '内置工具',
              toolName: 'doc.write',
              arguments: {},
              status: 'ok',
              resultSummary: `${conclusion}-${i}`,
            },
          ],
          artifacts: [
            {
              name: `产物${i}.md`,
              path: `out/产物${i}.md`,
              mime: 'text/markdown',
              size: 12,
            },
          ],
        }),
        searchText: null,
      })
    }

    const joined = buildPersonaContext(repos, room, persona, Date.now() + 10)
      .map((m) => contentText(m.content))
      .join('\n')

    // 最近 20 条：第 5–24 条；更早的第 1–4 条被挤掉并给出省略说明
    expect(joined).toContain('out/产物24.md')
    expect(joined).toContain('out/产物5.md')
    expect(joined).not.toContain('out/产物4.md')
    expect(joined).not.toContain('out/产物1.md')
    expect(joined).toContain('更早的 4 条工具执行记录')
    // 单条 200 字结论完整保留，不再按 180 字截断
    expect(joined).toContain(conclusion)
  })

  test('当前时间放在 system 末尾，稳定前缀不受影响', () => {
    for (const mode of ['free', 'meeting'] as const) {
      const { repos, room, persona } = setup(mode)
      const context = buildPersonaContext(repos, room, persona, Date.now())
      const system = contentText(context[0]!.content)
      expect(system.startsWith('你叫')).toBe(true)
      expect(system.trimEnd().split('\n\n').at(-1)).toMatch(/^当前时间：/)
    }
  })

  test('会议模式：看板入情境区块；钉住原文独立区块且不与窗口重复', () => {
    const { repos, room, persona, say } = setup('meeting')
    // 造 35 条把首条挤出 30 条窗口
    const old = say('human', '关键数字：QPS 上限 800，这是底线')
    repos.messages.setPinned(old.id, true)
    for (let i = 0; i < 35; i++) say('human', `讨论第 ${i} 轮`)
    const recentPinned = say('persona', '最近钉的一条：结论 A', { pinned: true })
    repos.boardItems.create({
      roomId: room.id,
      content: '会后补压测报告',
      raisedBy: 'host',
      assigneeKind: 'account',
      assigneeRef: null,
    })

    const msgs = buildPersonaContext(repos, room, persona, Date.now() + 10, {
      currentSpeakOrder: [persona.id],
    })
    const joined = msgs.map((m) => contentText(m.content)).join('\n')

    // 滑出窗口的钉住原文仍逐字在场
    expect(joined).toContain('QPS 上限 800')
    expect(joined).toContain('钉住发言')
    // 看板与队列
    expect(joined).toContain('待决看板')
    expect(joined).toContain('补压测报告')
    expect(joined).toContain('发言队列')
    expect(joined).toContain('刺刺')

    // 钉住项不在窗口区块重复：整条历史行只出现一次
    const occurrences = msgs
      .map((m) => contentText(m.content).split('\n'))
      .flat()
      .filter((line) => line.includes(`[${recentPinned.id}]`)).length
    expect(occurrences).toBe(1)
    // 老钉住只在钉住区块（已被挤出窗口）
    expect(joined).toContain(recentPinned.id)
  })

  test('物理隔离：triggerTs 之后的消息与 streaming 消息不可见', () => {
    const { repos, room, persona, say } = setup('meeting')
    say('human', '触发前的发言', { at: 1000 })
    const cutTs = 2000
    say('persona', '触发后的同批分身发言', { at: 3000 })
    say('human', '流式真人话', { status: 'streaming', at: 1500 })

    const joined = buildPersonaContext(repos, room, persona, cutTs)
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('触发前的发言')
    expect(joined).not.toContain('触发后的同批分身发言')
    expect(joined).not.toContain('流式真人话')
  })

  test('历史行前缀：自由轨不带消息 ID，会议轨带 ID 供引用', () => {
    {
      const { repos, room, persona, say } = setup('free')
      say('human', '我们来玩接龙，我说 1')
      const msgs = buildPersonaContext(repos, room, persona, Date.now())
      const historyLines = msgs.filter((m) => m.role !== 'system').map((m) => contentText(m.content))
      expect(historyLines.length).toBeGreaterThan(0)
      for (const line of historyLines) {
        expect(line).not.toMatch(/^\[[\w-]+\]/)
      }
      expect(historyLines.some((line) => line.includes('栈上月明：'))).toBe(true)
    }
    {
      const { repos, room, persona, say } = setup('meeting')
      const row = say('human', '会议里的一句')
      const msgs = buildPersonaContext(repos, room, persona, Date.now())
      expect(
        msgs.some((m) => contentText(m.content).includes(`[${row.id}] 栈上月明：会议里的一句`)),
      ).toBe(true)
    }
  })

  test('摘要版本经指针注入，并声明原文优先', () => {
    const { repos, room, persona, say } = setup('meeting')
    say('human', '讨论')
    repos.summaryVersions.createVersion({
      roomId: room.id,
      source: 'auto',
      bodyJson: JSON.stringify({
        facts: ['已确认：暂无'],
        disagreements: [],
        openQuestions: [],
      }),
      createdBy: 'clerk',
    })

    const joined = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('当前会议摘要')
    expect(joined).toContain('已确认：暂无')
  })

  test('会议摘要超出注入预算时截断并标注', () => {
    const { repos, room, persona, say } = setup('meeting')
    say('human', '讨论')
    repos.summaryVersions.createVersion({
      roomId: room.id,
      source: 'auto',
      bodyJson: JSON.stringify({
        // 单条上限 2000 字，用 10 条凑到 20000 字，越过 12000 的注入预算
        facts: Array.from({ length: 10 }, () => '事实'.repeat(1_000)),
        disagreements: [],
        openQuestions: [],
      }),
      createdBy: 'clerk',
    })

    const joined = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('会议摘要较长')
    expect(joined).toContain('保留前 12000 字')
  })

  test('技能正文共享预算：超出后退化为索引并给出提示', () => {
    const { repos, room, persona, say } = setup('free')
    const ids: string[] = []
    for (let i = 1; i <= 3; i += 1) {
      const skill = repos.skills.create({
        workspaceId: persona.workspaceId,
        name: `技能${i}`,
        body: '内'.repeat(6_000),
        alwaysInject: true,
      })
      ids.push(skill.id)
    }
    repos.skills.setForPersona(persona.id, ids)
    say('human', '开始')

    const joined = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('技能正文超出注入预算')
    expect(joined).toContain('只保留索引')
  })

  test('旁观批注：仅会议轨注入，独立区块、截断到触发时刻、最多 10 条', () => {
    const { repos, room, persona, say } = setup('meeting')
    say('human', '开始讨论')
    const comment = (text: string, at: number) =>
      repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: 'local',
        type: 'comment',
        payloadJson: JSON.stringify({ type: 'comment', text, authorName: '旁观者' }),
        status: 'done',
        searchText: null,
        createdAt: new Date(at),
      })
    // 11 条在触发时刻之前 + 1 条在之后；只应注入最新 10 条
    for (let i = 0; i < 11; i++) comment(`旁注 ${i}`, 1000 + i)
    const late = comment('触发后的旁注', 3000)

    const joined = buildPersonaContext(repos, room, persona, 2000)
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('旁观批注')
    expect(joined).toContain('旁观者：旁注 10')
    expect(joined).not.toContain('旁观者：旁注 0')
    expect(joined).not.toContain('触发后的旁注')
    // 批注不进历史行，也不带消息 ID
    expect(joined).not.toContain(late.id)
  })

  test('自由模式不注入旁观批注区块', () => {
    const { repos, room, persona, say } = setup('free')
    say('human', '随便聊聊')
    repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: 'local',
      type: 'comment',
      payloadJson: JSON.stringify({ type: 'comment', text: '不该出现', authorName: '旁观者' }),
      status: 'done',
      searchText: null,
      createdAt: new Date(1500),
    })

    const joined = buildPersonaContext(repos, room, persona, 2000)
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).not.toContain('旁观批注')
    expect(joined).not.toContain('不该出现')
  })

  test('职能层 prompt 仅注入给坐对应职能席的分身', () => {
    const { repos, room, ws, cfg, persona, say } = setup('meeting')
    const fac = repos.personas.create({ workspaceId: ws.id, modelConfigId: cfg.id, name: '点点' })
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: fac.id,
      displayName: '点点',
      seatRole: 'facilitator',
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    say('human', '开始讨论')

    const facCtx = buildPersonaContext(repos, room, fac, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(facCtx).toContain('你的会议职能')
    expect(facCtx).toContain('zebby-fac')
    expect(facCtx).toContain('correct_bias')

    // 同室无职能席位的分身不注入职能层
    const plainCtx = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(plainCtx).not.toContain('zebby-fac')
  })

  test('同房 shell 变更集注入下一轮上下文', () => {
    const { repos, room, persona } = setup('free')
    const now = Date.now()
    recordShellChange(room.id, {
      personaId: persona.id,
      command: 'pnpm build',
      at: now,
      added: ['dist/app.js'],
      modified: ['src/main.ts'],
      removed: [],
    })

    const joined = buildPersonaContext(repos, room, persona, now)
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('【最近工作区变更】')
    expect(joined).toContain('dist/app.js')
    expect(joined).toContain('src/main.ts')
  })

  test('汇总轮只读：不列工具清单，原帖逐字注入', () => {
    const ctx = setup('free')
    const { repos, persona, say } = ctx
    repos.rooms.patch(ctx.room.id, { settingsJson: JSON.stringify({ shell: { enabled: true } }) })
    // 设置落库后重新取房间，旧快照里读不到新设置
    const room = repos.rooms.get(ctx.room.id)!
    say('human', '聊聊')

    const normal = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(normal).toContain('shell.run')

    const summary = buildPersonaContext(repos, room, persona, Date.now(), {
      summaryBlock: '【甲】原帖正文',
    })
      .map((m) => contentText(m.content))
      .join('\n')
    expect(summary).toContain('【待汇总的本批原帖】')
    expect(summary).toContain('原帖正文')
    expect(summary).not.toContain('shell.run')
    // 汇总轮只读：环境块也不再提工具额度
    expect(summary).not.toContain('工具额度')
  })

  test('运行环境块：工作区、已有文件与命令执行状态可见', () => {
    const ctx = setup('free')
    const { repos, persona, say } = ctx
    const filesDir = mkdtempSync(join(tmpdir(), 'zebby-files-'))
    try {
      repos.rooms.patch(ctx.room.id, {
        settingsJson: JSON.stringify({
          shell: { enabled: true, policy: 'workspace-write', timeoutMs: 30_000 },
        }),
      })
      const room = repos.rooms.get(ctx.room.id)!
      repos.roomDocs.create({
        roomId: room.id,
        title: '季度数据.md',
        mime: 'text/markdown',
        text: '# 数据',
        uploaderId: 'local',
      })
      say('human', '把季度数据做成表格')

      const joined = buildPersonaContext(repos, room, persona, Date.now(), { filesDir })
        .map((m) => contentText(m.content))
        .join('\n')
      expect(joined).toContain('【运行环境】')
      expect(joined).toContain('工作区：房间专属目录')
      expect(joined).toContain('已有文件：季度数据.md')
      expect(joined).toContain('命令执行：已开启')
      expect(joined).toContain('可写房间工作区')
      expect(joined).toContain('工具额度：本次发言最多 20 轮、每轮最多 6 个调用')
    } finally {
      rmSync(assertSafeRemovalPath(filesDir), { recursive: true, force: true })
    }
  })

  test('工具总开关关闭时，环境块明说不能读写文件', () => {
    const ctx = setup('free')
    const { repos, persona, say } = ctx
    repos.rooms.patch(ctx.room.id, {
      settingsJson: JSON.stringify({ toolsEnabled: false }),
    })
    const room = repos.rooms.get(ctx.room.id)!
    say('human', '帮我建个文件')

    const joined = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => contentText(m.content))
      .join('\n')
    expect(joined).toContain('【运行环境】')
    expect(joined).toContain('命令执行：未开启')
    expect(joined).toContain('关闭了工具调用')
    expect(joined).not.toContain('工具额度')
  })
})
