import { describe, expect, test } from 'bun:test'
import {
  READONLY_PARALLEL_MAX,
  RESULT_INJECT_MAX,
  ToolRunner,
  capResultTexts,
  type PreparedToolCall,
  type ToolRunContext,
} from '../src/mcp/tool-runner.js'

describe('工具结果注入预算', () => {
  test('单条超过上限时截断并给出续读方式', () => {
    const text = 'a'.repeat(RESULT_INJECT_MAX + 100)
    const [capped] = capResultTexts([text])
    expect(capped!.length).toBeLessThan(text.length)
    expect(capped).toContain('已截断')
    expect(capped).toContain('fs.read')
  })

  test('单轮总量用完后，后续结果给出未注入说明', () => {
    const text = 'b'.repeat(RESULT_INJECT_MAX)
    const capped = capResultTexts([text, text], RESULT_INJECT_MAX)
    expect(capped[0]).toBe(text)
    expect(capped[1]).toContain('总量已达上限')
    expect(capped[1]).not.toContain('bbb')
  })
})

/** 只读调用用的最小执行上下文：execute 只读取房间与分身 id */
const context = { room: {} as never, personaId: 'p-1' } satisfies ToolRunContext

function builtinCall(tool: string, index: number): PreparedToolCall {
  return {
    record: {
      callId: `c-${index}`,
      serverId: 'builtin',
      serverName: '内置工具',
      toolName: tool,
      arguments: {},
      status: 'running',
    },
    rawArguments: {},
    builtin: true,
  }
}

/** 假内置执行器：记录并发峰值、调用顺序与起止事件，按工具名给不同延迟 */
function fakeBuiltin(
  delays: Record<string, number> = {},
  onRun?: (tool: string) => void,
): {
  tools: never
  calls: string[]
  events: string[]
  peak: () => number
} {
  let active = 0
  let peak = 0
  const calls: string[] = []
  const events: string[] = []
  const tools = {
    async run(tool: string, _args: Record<string, unknown>, ctx: { onOutput?: (s: string, t: string) => void }) {
      active += 1
      peak = Math.max(peak, active)
      calls.push(tool)
      events.push(`${tool}:start`)
      onRun?.(tool)
      ctx.onOutput?.('stdout', `${tool}:输出`)
      await new Promise((resolve) => setTimeout(resolve, delays[tool] ?? 10))
      active -= 1
      events.push(`${tool}:end`)
      return { text: `${tool}:结果`, isError: false }
    },
  }
  return { tools: tools as never, calls, events, peak: () => peak }
}

describe('工具并行执行', () => {
  test('连续只读工具并行执行，记录顺序与结果对应关系不变', async () => {
    const builtin = fakeBuiltin({ 'fs.read': 40, 'sheet.read': 30, 'skill.load': 10, 'tool.search': 5 })
    const runner = new ToolRunner({} as never, {} as never, builtin.tools)
    const tools = ['fs.read', 'sheet.read', 'skill.load', 'tool.search']
    const prepared = tools.map(builtinCall)

    const outcome = await runner.execute(prepared, new AbortController().signal, undefined, context)

    expect(builtin.peak()).toBe(READONLY_PARALLEL_MAX)
    expect(outcome.records.map((record) => record.toolName)).toEqual(tools)
    outcome.records.forEach((record, index) => {
      expect(record.status).toBe('ok')
      expect(record.resultText).toBe(`${tools[index]}:结果`)
    })
  })

  test('写类工具不参与并行：仍按顺序串行执行', async () => {
    const builtin = fakeBuiltin({ 'fs.read': 20, 'fs.write': 5 })
    const runner = new ToolRunner({} as never, {} as never, builtin.tools)
    const prepared = [builtinCall('fs.read', 0), builtinCall('fs.write', 1), builtinCall('fs.read', 2)]

    await runner.execute(prepared, new AbortController().signal, undefined, context)

    expect(builtin.peak()).toBe(1)
    expect(builtin.events).toEqual([
      'fs.read:start',
      'fs.read:end',
      'fs.write:start',
      'fs.write:end',
      'fs.read:start',
      'fs.read:end',
    ])
  })

  test('中止后不再发起新调用，剩余调用标记 aborted', async () => {
    const controller = new AbortController()
    let scheduled = false
    const builtin = fakeBuiltin({}, () => {
      if (scheduled) return
      scheduled = true
      setTimeout(() => controller.abort(), 5)
    })
    const runner = new ToolRunner({} as never, {} as never, builtin.tools)
    const prepared = Array.from({ length: 6 }, (_, index) => builtinCall('fs.read', index))

    const outcome = await runner.execute(prepared, controller.signal, undefined, context)

    // 第一批并发 4 个之后中止，剩余 2 个不再发起
    expect(builtin.calls).toHaveLength(READONLY_PARALLEL_MAX)
    for (const record of outcome.records) {
      expect(record.status).toBe('aborted')
      expect(record.errorKey).toBe('mcp.callAborted')
    }
  })

  test('并发时进度回调始终是全量有序快照，结果不串到别的记录', async () => {
    const builtin = fakeBuiltin({ 'fs.read': 20, 'sheet.read': 10, 'tool.search': 1 })
    const runner = new ToolRunner({} as never, {} as never, builtin.tools)
    const tools = ['fs.read', 'sheet.read', 'tool.search']
    const prepared = tools.map(builtinCall)
    const snapshots: string[][] = []

    const outcome = await runner.execute(
      prepared,
      new AbortController().signal,
      (records) => snapshots.push(records.map((record) => record.toolName)),
      context,
    )

    expect(snapshots.length).toBeGreaterThan(0)
    for (const names of snapshots) expect(names).toEqual(tools)
    outcome.records.forEach((record, index) => {
      expect(record.progressText).toBeUndefined()
      expect(record.resultText).toBe(`${tools[index]}:结果`)
    })
  })
})
