import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ARTIFACT_REFS_MAX } from '@zebby/shared'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { buildArtifactRefs } from '../src/tools/artifact-scan.js'
import type { RoomWorkspace } from '../src/tools/workspace.js'

const root = mkdtempSync(join(tmpdir(), 'zebby-artifacts-'))
const workspace: RoomWorkspace = {
  mode: 'managed',
  root,
  workDir: join(root, '.work'),
  artifactDir: join(root, '工具产物'),
  indexFile: join(root, '.index.json'),
  defaultCwd: root,
  workDirLabel: '.work',
  artifactDirLabel: '工具产物',
  tmpDirLabel: '.work/tmp',
  policy: 'workspace-write',
  timeoutMs: 30000,
  maskSecrets: true,
}

mkdirSync(workspace.artifactDir, { recursive: true })
writeFileSync(join(root, '工具产物', 'report.md'), '# hi', 'utf8')
writeFileSync(join(root, '工具产物', 'data.json'), '{"a":1}', 'utf8')
writeFileSync(join(root, '工具产物', 'book.xlsx'), 'x', 'utf8')

afterAll(() => rmSync(assertSafeRemovalPath(root), { recursive: true, force: true }))

test('把本轮登记的展示路径映射为产物引用', () => {
  const refs = buildArtifactRefs(workspace, ['工具产物/report.md', '工具产物/data.json'])
  expect(refs.length).toBe(2)
  expect(refs[0]).toMatchObject({
    name: 'report.md',
    path: '工具产物/report.md',
    mime: 'text/markdown',
    kind: 'text',
    source: 'tool',
  })
  expect(refs[0]?.size).toBeGreaterThan(0)
  expect(refs[1]?.mime).toBe('application/json')
})

test('同路径去重、同轮不重复挂卡', () => {
  const refs = buildArtifactRefs(workspace, ['工具产物/report.md', '工具产物/report.md'])
  expect(refs.length).toBe(1)
})

test('文件不存在或扩展名不支持时跳过，不阻断结果', () => {
  const refs = buildArtifactRefs(workspace, [
    '工具产物/report.md',
    '工具产物/missing.md',
    '工具产物/tool.log',
  ])
  expect(refs.map((ref) => ref.name)).toEqual(['report.md'])
})

test('xlsx 归入 other（前端走下载）', () => {
  const refs = buildArtifactRefs(workspace, ['工具产物/book.xlsx'])
  expect(refs[0]?.kind).toBe('other')
})

test('单轮产物最多 8 个', () => {
  const names: string[] = []
  for (let i = 0; i < ARTIFACT_REFS_MAX + 2; i++) {
    const name = `f${i}.md`
    writeFileSync(join(root, '工具产物', name), 'x', 'utf8')
    names.push(`工具产物/${name}`)
  }
  expect(buildArtifactRefs(workspace, names).length).toBe(ARTIFACT_REFS_MAX)
})
