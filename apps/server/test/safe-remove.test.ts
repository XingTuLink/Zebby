import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, parse, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  UnsafeRemovalPathError,
  assertSafeRemovalPath,
} from '../src/domain/safe-remove.js'

const created: string[] = []

afterEach(() => {
  for (const dir of created.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 临时目录偶发占用可留
    }
  }
})

describe('删除路径断言', () => {
  test('空路径、点与点点一律抛错', () => {
    for (const bad of ['', '   ', '.', '..']) {
      expect(() => assertSafeRemovalPath(bad)).toThrow(UnsafeRemovalPathError)
    }
  })

  test('相对路径抛错', () => {
    expect(() => assertSafeRemovalPath('some/relative/dir')).toThrow(UnsafeRemovalPathError)
    expect(() => assertSafeRemovalPath('./tmp')).toThrow(UnsafeRemovalPathError)
  })

  test('等于当前工作目录、或其父目录时抛错', () => {
    expect(() => assertSafeRemovalPath(process.cwd())).toThrow(UnsafeRemovalPathError)
    expect(() => assertSafeRemovalPath(dirname(process.cwd()))).toThrow(UnsafeRemovalPathError)
  })

  test('用户主目录与盘符根抛错', () => {
    expect(() => assertSafeRemovalPath(homedir())).toThrow(UnsafeRemovalPathError)
    expect(() => assertSafeRemovalPath(parse(process.cwd()).root)).toThrow(UnsafeRemovalPathError)
  })

  test('临时目录之外的绝对路径抛错', () => {
    const outside = join(dirname(tmpdir()), `zebby-outside-${randomUUID()}`)
    expect(() => assertSafeRemovalPath(outside)).toThrow(UnsafeRemovalPathError)
  })

  test('合法的临时目录放行并返回绝对路径', () => {
    const dir = mkdtempSync(join(tmpdir(), `zebby-safe-remove-${randomUUID()}-`))
    created.push(dir)
    expect(assertSafeRemovalPath(dir)).toBe(resolve(dir))
  })

  test('显式声明的沙箱根之外的路径仍然抛错', () => {
    const outside = join(dirname(tmpdir()), `zebby-outside-${randomUUID()}`, 'inner')
    expect(() => assertSafeRemovalPath(outside, { sandboxRoots: [tmpdir()] })).toThrow(
      UnsafeRemovalPathError,
    )
  })

  test('相对路径的沙箱根抛错', () => {
    const dir = mkdtempSync(join(tmpdir(), `zebby-safe-remove-${randomUUID()}-`))
    created.push(dir)
    expect(() => assertSafeRemovalPath(dir, { sandboxRoots: ['relative-root'] })).toThrow(
      UnsafeRemovalPathError,
    )
  })
})
