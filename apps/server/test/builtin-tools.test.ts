import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { XLSX_MIME } from '@zebby/shared'
import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type PersonaRow,
  type Repositories,
  type RoomRow,
} from '@zebby/db'
import { DEFAULT_WORKSPACE_ID } from '../src/domain.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { readXlsx } from '../src/domain/xlsx.js'
import { resolveShell } from '../src/tools/shell/platform.js'
import { recentShellChanges } from '../src/tools/shell/changes.js'
import {
  WorkspaceQueueError,
  resolveRoomWorkspace,
  runRoomExclusive,
  workspaceLockKey,
} from '../src/tools/workspace.js'
import { BuiltinTools, type BuiltinToolContext } from '../src/tools/builtin.js'
import { ToolRunner } from '../src/mcp/tool-runner.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
let filesDir = ''
let roomId = ''

function setup(): Repositories {
  dbPath = join(tmpdir(), `zebby-builtin-${randomUUID()}.db`)
  filesDir = join(tmpdir(), `zebby-builtin-files-${randomUUID()}`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  repos.workspaces.create({ id: DEFAULT_WORKSPACE_ID, name: '默认工作区' })
  repos.userProfiles.upsert('host', { displayName: 'host' })
  roomId = `room-${randomUUID().slice(0, 8)}`
  repos.rooms.create({
    id: roomId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: '工具测试房',
    mode: 'meeting',
    departmentId: null,
    createdBy: 'host',
  })
  return repos
}

afterEach(() => {
  opened?.close()
  opened = null
  for (const suffix of ['', '-wal', '-shm']) {
    if (!dbPath) break
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
  dbPath = ''
  if (filesDir) {
    try {
      rmSync(assertSafeRemovalPath(filesDir), { recursive: true, force: true })
    } catch {
      // 同上
    }
    filesDir = ''
  }
})

/** 把工作簿字节登记成房间文档，模拟用户上传 */
async function seedWorkbook(
  repos: Repositories,
  title: string,
): Promise<void> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('数据')
  sheet.addRow(['名称', '数量'])
  sheet.addRow(['甲', 3])
  const bytes = new Uint8Array((await workbook.xlsx.writeBuffer()) as ArrayBuffer)
  const dir = join(filesDir, roomId)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${randomUUID()}.xlsx`)
  writeFileSync(path, bytes)
  const asset = repos.fileAssets.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    roomId,
    path,
    kind: 'doc/xlsx',
    size: bytes.length,
    sha256: 'xlsx',
  })
  repos.roomDocs.create({
    id: asset.id,
    roomId,
    assetId: asset.id,
    title,
    mime: XLSX_MIME,
    text: '',
    uploaderId: 'host',
  })
}

function seedTextDoc(repos: Repositories, title: string, text: string): void {
  const asset = repos.fileAssets.create({
    workspaceId: DEFAULT_WORKSPACE_ID,
    roomId,
    path: join(filesDir, roomId, `${randomUUID()}.txt`),
    kind: 'doc/txt',
    size: Buffer.byteLength(text, 'utf8'),
    sha256: 'txt',
  })
  repos.roomDocs.create({
    id: asset.id,
    roomId,
    assetId: asset.id,
    title,
    mime: 'text/plain',
    text,
    uploaderId: 'host',
  })
}

function contextOf(repos: Repositories): BuiltinToolContext {
  const room = repos.rooms.get(roomId) as RoomRow
  return { room, personaId: 'persona-1' }
}

async function docBytes(repos: Repositories, title: string): Promise<Uint8Array> {
  const doc = repos.roomDocs.listByRoom(roomId).find((item) => item.title === title)
  expect(doc).toBeDefined()
  const asset = repos.fileAssets.get(doc!.assetId!)
  return new Uint8Array(readFileSync(asset!.path))
}

describe('sheet 工具', () => {
  test('sheet.list 列出工作簿与工作表', async () => {
    const repos = setup()
    await seedWorkbook(repos, '预算.xlsx')
    const tools = new BuiltinTools(repos, filesDir)
    const all = await tools.run('sheet.list', {}, contextOf(repos))
    expect(all.isError).toBe(false)
    expect(all.text).toContain('预算.xlsx')

    const one = await tools.run('sheet.list', { file: '预算.xlsx' }, contextOf(repos))
    expect(one.text).toContain('数据')
    expect(one.text).toContain('2 行')
  })

  test('sheet.read 返回制表符文本，找不到文件时报错', async () => {
    const repos = setup()
    await seedWorkbook(repos, '预算.xlsx')
    const tools = new BuiltinTools(repos, filesDir)
    const read = await tools.run('sheet.read', { file: '预算.xlsx', range: 'A1:B2' }, contextOf(repos))
    expect(read.isError).toBe(false)
    expect(read.text).toContain('名称\t数量')
    expect(read.text).toContain('甲\t3')

    const missing = await tools.run('sheet.read', { file: '不存在.xlsx' }, contextOf(repos))
    expect(missing.isError).toBe(true)
  })

  test('sheet.write 复制原工作簿写入新文件并登记产物', async () => {
    const repos = setup()
    await seedWorkbook(repos, '预算.xlsx')
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run(
      'sheet.write',
      { file: '预算.xlsx', output: '预算-修订.xlsx', rows: [['合计', 5]], startCell: 'A3' },
      contextOf(repos),
    )
    expect(result.isError).toBe(false)
    expect(result.text).toContain('预算-修订.xlsx')

    const workbook = await readXlsx(await docBytes(repos, '预算-修订'))
    const sheet = workbook.getWorksheet('数据')!
    expect(sheet.getCell('A1').value).toBe('名称')
    expect(sheet.getCell('A3').value).toBe('合计')
    expect(sheet.getCell('B3').value).toBe(5)
  })

  test('sheet.write 新建工作簿时按 sheet 名建表', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run(
      'sheet.write',
      { output: '新建表.xlsx', sheet: '需求清单', rows: [['编号', '需求'], ['R-01', '导出']] },
      contextOf(repos),
    )
    expect(result.isError).toBe(false)
    const workbook = await readXlsx(await docBytes(repos, '新建表'))
    const sheet = workbook.getWorksheet('需求清单')
    expect(sheet).toBeDefined()
    expect(sheet!.getCell('B2').value).toBe('导出')
  })

  test('sheet.write 同名同内容复用、内容不同覆盖原文件，非法 output 报错', async () => {
    const repos = setup()
    await seedWorkbook(repos, '预算.xlsx')
    const tools = new BuiltinTools(repos, filesDir)
    const ctx = contextOf(repos)
    const first = await tools.run(
      'sheet.write',
      { file: '预算.xlsx', output: '修订.xlsx', rows: [[1]] },
      ctx,
    )
    expect(first.isError).toBe(false)

    // 重复调用：内容一致，沿用已有文件，不新增文档
    const same = await tools.run(
      'sheet.write',
      { file: '预算.xlsx', output: '修订.xlsx', rows: [[1]] },
      ctx,
    )
    expect(same.isError).toBe(false)
    expect(same.text).toContain('沿用已有文件')
    expect(repos.roomDocs.listByRoom(roomId)).toHaveLength(2)

    // 同名但内容不同：按现行语义直接覆盖，不再堆 (1)(2) 副本
    const changed = await tools.run(
      'sheet.write',
      { file: '预算.xlsx', output: '修订.xlsx', rows: [[2]] },
      ctx,
    )
    expect(changed.isError).toBe(false)
    expect(changed.text).toContain('已覆盖同名文件「修订.xlsx」')
    expect(repos.roomDocs.listByRoom(roomId)).toHaveLength(2)
    const revised = await readXlsx(await docBytes(repos, '修订'))
    expect(revised.getWorksheet('数据')!.getCell('A1').value).toBe(2)

    const traversal = await tools.run(
      'sheet.write',
      { output: '../逃逸.xlsx', rows: [[1]] },
      ctx,
    )
    expect(traversal.isError).toBe(true)

    const wrongExt = await tools.run('sheet.write', { output: 'x.csv', rows: [[1]] }, ctx)
    expect(wrongExt.isError).toBe(true)
  })

  test('sheet.write 省略 .xlsx 后缀时自动补全', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run(
      'sheet.write',
      { output: '无后缀清单', rows: [['编号'], ['R-01']] },
      contextOf(repos),
    )
    expect(result.isError).toBe(false)
    expect(result.text).toContain('无后缀清单.xlsx')
    const workbook = await readXlsx(await docBytes(repos, '无后缀清单'))
    expect(workbook.getWorksheet('Sheet1')!.getCell('A2').value).toBe('R-01')
  })
})

describe('run_js 受限执行', () => {
  test('可读取提供的文件并写出产物', async () => {
    const repos = setup()
    seedTextDoc(repos, '数据.txt', 'abc')
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run(
      'run_js',
      {
        code: 'const text = readFile("数据.txt"); console.log("hi", text); writeFile("out.txt", text.toUpperCase()); return 42',
        files: ['数据.txt'],
      },
      contextOf(repos),
    )
    expect(result.isError).toBe(false)
    expect(result.text).toContain('hi abc')
    expect(result.text).toContain('42')
    expect(result.text).toContain('out.txt')

    const doc = repos.roomDocs.listByRoom(roomId).find((item) => item.title === 'out')
    expect(doc).toBeDefined()
    expect(doc!.mime).toBe('text/plain')
    expect(doc!.text).toBe('ABC')
  })

  test('沙箱里没有 process / fetch / require', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run(
      'run_js',
      { code: 'return [typeof process, typeof fetch, typeof require].join(",")' },
      contextOf(repos),
    )
    expect(result.isError).toBe(false)
    expect(result.text).toContain('undefined,undefined,undefined')
  })

  test('死循环在超时后失败', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run('run_js', { code: 'while (true) {}', timeoutMs: 100 }, contextOf(repos))
    expect(result.isError).toBe(true)
  })

  test('同名产物内容不同时覆盖原文件，不堆副本', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const ctx = contextOf(repos)
    await tools.run('run_js', { code: 'writeFile("out.txt", "a")' }, ctx)
    const second = await tools.run('run_js', { code: 'writeFile("out.txt", "b")' }, ctx)
    expect(second.isError).toBe(false)
    expect(second.text).toContain('out.txt')
    const docs = repos.roomDocs.listByRoom(roomId).filter((item) => item.title === 'out')
    expect(docs).toHaveLength(1)
    expect(docs[0]!.text).toBe('b')
  })

  test('未提供文件时读取报错', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run(
      'run_js',
      { code: 'return readFile("数据.txt")' },
      contextOf(repos),
    )
    expect(result.isError).toBe(true)
  })
})

describe('内置工具身份', () => {
  test('假分身可按房间上下文调用，产物按分身记账', async () => {
    const repos = setup()
    await seedWorkbook(repos, '预算.xlsx')
    const persona = { id: 'persona-1', workspaceId: DEFAULT_WORKSPACE_ID } as PersonaRow
    const tools = new BuiltinTools(repos, filesDir)
    const room = repos.rooms.get(roomId) as RoomRow
    const { ToolRunner } = await import('../src/mcp/tool-runner.js')
    const runner = new ToolRunner(repos, {} as never, tools)
    const prepared = runner.prepare(
      persona,
      [{ server: '内置工具', tool: 'sheet.list', arguments: {} }],
      'running',
      { room, personaId: persona.id },
    )
    expect(prepared[0]!.record.serverId).toBe('builtin')
    expect(prepared[0]!.record.status).toBe('running')

    const result = await runner.execute(prepared, new AbortController().signal, undefined, {
      room,
      personaId: persona.id,
    })
    expect(result.records[0]!.status).toBe('ok')
    expect(result.injection).toContain('内置工具')
  })

  test('房间关闭工具能力时内置调用被拒绝', async () => {
    const repos = setup()
    const room = repos.rooms.patch(roomId, { settingsJson: JSON.stringify({ toolsEnabled: false }) })!
    const persona = { id: 'persona-1', workspaceId: DEFAULT_WORKSPACE_ID } as PersonaRow
    const tools = new BuiltinTools(repos, filesDir)
    const { ToolRunner } = await import('../src/mcp/tool-runner.js')
    const runner = new ToolRunner(repos, {} as never, tools)
    const prepared = runner.prepare(
      persona,
      [{ server: 'builtin', tool: 'sheet.list', arguments: {} }],
      'running',
      { room, personaId: persona.id },
    )
    expect(prepared[0]!.record.status).toBe('denied')
  })
})

describe('room.delegate', () => {
  test('把目标与任务交给发言链路注入的 delegate，并校验必填参数', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const calls: Array<[string, string]> = []
    const context = {
      ...contextOf(repos),
      delegate: (target: string, task: string) => {
        calls.push([target, task])
        return { text: '已转派', isError: false }
      },
    }

    const ok = await tools.run(
      'room.delegate',
      { target: '企业微信助手', task: '把通讯录导出成 CSV' },
      context,
    )
    expect(ok).toEqual({ text: '已转派', isError: false })
    expect(calls).toEqual([['企业微信助手', '把通讯录导出成 CSV']])

    expect((await tools.run('room.delegate', { task: '导出通讯录' }, context)).isError).toBe(true)
    expect((await tools.run('room.delegate', { target: '企业微信助手' }, context)).isError).toBe(
      true,
    )
    // 没有发言链路注入时明确失败，不静默吞掉
    expect(
      (await tools.run('room.delegate', { target: 'x', task: 'y' }, contextOf(repos))).isError,
    ).toBe(true)
  })
})

describe('skill.load', () => {
  test('只加载已绑定给本分身的技能，未绑定的拒绝并给出可加载名单', async () => {
    const repos = setup()
    const cfg = repos.modelConfigs.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: 'cfg',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelName: 'm',
    })
    const persona = repos.personas.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      modelConfigId: cfg.id,
      name: '测试分身',
    })
    const bound = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '代码评审清单',
      description: '评审前先看',
      body: '## 第一步\n先读 diff',
    })
    const other = repos.skills.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '别人的技能',
      body: '秘密正文',
    })
    repos.skills.bind(persona.id, bound.id)
    const tools = new BuiltinTools(repos, filesDir)
    const room = repos.rooms.get(roomId) as RoomRow
    const context: BuiltinToolContext = { room, personaId: persona.id }

    const ok = await tools.run('skill.load', { name: '代码评审清单' }, context)
    expect(ok.isError).toBe(false)
    expect(ok.text).toContain('【技能：代码评审清单】')
    expect(ok.text).toContain('先读 diff')

    const missed = await tools.run('skill.load', { name: '别人的技能' }, context)
    expect(missed.isError).toBe(true)
    expect(missed.text).not.toContain('秘密正文')
    expect(missed.text).toContain('代码评审清单')
  })
})

describe('shell 与 fs 工具', () => {
  function enableShell(repos: Repositories, extra: Record<string, unknown> = {}): void {
    repos.rooms.patch(roomId, {
      settingsJson: JSON.stringify({ shell: { enabled: true, ...extra } }),
    })
  }

  test('未开启 shell 时 shell.run / fs.write 被拒绝', async () => {
    const repos = setup()
    const tools = new BuiltinTools(repos, filesDir)
    const ctx = contextOf(repos)
    const shell = await tools.run('shell.run', { command: 'echo hi' }, ctx)
    expect(shell.isError).toBe(true)
    const write = await tools.run('fs.write', { path: 'a.txt', content: 'x' }, ctx)
    expect(write.isError).toBe(true)
  })

  test('shell.run 在托管工作区执行命令并登记产物', async () => {
    const repos = setup()
    enableShell(repos)
    const tools = new BuiltinTools(repos, filesDir)
    const spec = resolveShell()
    const command = spec.kind === 'cmd' ? 'echo hello> out.txt' : "printf 'hello' > out.txt"
    const result = await tools.run('shell.run', { command }, contextOf(repos))
    expect(result.isError).toBe(false)
    expect(result.text).toContain('弱隔离模式')
    expect(result.text).toContain('【新文件】')
    const doc = repos.roomDocs.listByRoom(roomId).find((item) => item.title === 'out')
    expect(doc).toBeDefined()
    expect(doc!.text).toBe('hello')
  })

  test('fs.write 越界被拒，正常写入可读回并登记产物', async () => {
    const repos = setup()
    enableShell(repos)
    const tools = new BuiltinTools(repos, filesDir)
    const ctx = contextOf(repos)
    const escape = await tools.run('fs.write', { path: '../escape.txt', content: 'x' }, ctx)
    expect(escape.isError).toBe(true)
    const absolute = await tools.run('fs.write', { path: join(filesDir, 'abs.txt'), content: 'x' }, ctx)
    expect(absolute.isError).toBe(true)

    const write = await tools.run(
      'fs.write',
      { path: '工具产物/notes.md', content: '# hi' },
      ctx,
    )
    expect(write.isError).toBe(false)
    const read = await tools.run('fs.read', { path: '工具产物/notes.md' }, ctx)
    expect(read.isError).toBe(false)
    expect(read.text).toContain('# hi')
    expect(repos.roomDocs.listByRoom(roomId).some((item) => item.title === 'notes')).toBe(true)
  })

  test('shell.run 执行中实时回传输出（前端进度条数据源）', async () => {
    const repos = setup()
    enableShell(repos)
    const tools = new BuiltinTools(repos, filesDir)
    const chunks: string[] = []
    const spec = resolveShell()
    const command = spec.kind === 'cmd' ? 'echo streaming' : 'printf streaming'
    const result = await tools.run('shell.run', { command }, {
      ...contextOf(repos),
      onOutput: (_stream, text) => chunks.push(text),
    })
    expect(result.isError).toBe(false)
    expect(chunks.join('')).toContain('streaming')
  })

  test('工具记录带 startedAt，running 快照可算出已执行时长', () => {
    const repos = setup()
    enableShell(repos)
    const tools = new BuiltinTools(repos, filesDir)
    const room = repos.rooms.get(roomId)!
    const persona = { id: 'persona-1', workspaceId: DEFAULT_WORKSPACE_ID } as PersonaRow
    const runner = new ToolRunner(repos, {} as never, tools)
    const before = Date.now()
    const prepared = runner.prepare(
      persona,
      [{ server: 'builtin', tool: 'shell.run', arguments: { command: 'echo hi' } }],
      'running',
      { room, personaId: persona.id },
    )
    expect(prepared[0]!.record.status).toBe('running')
    expect(prepared[0]!.record.startedAt).toBeGreaterThanOrEqual(before)
  })

  test('黑名单命令被拒绝执行', async () => {
    const repos = setup()
    enableShell(repos)
    const tools = new BuiltinTools(repos, filesDir)
    const result = await tools.run('shell.run', { command: 'rm -rf /' }, contextOf(repos))
    expect(result.isError).toBe(true)
    expect(result.text).toContain('危险命令')
  })

  test('linked 模式在绑定项目目录内执行并只登记 .zebby/产物', async () => {
    const repos = setup()
    const projectDir = join(tmpdir(), `zebby-linked-${randomUUID()}`)
    mkdirSync(projectDir, { recursive: true })
    try {
      enableShell(repos, { workspacePath: projectDir })
      const tools = new BuiltinTools(repos, filesDir)
      const ctx = contextOf(repos)
      const spec = resolveShell()
      const command = spec.kind === 'cmd' ? 'echo hi> shell-note.txt' : "printf 'hi' > shell-note.txt"
      const shell = await tools.run('shell.run', { command }, ctx)
      expect(shell.isError).toBe(false)
      expect(existsSync(join(projectDir, 'shell-note.txt'))).toBe(true)
      // 工程根下的文件不属于产物目录，不登记
      expect(repos.roomDocs.listByRoom(roomId).some((item) => item.title === 'shell-note')).toBe(false)

      const write = await tools.run(
        'fs.write',
        { path: '.zebby/产物/linked.md', content: '# linked' },
        ctx,
      )
      expect(write.isError).toBe(false)
      expect(existsSync(join(projectDir, '.zebby', '产物', 'linked.md'))).toBe(true)
      expect(repos.roomDocs.listByRoom(roomId).some((item) => item.title === 'linked')).toBe(true)
    } finally {
      try {
        rmSync(assertSafeRemovalPath(projectDir), { recursive: true, force: true })
      } catch {
        // Windows 句柄延迟：忽略
      }
    }
  })

  test('shell.run 记录变更集并写 shell_change 事件（带 personaId）', async () => {
    const repos = setup()
    enableShell(repos)
    const tools = new BuiltinTools(repos, filesDir)
    const spec = resolveShell()
    const command = spec.kind === 'cmd' ? 'echo changed> track.txt' : "printf 'changed' > track.txt"
    const result = await tools.run('shell.run', { command }, contextOf(repos))
    expect(result.isError).toBe(false)

    const list = recentShellChanges(roomId)
    expect(list).toHaveLength(1)
    expect(list[0]!.added.some((path) => path.endsWith('track.txt'))).toBe(true)
    expect(list[0]!.personaId).toBe('persona-1')

    const log = repos.eventLogs.listByRoom(roomId).find((e) => e.kind === 'shell_change')
    expect(log).toBeTruthy()
    expect(JSON.parse(log!.payloadJson).personaId).toBe('persona-1')
  })
})

describe('工作区互斥队列', () => {
  function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }

  test('同一锁键串行：后到者等前一位退出临界区才执行', async () => {
    const order: string[] = []
    const block = deferred()
    const entered = deferred()
    const key = `lock-${randomUUID()}`
    const first = runRoomExclusive(key, async () => {
      order.push('first-in')
      entered.resolve()
      await block.promise
      order.push('first-out')
    })
    await entered.promise
    const second = runRoomExclusive(key, async () => {
      order.push('second-in')
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(order).toEqual(['first-in'])
    block.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(['first-in', 'first-out', 'second-in'])
  })

  test('入队前已中止直接拒绝，回调不执行', async () => {
    const controller = new AbortController()
    controller.abort()
    let ran = false
    let error: unknown
    try {
      await runRoomExclusive(
        `lock-${randomUUID()}`,
        async () => {
          ran = true
        },
        controller.signal,
      )
    } catch (err) {
      error = err
    }
    expect(ran).toBe(false)
    expect(error).toBeInstanceOf(WorkspaceQueueError)
    expect((error as WorkspaceQueueError).kind).toBe('aborted')
  })

  test('排队超过上限返回「工作区繁忙」，回调不执行', async () => {
    const block = deferred()
    const entered = deferred()
    const key = `lock-${randomUUID()}`
    const first = runRoomExclusive(key, async () => {
      entered.resolve()
      await block.promise
    })
    await entered.promise
    let ran = false
    let error: unknown
    try {
      await runRoomExclusive(
        key,
        async () => {
          ran = true
        },
        undefined,
        20,
      )
    } catch (err) {
      error = err
    }
    expect(ran).toBe(false)
    expect(error).toBeInstanceOf(WorkspaceQueueError)
    expect((error as WorkspaceQueueError).kind).toBe('busy')
    block.resolve()
    await first
  })

  test('排队期间被中止：轮到时不执行', async () => {
    const block = deferred()
    const entered = deferred()
    const key = `lock-${randomUUID()}`
    const controller = new AbortController()
    const first = runRoomExclusive(key, async () => {
      entered.resolve()
      await block.promise
    })
    await entered.promise
    let ran = false
    const second = runRoomExclusive(
      key,
      async () => {
        ran = true
      },
      controller.signal,
    )
    await new Promise((r) => setTimeout(r, 20))
    controller.abort()
    block.resolve()
    let error: unknown
    try {
      await second
    } catch (err) {
      error = err
    }
    expect(ran).toBe(false)
    expect((error as WorkspaceQueueError).kind).toBe('aborted')
    await first
  })

  test('两个房间绑定同一目录时共用同一把锁键', async () => {
    const repos = setup()
    const projectDir = join(tmpdir(), `zebby-shared-${randomUUID()}`)
    mkdirSync(projectDir, { recursive: true })
    try {
      const settingsJson = JSON.stringify({ shell: { enabled: true, workspacePath: projectDir } })
      repos.rooms.patch(roomId, { settingsJson })
      const otherId = `room-${randomUUID().slice(0, 8)}`
      repos.rooms.create({
        id: otherId,
        workspaceId: DEFAULT_WORKSPACE_ID,
        title: '另一房',
        mode: 'free',
        createdBy: 'host',
      })
      repos.rooms.patch(otherId, { settingsJson })

      const a = resolveRoomWorkspace(filesDir, repos.rooms.get(roomId)!)
      const b = resolveRoomWorkspace(filesDir, repos.rooms.get(otherId)!)
      expect(a.ok && b.ok).toBe(true)
      if (!a.ok || !b.ok) return
      expect(workspaceLockKey(a.workspace)).toBe(workspaceLockKey(b.workspace))
    } finally {
      try {
        rmSync(assertSafeRemovalPath(projectDir), { recursive: true, force: true })
      } catch {
        // Windows 句柄延迟：忽略
      }
    }
  })
})
