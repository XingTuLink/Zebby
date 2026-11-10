import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SkillRow } from '@zebby/db'
import { materializeSkillPackage } from '../src/domain/skill-materialize.js'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import type { RoomWorkspace } from '../src/tools/workspace.js'

function workspaceOf(root: string): RoomWorkspace {
  return {
    mode: 'managed',
    root,
    workDir: join(root, '.work'),
    artifactDir: join(root, '工具产物'),
    indexFile: join(root, '.work', '.index.json'),
    defaultCwd: join(root, '.work'),
    workDirLabel: '.work',
    artifactDirLabel: '工具产物',
    tmpDirLabel: '.work/tmp',
    policy: 'workspace-write',
    timeoutMs: 30_000,
    maskSecrets: true,
  }
}

function skillRow(patch: Partial<SkillRow>): SkillRow {
  const now = new Date()
  return {
    id: randomUUID(),
    workspaceId: 'ws',
    name: '示例',
    description: '',
    body: '# 正文',
    enabled: true,
    alwaysInject: false,
    requiresJson: '[]',
    builtin: false,
    packagePath: null,
    packageHash: null,
    packageMeta: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    ...patch,
  }
}

describe('技能包物化', () => {
  test('按 hash 复制到 .work/skills/<id>，二次调用命中缓存不重写', () => {
    const root = mkdtempSync(join(tmpdir(), 'zebby-skill-mat-'))
    try {
      const pkgDir = join(root, 'pkg')
      mkdirSync(join(pkgDir, 'scripts'), { recursive: true })
      writeFileSync(join(pkgDir, 'scripts', 'hello.py'), 'print(1)\n')
      const workspace = workspaceOf(root)
      const skill = skillRow({
        packagePath: pkgDir,
        packageHash: 'hash-1',
        packageMeta: JSON.stringify({ files: 1, bytes: 10, runtimes: ['python'] }),
      })

      const first = materializeSkillPackage(workspace, skill)
      expect(first).toEqual({ path: `.work/skills/${skill.id}`, runtimes: ['python'] })
      const target = join(root, '.work', 'skills', skill.id)
      expect(existsSync(join(target, 'scripts', 'hello.py'))).toBe(true)
      expect(existsSync(join(target, '.package-hash'))).toBe(true)

      // 缓存命中：目标文件被删掉也不会重新复制
      rmSync(join(target, 'scripts', 'hello.py'))
      const cached = materializeSkillPackage(workspace, skill)
      expect(cached?.path).toBe(first?.path)
      expect(existsSync(join(target, 'scripts', 'hello.py'))).toBe(false)

      // hash 变化触发重新物化
      const refreshed = materializeSkillPackage(workspace, { ...skill, packageHash: 'hash-2' })
      expect(refreshed).not.toBeNull()
      expect(existsSync(join(target, 'scripts', 'hello.py'))).toBe(true)
    } finally {
      rmSync(assertSafeRemovalPath(root), { recursive: true, force: true })
    }
  })

  test('包目录缺失或没有包字段时返回 null', () => {
    const root = mkdtempSync(join(tmpdir(), 'zebby-skill-mat-'))
    try {
      const workspace = workspaceOf(root)
      expect(materializeSkillPackage(workspace, skillRow({}))).toBeNull()
      expect(
        materializeSkillPackage(
          workspace,
          skillRow({ packagePath: join(root, 'gone'), packageHash: 'h' }),
        ),
      ).toBeNull()
    } finally {
      rmSync(assertSafeRemovalPath(root), { recursive: true, force: true })
    }
  })
})
