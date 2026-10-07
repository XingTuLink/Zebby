/**
 * 测试夹具：本地 HTTP 服务器模拟各家流式端点。
 * 端口 0 自动分配，用例结束显式 stop。
 */

export interface FixtureServer {
  url: string
  stop: () => void
}

export function startFixture(handler: (req: Request) => Response | Promise<Response>): FixtureServer {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: handler,
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => {
      server.stop(true)
    },
  }
}

export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache',
}

export const JSON_HEADERS = { 'content-type': 'application/json' }

export function sseFrame(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`
}

export function sseRaw(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** 收集 async 迭代器全部事件 */
export async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of iter) out.push(item)
  return out
}

/** 等待服务端观察到连接中止（带超时） */
export function waitForAbort(req: Request, timeoutMs = 2000): Promise<void> {
  if (req.signal.aborted) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('服务端未在超时内观察到 abort')), timeoutMs)
    req.signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
