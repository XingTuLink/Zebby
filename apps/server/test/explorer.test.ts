import { afterEach, describe, expect, test } from 'bun:test'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RoomWorkspace } from '../src/tools/workspace.js'
import {
  copyWorkspaceEntry,
  createWorkspaceEntry,
  deleteWorkspaceEntry,
  listWorkspaceTree,
  moveWorkspaceEntry,
  readWorkspaceText,
  writeWorkspaceText,
} from '../src/tools/fs/explorer.js'
import { listHostDirectories } from '../src/tools/fs/dir-picker.js'

const roots: string[] = []

function makeWorkspace(): RoomWorkspace {
  const root = mkdtempSync(join(tmpdir(), 'zebby-explorer-'))
  roots.push(root)
  mkdirSync(join(root, '.work'), { recursive: true })
  return {
    mode: 'managed',
    root,
    workDir: join(root, '.work'),
    artifactDir: join(root, '产物'),
    indexFile: join(root, '.index.json'),
    defaultCwd: root,
    workDirLabel: '.work',
    artifactDirLabel: '产物',
    tmpDirLabel: '.work/tmp',
    policy: 'workspace-write',
    timeoutMs: 30_000,
    maskSecrets: true,
  }
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()!
    rmSync(assertSafeRemovalPath(root), { recursive: true, force: true })
  }
})

describe('工作区资源管理器', () => {
  test('列目录：保留嵌套层级，隐藏私有目录与索引文件', () => {
    const workspace = makeWorkspace()
    mkdirSync(join(workspace.root, 'slides'))
    writeFileSync(join(workspace.root, 'slides', 'two-pages.html'), '<p>hi</p>')
    writeFileSync(join(workspace.root, 'notes.md'), '# notes')
    writeFileSync(join(workspace.root, '.index.json'), '{}')

    const tree = listWorkspaceTree(workspace)
    expect(tree.mode).toBe('managed')
    expect(tree.truncated).toBe(false)
    expect(tree.entries.map((entry) => entry.path)).toEqual([
      'slides',
      'slides/two-pages.html',
      'notes.md',
    ])

    const file = tree.entries.find((entry) => entry.path === 'notes.md')
    expect(file?.type).toBe('file')
    expect(file?.size).toBe(7)
  })

  test('新建、重命名、复制、删除', () => {
    const workspace = makeWorkspace()
    const dir = createWorkspaceEntry(workspace, 'src', 'dir')
    expect(dir.ok).toBe(true)

    const file = createWorkspaceEntry(workspace, 'src/main.ts', 'file')
    expect(file.ok).toBe(true)
    writeFileSync(join(workspace.root, 'src', 'main.ts'), 'export const x = 1')

    const duplicate = createWorkspaceEntry(workspace, 'src', 'dir')
    expect(duplicate.ok).toBe(false)

    const renamed = moveWorkspaceEntry(workspace, 'src/main.ts', 'src/app.ts')
    expect(renamed.ok).toBe(true)
    expect(existsSync(join(workspace.root, 'src', 'app.ts'))).toBe(true)

    const copied = copyWorkspaceEntry(workspace, 'src/app.ts', 'src/app.copy.ts')
    expect(copied.ok).toBe(true)
    expect(readFileSync(join(workspace.root, 'src', 'app.copy.ts'), 'utf8')).toBe(
      'export const x = 1',
    )

    const removed = deleteWorkspaceEntry(workspace, 'src')
    expect(removed.ok).toBe(true)
    expect(existsSync(join(workspace.root, 'src'))).toBe(false)
  })

  test('拒绝越界、私有目录与把目录移进自身子树', () => {
    const workspace = makeWorkspace()
    createWorkspaceEntry(workspace, 'a', 'dir')
    createWorkspaceEntry(workspace, 'a/b', 'dir')

    expect(createWorkspaceEntry(workspace, '.work/x.txt', 'file').ok).toBe(false)
    expect(deleteWorkspaceEntry(workspace, '.work').ok).toBe(false)
    expect(deleteWorkspaceEntry(workspace, '..').ok).toBe(false)
    expect(moveWorkspaceEntry(workspace, 'a', 'a/b/a').ok).toBe(false)
    expect(createWorkspaceEntry(workspace, '../x', 'file').ok).toBe(false)
  })

  test('文本读写：保存后可直接读取', () => {
    const workspace = makeWorkspace()
    createWorkspaceEntry(workspace, 'README.md', 'file')

    const written = writeWorkspaceText(workspace, 'README.md', '# hello\n')
    expect(written.ok).toBe(true)

    const read = readWorkspaceText(workspace, 'README.md')
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.value.text).toBe('# hello\n')
      expect(read.value.size).toBe(8)
    }
  })

  test('目录选择器：空路径给常用位置，绝对路径列子文件夹', () => {
    const workspace = makeWorkspace()
    mkdirSync(join(workspace.root, 'child'))

    const roots = listHostDirectories()
    expect(roots.ok).toBe(true)
    if (roots.ok) {
      expect(roots.value.path).toBe('')
      expect(roots.value.suggestions.length).toBeGreaterThan(0)
      expect(roots.value.entries).toEqual([])
    }

    const listing = listHostDirectories(workspace.root)
    expect(listing.ok).toBe(true)
    if (listing.ok) {
      // .work 是隐藏目录，不展示
      expect(listing.value.entries.map((entry) => entry.name)).toEqual(['child'])
      expect(listing.value.parent).not.toBeNull()
    }

    expect(listHostDirectories(join(workspace.root, 'missing')).ok).toBe(false)
  })
})
