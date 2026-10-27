import { isTauriRuntime } from './tauri.js'

/**
 * 在系统默认浏览器里打开外链。
 *
 * - Tauri：`shell.open`（WebView2 自己开新窗口不行，会变成壳内新窗口或被直接丢弃）
 * - 浏览器：`window.open` 兜底
 *
 * 这里做了同一 URL 的单飞（single-flight）去重：IPC 往返 + 拉起浏览器有几百毫秒延迟，
 * 用户「点一下没反应又点一下」时很容易开出两个标签页，去重窗口内只认第一次。
 */
let openingUrl: string | null = null
let openingTimer: number | null = null

export async function openExternal(url: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return true
  }

  if (openingUrl === url) return true
  openingUrl = url
  if (openingTimer !== null) window.clearTimeout(openingTimer)
  openingTimer = window.setTimeout(() => {
    openingUrl = null
    openingTimer = null
  }, 1000)

  try {
    const { open } = await import('@tauri-apps/plugin-shell')
    await open(url)
    return true
  } catch (err) {
    // 不要静默吞掉：IPC 被 ACL 拒绝时（capability 缺 remote 上下文）这里就是唯一线索
    console.error('[tauri] shell.open failed', err)
    return false
  }
}
