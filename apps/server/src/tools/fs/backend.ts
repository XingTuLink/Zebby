import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 单文件写入上限 1 MB */
export const FS_WRITE_MAX_BYTES = 1024 * 1024
/** 单文件读取上限 2 MB（超出请用 shell 的 head/grep） */
export const FS_READ_MAX_BYTES = 2 * 1024 * 1024

export type WriteError = 'too_large' | 'write_failed'

/** 确保父目录存在；只会在 jail 已校验的路径下调用 */
export function ensureParent(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
}

/** 原子写：同目录临时文件 + rename，避免中途失败留下半截文件 */
export function writeAtomic(path: string, content: string): { ok: true } | { ok: false; error: WriteError } {
  if (Buffer.byteLength(content, 'utf8') > FS_WRITE_MAX_BYTES) return { ok: false, error: 'too_large' }
  try {
    ensureParent(path)
    const tmp = join(dirname(path), `.zebby-tmp-${process.pid}-${Date.now()}`)
    writeFileSync(tmp, content, 'utf8')
    try {
      renameSync(tmp, path)
    } catch {
      // 极少数平台 rename 被占用时退化为直接覆盖
      writeFileSync(path, content, 'utf8')
    }
    return { ok: true }
  } catch {
    return { ok: false, error: 'write_failed' }
  }
}

/** 追加写；文件不存在时自动创建 */
export function appendText(path: string, content: string): { ok: true } | { ok: false; error: WriteError } {
  try {
    ensureParent(path)
    const existing = existsSync(path) ? statSync(path).size : 0
    if (existing + Buffer.byteLength(content, 'utf8') > FS_WRITE_MAX_BYTES) {
      return { ok: false, error: 'too_large' }
    }
    appendFileSync(path, content, 'utf8')
    return { ok: true }
  } catch {
    return { ok: false, error: 'write_failed' }
  }
}

export type ReadError = 'too_large' | 'read_failed'

/** 读取文本文件；超过上限直接拒绝，避免把大文件塞进上下文 */
export function readTextFile(
  path: string,
): { ok: true; text: string; bytes: number } | { ok: false; error: ReadError } {
  let size = 0
  try {
    size = statSync(path).size
  } catch {
    return { ok: false, error: 'read_failed' }
  }
  if (size > FS_READ_MAX_BYTES) return { ok: false, error: 'too_large' }
  try {
    return { ok: true, text: readFileSync(path, 'utf8'), bytes: size }
  } catch {
    return { ok: false, error: 'read_failed' }
  }
}
