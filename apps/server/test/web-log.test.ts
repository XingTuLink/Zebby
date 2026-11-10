import { afterEach, describe, expect, test } from 'bun:test'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clientLogReportSchema,
  type ClientLogEntry,
  type ClientLogReport,
} from '@zebby/shared'
import type { Repositories, RoomRow } from '@zebby/db'
import { createWebLogSink } from '../src/web-log.js'
import { createRotatingLog } from '../src/logging.js'
import { logRead } from '../src/tools/logs.js'
import type { BuiltinToolContext } from '../src/tools/common.js'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(assertSafeRemovalPath(dir), { recursive: true, force: true })
})

function entry(overrides: Partial<ClientLogEntry> = {}): ClientLogEntry {
  return { kind: 'js-error', message: 'TypeError: x is undefined', ...overrides }
}

function report(entries: ClientLogEntry[], sessionId = 'session-1'): ClientLogReport {
  return { sessionId, appVersion: '0.6.0', entries }
}

function collector(): { lines: string[]; write: (line: string) => void } {
  const lines: string[] = []
  return { lines, write: (line) => lines.push(line) }
}

function context(): BuiltinToolContext {
  return {
    room: {
      id: 'room-1',
      workspaceId: 'ws-1',
      settingsJson: JSON.stringify({ diagnostics: { enabled: true } }),
    } as unknown as RoomRow,
    personaId: 'persona-1',
    configAccess: true,
  }
}

const noRepos = {} as Repositories

describe('client-log 上报协议', () => {
  test('只接受白名单字段，未知字段与未知类型一律拒绝', () => {
    expect(
      clientLogReportSchema.safeParse({
        sessionId: 's-1',
        appVersion: '0.6.0',
        entries: [{ kind: 'js-error', message: 'boom', route: '/rooms/:roomId' }],
      }).success,
    ).toBe(true)

    expect(
      clientLogReportSchema.safeParse({
        sessionId: 's-1',
        appVersion: '0.6.0',
        entries: [{ kind: 'js-error', message: 'boom', formValue: '用户输入' }],
      }).success,
    ).toBe(false)

    expect(
      clientLogReportSchema.safeParse({
        sessionId: 's-1',
        appVersion: '0.6.0',
        entries: [{ kind: 'unknown-kind', message: 'boom' }],
      }).success,
    ).toBe(false)
  })
})

describe('web.log 写入', () => {
  test('服务端再脱敏：密钥、token、用户目录与非白名单 URL 参数都不落盘', () => {
    const out = collector()
    const safe = createWebLogSink({ write: out.write })

    safe.accept(
      report([
        entry({
          message: `apiKey=sk-live-abcdefgh1234 at C:\\Users\\alice\\x 加载失败 ${'x'.repeat(400)}`,
          stack: 'Authorization: Bearer abcdefghijklmnop',
          componentStack: 'at Foo (C:\\Users\\alice\\app.js)',
          route: '/rooms/:roomId?token=secret',
        }),
      ]),
      { ip: '127.0.0.1' },
    )

    const line = out.lines.join('')
    expect(line).toContain('[web]')
    expect(line).toContain('apiKey=***')
    expect(line).not.toContain('sk-live-')
    expect(line).not.toContain('alice')
    expect(line).not.toContain('abcdefghijklmnop')
    expect(line).not.toContain('?token=')
    expect(line).toContain('route=/rooms/:roomId')
    const message = line.split('msg=')[1]!.split(' stack=')[0]!
    expect(message.length).toBeLessThanOrEqual(300)
  })

  test('同一指纹在窗口内只写一条，窗口结束补聚合计数', () => {
    let clock = 1_000_000
    const out = collector()
    const sink = createWebLogSink({
      write: out.write,
      now: () => clock,
      mergeWindowMs: 60_000,
    })

    sink.accept(report([entry({ message: 'Error: request 123 failed' })]), { ip: 'ip-1' })
    clock += 1_000
    const merged = sink.accept(report([entry({ message: 'Error: request 456 failed' })]), {
      ip: 'ip-1',
    })

    expect(merged.written).toBe(0)
    expect(out.lines.length).toBe(1)

    clock += 60_000
    sink.accept(report([entry({ message: 'a different failure' })]), { ip: 'ip-1' })

    const aggregate = out.lines.find((line) => line.includes('aggregated=1'))
    expect(aggregate).toBeDefined()
    expect(aggregate).toContain('count=2')
  })

  test('每会话条数上限与单 IP 速率限制都静默丢弃', () => {
    const out = collector()
    const capped = createWebLogSink({
      write: out.write,
      maxPerSession: 2,
      ratePerMinute: 100,
      ipRatePerMinute: 100,
    })
    const result = capped.accept(
      report(
        [
          entry({ message: 'first' }),
          entry({ message: 'second' }),
          entry({ message: 'third' }),
        ],
        'cap-session',
      ),
      { ip: 'ip-a' },
    )
    expect(result.accepted).toBe(2)
    expect(result.dropped).toBe(1)

    const ipOut = collector()
    const limited = createWebLogSink({
      write: ipOut.write,
      ratePerMinute: 100,
      ipRatePerMinute: 1,
    })
    expect(limited.accept(report([entry({ message: 'one' })], 's-1'), { ip: 'same' }).accepted).toBe(1)
    expect(limited.accept(report([entry({ message: 'two' })], 's-2'), { ip: 'same' }).dropped).toBe(1)
  })

  test('写入失败静默降级，不抛异常也不触发重试', () => {
    const sink = createWebLogSink({
      write: () => {
        throw new Error('disk full')
      },
    })
    const result = sink.accept(report([entry({ message: 'boom' })]), { ip: 'local' })
    expect(result.accepted).toBe(1)
    expect(result.written).toBe(0)
  })
})

describe('log.read 的 web 来源', () => {
  test('web.log 独立成源，可按诊断工具读取', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zebby-web-log-'))
    dirs.push(dir)
    const writer = createRotatingLog(join(dir, 'web.log'))
    const sink = createWebLogSink({ write: writer.write })
    sink.accept(report([entry({ message: 'boom-marker' })]), { ip: 'local' })

    const result = await logRead(noRepos, dir, undefined, context(), {
      source: 'web',
      sinceMinutes: 30,
    })

    expect(result.isError).toBe(false)
    expect(result.text).toContain('前端错误日志 web.log')
    expect(result.text).toContain('boom-marker')
  })
})
