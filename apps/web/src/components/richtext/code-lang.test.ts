import { expect, test } from 'bun:test'
import { extensionsForFile, extensionsForLang, fenceLangLabel, normalizeFenceLang } from './code-lang.js'

test('围栏语言别名归一到规范 id', () => {
  expect(normalizeFenceLang('typescript')).toBe('ts')
  expect(normalizeFenceLang(' TS ')).toBe('ts')
  expect(normalizeFenceLang('python')).toBe('py')
  expect(normalizeFenceLang('bash')).toBe('sh')
  expect(normalizeFenceLang('zsh')).toBe('sh')
  expect(normalizeFenceLang('yml')).toBe('yaml')
  expect(normalizeFenceLang('markdown')).toBe('md')
  expect(normalizeFenceLang('js {1,3}')).toBe('js')
  expect(normalizeFenceLang('ts title=a.ts')).toBe('ts')
})

test('未知/空语言不报错，标签保留原词', () => {
  expect(normalizeFenceLang('rust')).toBe('rust')
  expect(extensionsForLang('rust')).toEqual([])
  expect(normalizeFenceLang()).toBe('')
  expect(fenceLangLabel('')).toBe('text')
  expect(fenceLangLabel('rust')).toBe('rust')
  expect(fenceLangLabel('typescript')).toBe('ts')
})

test('已知语言挂载对应 CodeMirror 扩展', () => {
  expect(extensionsForLang('tsx').length).toBe(1)
  expect(extensionsForLang('py').length).toBe(1)
  expect(extensionsForLang('json').length).toBe(1)
  expect(extensionsForLang('yaml').length).toBe(1)
  expect(extensionsForFile('demo.tsx').length).toBe(1)
  expect(extensionsForFile('notes.md').length).toBe(1)
  expect(extensionsForFile('README').length).toBe(0)
})
