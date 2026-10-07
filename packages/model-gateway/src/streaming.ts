/**
 * 文本流切行：按 \n / \r\n 切分，跨 chunk 的半行缓存到下一轮；
 * TextDecoder stream 模式保证多字节字符不会被分包截断。
 */
/** 中止标记错误：各运行时对请求 abort 的读取行为不一致（抛错/静默结束），统一成抛错 */
class StreamAbortedError extends Error {
  constructor() {
    super('stream aborted')
    this.name = 'AbortError'
  }
}

/**
 * 把"请求中止"变成可竞争的 Promise：
 * 某些运行时（Bun）在请求信号 abort 后让 body reader 静默结束，
 * 必须由信号侧主动打断读取。
 */
function abortRejection(signal?: AbortSignal): Promise<never> | null {
  if (!signal) return null
  return new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(new StreamAbortedError())
      return
    }
    signal.addEventListener(
      'abort',
      () => reject(new StreamAbortedError()),
      { once: true },
    )
  })
}

export async function* splitLines(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = stream.getReader()
  const aborted = abortRejection(signal)
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const read = reader.read()
      const { done, value } = aborted
        ? await Promise.race([read, aborted])
        : await read
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buffer.search(/\r?\n/)) !== -1) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + (buffer[nl] === '\r' ? 2 : 1))
        yield line
      }
    }
    buffer += decoder.decode()
    if (buffer.length > 0) yield buffer
  } catch (err) {
    // 中止时取消底层读取并释放连接
    if (err instanceof StreamAbortedError) {
      await reader.cancel().catch(() => {})
    }
    throw err
  } finally {
    reader.releaseLock()
  }
}

/**
 * SSE 事件解析：空行分隔事件，事件内多行 data: 用 \n 拼接。
 * 忽略注释/字段行；遇到 `data: [DONE]` 结束（由调用方识别）。
 */
export async function* parseSseEvents(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  let dataLines: string[] = []
  const flush = (): string | null => {
    if (dataLines.length === 0) return null
    const payload = dataLines.join('\n')
    dataLines = []
    return payload
  }
  for await (const line of splitLines(stream, signal)) {
    if (line === '') {
      const payload = flush()
      if (payload !== null) yield payload
      continue
    }
    if (line.startsWith(':')) continue // SSE 注释/心跳
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''))
    }
    // event:/id:/retry: 等字段 v0.1 不需要
  }
  const tail = flush()
  if (tail !== null) yield tail
}

/** NDJSON（每行一个 JSON 对象）解析，跳过空行；坏行交由调用方决定语义 */
export async function* parseNdjson<T>(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<T> {
  for await (const line of splitLines(stream, signal)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    yield JSON.parse(trimmed) as T
  }
}
