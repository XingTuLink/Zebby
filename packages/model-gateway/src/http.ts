/** 拼接端点：去掉 baseUrl 尾部斜杠，path 必须以 / 开头 */
export function joinUrl(baseUrl: string, path: string): string {
  return baseUrl.replace(/\/+$/, '') + path
}

export interface AbortHub {
  readonly signal: AbortSignal
  /** 最近一次中止是否由本端超时计时器触发（用于区分超时与用户中止） */
  isTimedOut(): boolean
  /** 调用方主动中止（而非超时） */
  abortedByCaller(): boolean
  /** 启动/重置连接阶段超时（响应头到达前） */
  armConnect(ms: number): void
  /** 启动/重置流内空闲超时（两个数据帧之间） */
  armIdle(ms: number): void
  /** 清除计时器并解绑外部信号 */
  clear(): void
}

/**
 * 把外部 AbortSignal 与本端超时合成一个信号：
 * 外部 abort 立即透传；计时器触发则带 timedOut 标记 abort。
 */
export function createAbortHub(external: AbortSignal): AbortHub {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  let timedOut = false

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const onExternalAbort = () => controller.abort()
  if (external.aborted) {
    controller.abort()
  } else {
    external.addEventListener('abort', onExternalAbort, { once: true })
  }

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    abortedByCaller: () => external.aborted && !timedOut,
    armConnect(ms: number) {
      clearTimer()
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, ms)
    },
    armIdle(ms: number) {
      clearTimer()
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, ms)
    },
    clear() {
      clearTimer()
      external.removeEventListener('abort', onExternalAbort)
    },
  }
}

export const DEFAULT_CONNECT_TIMEOUT_MS = 15_000
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000
