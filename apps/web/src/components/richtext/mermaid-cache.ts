/** Mermaid 渲染结果缓存与单并发队列（纯逻辑，便于单元测试） */

/** 缓存上限：LRU 50 条，够覆盖一屏消息里的常用图表 */
export const MERMAID_CACHE_MAX = 50

/** FNV-1a 32 位哈希：只用于缓存键与渲染 id，不参与安全判断 */
export function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/** 简单 LRU：Map 保持插入序，命中后重新插入 */
export class LruCache<K, V> {
  private readonly map = new Map<K, V>()

  constructor(private readonly max: number) {}

  get size(): number {
    return this.map.size
  }

  get(key: K): V | undefined {
    const value = this.map.get(key)
    if (value === undefined) return undefined
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }

  set(key: K, value: V): void {
    this.map.delete(key)
    this.map.set(key, value)
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      if (oldest !== undefined) this.map.delete(oldest)
    }
  }

  clear(): void {
    this.map.clear()
  }
}

/** 渲染缓存：按 主题 + 源码 命中 */
export const mermaidCache = new LruCache<string, string>(MERMAID_CACHE_MAX)

/** 缓存键：主题切换后必须重渲染，否则配色留在旧主题 */
export function mermaidCacheKey(code: string, dark: boolean): string {
  return `${dark ? 'dark' : 'light'}\u0000${code}`
}

let tail: Promise<unknown> = Promise.resolve()

/**
 * 单并发队列：mermaid.render 内部操作全局状态，并发渲染会互相污染。
 * 任务失败不能阻断后续任务（tail 吞掉异常）。
 */
export function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const run = tail.then(task, task)
  tail = run.catch(() => undefined)
  return run
}
