import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SkillRow } from '@zebby/db'
import { parseSkillPackageMeta } from '@zebby/shared'
import type { RoomWorkspace } from '../tools/workspace.js'
import { assertSafeRemovalPath } from './safe-remove.js'

/** 目标目录里的哈希标记：命中即跳过复制，避免每轮发言重复写盘 */
const HASH_FILE = '.package-hash'

export interface MaterializedSkill {
  /** 相对房间工作区的脚本目录，如 .work/skills/<id> */
  path: string
  /** 包内需要的运行时（python/node） */
  runtimes: string[]
}

/**
 * 把技能包物化到房间工作区的 skills 目录。
 * managed → <room>/.work/skills/<id>；linked → 项目/.zebby/skills/<id>。
 * 按 package_hash 缓存；包目录缺失或任何 IO 异常都返回 null，
 * 技能正文仍可正常注入，不能因物化失败阻断发言。
 */
export function materializeSkillPackage(
  workspace: RoomWorkspace,
  skill: SkillRow,
): MaterializedSkill | null {
  if (!skill.packagePath || !skill.packageHash) return null
  const target = join(workspace.workDir, 'skills', skill.id)
  const label = `${workspace.mode === 'managed' ? '.work' : '.zebby'}/skills/${skill.id}`
  const runtimes = parseSkillPackageMeta(skill.packageMeta)?.runtimes ?? []
  try {
    const marker = join(target, HASH_FILE)
    if (
      existsSync(marker) &&
      readFileSync(marker, 'utf8').trim() === skill.packageHash
    ) {
      return { path: label, runtimes }
    }
    if (!existsSync(skill.packagePath)) return null
    rmSync(assertSafeRemovalPath(target, { sandboxRoots: [workspace.workDir] }), {
      recursive: true,
      force: true,
    })
    mkdirSync(join(workspace.workDir, 'skills'), { recursive: true })
    cpSync(skill.packagePath, target, { recursive: true })
    writeFileSync(marker, skill.packageHash)
    return { path: label, runtimes }
  } catch {
    return null
  }
}
