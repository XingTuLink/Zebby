import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import {
  SkillPackageError,
  parseSkillPackage,
  writeSkillPackage,
} from '../src/domain/skill-package.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'

function makeZip(files: Record<string, string>): Uint8Array {
  const zippable: Record<string, Uint8Array> = {}
  for (const [path, content] of Object.entries(files)) zippable[path] = strToU8(content)
  return zipSync(zippable)
}

const SKILL_MD = '---\nname: 示例技能\n---\n\n运行 scripts/hello.py 生成结果。'

describe('技能包解析', () => {
  test('正常包：SKILL.md 与脚本，统计文件数与运行时', () => {
    const pkg = parseSkillPackage(
      makeZip({
        'SKILL.md': SKILL_MD,
        'scripts/hello.py': 'print("hi")\n',
      }),
    )
    expect(pkg.skillMd).toContain('运行 scripts/hello.py')
    expect(pkg.entries.map((entry) => entry.path)).toEqual(['scripts/hello.py'])
    expect(pkg.meta).toEqual({
      files: 1,
      bytes: new TextEncoder().encode(SKILL_MD).length + 12,
      runtimes: ['python'],
    })
    expect(pkg.hash).toHaveLength(64)
  })

  test('SKILL.md 在子目录时也能定位，脚本按原相对路径保留', () => {
    const pkg = parseSkillPackage(
      makeZip({
        'demo/SKILL.md': '# 演示',
        'demo/scripts/a.py': 'x = 1\n',
        'demo/notes.md': '说明',
      }),
    )
    expect(pkg.skillMd).toBe('# 演示')
    expect(pkg.entries.map((entry) => entry.path)).toEqual([
      'demo/scripts/a.py',
      'demo/notes.md',
    ])
    expect(pkg.meta.runtimes).toEqual(['python'])
  })

  test('路径穿越、绝对路径、可执行文件、缺少 SKILL.md 一律拒绝', () => {
    const reject = (files: Record<string, string>) => {
      expect(() => parseSkillPackage(makeZip(files))).toThrow(SkillPackageError)
    }
    reject({ 'SKILL.md': '# x', '../evil.md': 'bad' })
    reject({ 'SKILL.md': '# x', '/abs.md': 'bad' })
    reject({ 'SKILL.md': '# x', 'a.exe': 'MZ' })
    reject({ 'SKILL.md': '# x', 'x.dll': 'MZ' })
    reject({ 'notes.md': '# 没有 SKILL.md' })
  })

  test('不限扩展名：xsd 与无扩展名文件放行，可执行二进制仍拒绝', () => {
    const pkg = parseSkillPackage(
      makeZip({
        'SKILL.md': '# x',
        'schemas/pptx.xsd': '<schema/>',
        LICENSE: 'MIT',
        'template.pptx': 'binary-ish',
      }),
    )
    expect(pkg.entries.map((entry) => entry.path)).toEqual([
      'schemas/pptx.xsd',
      'LICENSE',
      'template.pptx',
    ])
    expect(() => parseSkillPackage(makeZip({ 'SKILL.md': '# x', 'lib/a.so': 'ELF' }))).toThrow(
      SkillPackageError,
    )
  })

  test('文件数超限与单文件超限拒绝，非 zip 字节拒绝', () => {
    const many: Record<string, string> = { 'SKILL.md': '# x' }
    for (let i = 0; i < 201; i += 1) many[`f${i}.md`] = 'x'
    expect(() => parseSkillPackage(makeZip(many))).toThrow(SkillPackageError)

    const big: Record<string, Uint8Array> = { 'SKILL.md': strToU8('# x') }
    big['big.txt'] = new Uint8Array(11 * 1024 * 1024)
    expect(() => parseSkillPackage(zipSync(big))).toThrow(SkillPackageError)

    expect(() => parseSkillPackage(new Uint8Array([1, 2, 3, 4]))).toThrow(SkillPackageError)
  })

  test('writeSkillPackage 按规范化路径落盘', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zebby-skill-pkg-'))
    try {
      const pkg = parseSkillPackage(
        makeZip({ 'SKILL.md': '# x', 'scripts/a.py': 'print(1)\n', 'ref/doc.md': '# 文档' }),
      )
      writeSkillPackage(dir, pkg.entries)
      expect(existsSync(join(dir, 'scripts', 'a.py'))).toBe(true)
      expect(readFileSync(join(dir, 'scripts', 'a.py'), 'utf8')).toBe('print(1)\n')
      expect(existsSync(join(dir, 'ref', 'doc.md'))).toBe(true)
    } finally {
      rmSync(assertSafeRemovalPath(dir), { recursive: true, force: true })
    }
  })
})
