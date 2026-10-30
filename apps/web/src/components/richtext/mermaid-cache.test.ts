import { expect, test } from 'bun:test'
import {
  LruCache,
  MERMAID_CACHE_MAX,
  enqueueMermaidRender,
  hashText,
  mermaidCacheKey,
} from './mermaid-cache.js'

test('hashText 同内容稳定、不同内容不撞键', () => {
  expect(hashText('graph LR')).toBe(hashText('graph LR'))
  expect(hashText('graph LR')).not.toBe(hashText('graph TD'))
  expect(hashText('')).not.toBe(hashText('a'))
})

test('缓存键包含主题：明暗切换不会命中旧图', () => {
  const light = mermaidCacheKey('graph LR', false)
  const dark = mermaidCacheKey('graph LR', true)
  expect(light).not.toBe(dark)
  expect(light).toContain('graph LR')
})

test('LRU 命中后提前，超限淘汰最久未用', () => {
  const cache = new LruCache<string, number>(2)
  cache.set('a', 1)
  cache.set('b', 2)
  expect(cache.get('a')).toBe(1)
  cache.set('c', 3)
  // b 最久未用，被淘汰；a 刚命中过，保留
  expect(cache.get('b')).toBeUndefined()
  expect(cache.get('a')).toBe(1)
  expect(cache.get('c')).toBe(3)
  expect(cache.size).toBe(2)
})

test('缓存上限为 50', () => {
  expect(MERMAID_CACHE_MAX).toBe(50)
})

test('渲染队列串行执行，失败不阻断后续任务', async () => {
  const events: string[] = []
  const slow = enqueueMermaidRender(async () => {
    events.push('slow:start')
    await Promise.resolve()
    events.push('slow:end')
    throw new Error('boom')
  })
  const next = enqueueMermaidRender(async () => {
    events.push('next:start')
    return 'ok'
  })

  await expect(slow).rejects.toThrow('boom')
  expect(await next).toBe('ok')
  expect(events).toEqual(['slow:start', 'slow:end', 'next:start'])
})
