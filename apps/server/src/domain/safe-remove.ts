import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'

/** 删除前路径断言失败：宁可不删，也不能删错目录 */
export class UnsafeRemovalPathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeRemovalPathError'
  }
}

export interface SafeRemovalOptions {
  /** 调用方显式声明的沙箱根：只有临时目录或这些目录之下的目标才允许递归删除 */
  sandboxRoots?: readonly string[]
}

/** Windows 路径不区分大小写，比较前统一形态 */
function canonical(input: string): string {
  const resolved = resolve(input)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** child 是否严格位于 parent 之内（等于 parent 不算） */
function isStrictlyInside(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 从当前工作目录向上找含 .git 的仓库根 */
function findRepoRoot(): string | null {
  let current = resolve(process.cwd())
  for (let depth = 0; depth < 40; depth += 1) {
    if (existsSync(join(current, '.git'))) return canonical(current)
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
  return null
}

/**
 * 递归删除前的路径安全断言。
 * 只放行：绝对路径、位于系统临时目录或显式声明的沙箱根之内、
 * 且不等于也不包含当前工作目录、仓库根、用户主目录、盘符根的目标。
 * 空串、`.`、`..`、相对路径一律抛错；返回规范化后的绝对路径，调用方应直接用它删除。
 */
export function assertSafeRemovalPath(target: string, options: SafeRemovalOptions = {}): string {
  if (typeof target !== 'string' || target.trim().length === 0) {
    throw new UnsafeRemovalPathError('拒绝删除：路径为空')
  }
  if (!isAbsolute(target)) {
    throw new UnsafeRemovalPathError(`拒绝删除：必须是绝对路径（收到 ${JSON.stringify(target)}）`)
  }
  const path = canonical(target)
  if (path === canonical(parse(path).root)) {
    throw new UnsafeRemovalPathError(`拒绝删除：不能删除盘符根（${target}）`)
  }

  const protectedPaths = [
    { label: '当前工作目录', value: canonical(process.cwd()) },
    { label: '用户主目录', value: canonical(homedir()) },
  ]
  const repoRoot = findRepoRoot()
  if (repoRoot) protectedPaths.push({ label: '仓库根', value: repoRoot })
  for (const item of protectedPaths) {
    if (path === item.value || isStrictlyInside(item.value, path)) {
      throw new UnsafeRemovalPathError(`拒绝删除：${target} 等于或包含${item.label}`)
    }
  }

  const declaredRoots = (options.sandboxRoots ?? []).map((root) => {
    if (!isAbsolute(root)) {
      throw new UnsafeRemovalPathError(`拒绝删除：沙箱根必须是绝对路径（${root}）`)
    }
    return canonical(root)
  })
  const allowedRoots = [canonical(tmpdir()), ...declaredRoots]
  if (!allowedRoots.some((root) => isStrictlyInside(path, root))) {
    throw new UnsafeRemovalPathError(
      `拒绝删除：${target} 不在临时目录或已声明的沙箱根内`,
    )
  }
  return resolve(target)
}
