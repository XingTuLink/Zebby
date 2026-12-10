/**
 * 文件日志：console 输出同时追加到 `<dataDir>/logs/server.log`。
 * 桌面端 release 带 `windows_subsystem = "windows"`，没有控制台，stdout 直接被丢弃；
 * 不落盘的日志等于没有，所以进程入口最早处就接管 console。
 * 只做「留痕」一件事：写入失败绝不抛给业务。
 *
 * 轮转逻辑抽成 createRotatingLog，前端错误日志 web.log 复用同一套上限与归档约定。
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { format } from 'node:util'

/** 单文件上限；超过即滚动，避免长期运行把盘写满 */
const MAX_BYTES = 5 * 1024 * 1024
/** 归档保留份数（xxx.log.1 … xxx.log.N） */
const KEEP_ARCHIVES = 5

/** 本地时间戳 `YYYY-MM-DD HH:mm:ss.SSS`（与用户看到的系统时间对齐） */
export function logStamp(): string {
  const now = new Date()
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
}

export interface RotatingLogWriter {
  readonly path: string
  /** 追加一行；写入失败静默忽略，绝不抛给调用方 */
  write(line: string): void
}

/**
 * 创建单文件轮转 writer：超过 5MB 时 server.log → .1 → .2 …，保留 5 份。
 * 每个文件独立计数，web.log 与 server.log 互不影响。
 */
export function createRotatingLog(filePath: string): RotatingLogWriter {
  // 目录不可写（只读容器、CI 沙箱）时退化为不落盘：日志初始化绝不能阻断业务启动
  try {
    mkdirSync(dirname(filePath), { recursive: true })
  } catch {
    // 目录创建失败时继续返回 writer，后续写入同样会被 catch 吞掉
  }
  /** 已写字节数；内存计数，避免每行都 stat 一次 */
  let writtenBytes = 0
  try {
    writtenBytes = existsSync(filePath) ? statSync(filePath).size : 0
  } catch {
    writtenBytes = 0
  }

  /** 滚动：xxx.log → .1 → .2 … 超出保留份数的直接删除 */
  const rotate = (): void => {
    try {
      for (let i = KEEP_ARCHIVES; i >= 1; i -= 1) {
        const from = i === 1 ? filePath : `${filePath}.${i - 1}`
        const to = `${filePath}.${i}`
        if (!existsSync(from)) continue
        if (existsSync(to)) unlinkSync(to)
        renameSync(from, to)
      }
      writtenBytes = 0
    } catch {
      // 轮转失败不影响继续追加
    }
  }

  if (writtenBytes >= MAX_BYTES) rotate()

  return {
    path: filePath,
    write(line: string): void {
      if (writtenBytes >= MAX_BYTES) rotate()
      try {
        appendFileSync(filePath, line, 'utf8')
        writtenBytes += line.length
      } catch {
        // 日志写入失败绝不影响业务
      }
    },
  }
}

/**
 * 接管 console 并开始落盘，返回日志文件路径。
 * 未安装时所有写日志调用都是空操作，便于测试环境沿用默认 console。
 */
export function installFileLogging(dataDir: string): string {
  const writer = createRotatingLog(join(dataDir, 'logs', 'server.log'))

  const tag = { log: 'INFO', warn: 'WARN', error: 'ERROR' } as const
  for (const level of ['log', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]): void => {
      original(...args)
      writer.write(`${logStamp()} [${tag[level]}] ${format(...args)}\n`)
    }
  }
  writer.write(`${logStamp()} [INFO] [zebby-server] 日志文件：${writer.path}\n`)
  return writer.path
}

/** 在途请求的起始时刻；用于心跳里判断「请求卡住」 */
const activeRequests: number[] = []

export function beginRequest(): number {
  const startedAt = performance.now()
  activeRequests.push(startedAt)
  return startedAt
}

export function endRequest(startedAt: number): void {
  const index = activeRequests.indexOf(startedAt)
  if (index >= 0) activeRequests.splice(index, 1)
}

/** 当前在途请求数与最久一条的已耗时（毫秒） */
export function requestStats(): { inFlight: number; oldestMs: number } {
  if (activeRequests.length === 0) return { inFlight: 0, oldestMs: 0 }
  // 从「现在」起算最小起始时刻，省掉数组下标取值
  let oldest = performance.now()
  for (const startedAt of activeRequests) if (startedAt < oldest) oldest = startedAt
  return { inFlight: activeRequests.length, oldestMs: performance.now() - oldest }
}
