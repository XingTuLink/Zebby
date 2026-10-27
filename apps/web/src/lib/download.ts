/**
 * 统一下载入口。
 *
 * - 桌面壳（Tauri）：fetch 取字节 → Rust `save_export` 弹**系统「另存为」**对话框 → 写盘，
 *   用户可以选任意目录（与 dsh / 豆包一致）。
 * - 浏览器：沿用 `<a download>`，交给浏览器自己的下载管理器。
 *
 * 为什么不走前端 `@tauri-apps/plugin-dialog` + `plugin-fs`：
 * fs 插件按作用域放行目录，用户一旦选到白名单外（比如 D:\ 某个临时目录）就报
 * `forbidden path`；写盘放在 Rust 侧则没有这个限制。
 */

import { isTauriRuntime } from './tauri.js'

/** 从 Content-Disposition 取服务端建议文件名（优先 RFC 5987 的 filename*） */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1].trim())
    } catch {
      /* 编码异常时退回 ASCII 名 */
    }
  }
  const ascii = /filename="?([^";]+)"?/i.exec(header)
  return ascii?.[1]?.trim() ?? null
}

/** 浏览器路径：临时 <a download>（在 Tauri 里也能用，但会静默落进系统「下载」文件夹） */
function browserDownload(url: string, filename?: string): void {
  const a = document.createElement('a')
  a.href = url
  if (filename) a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

/**
 * 超过这个体积就不走 IPC 传字节了：Tauri 的 invoke 参数是 JSON 序列化的，
 * 几十 MB 的字节数组会变成上百 MB 的字符串。此时退回浏览器式下载（落进「下载」文件夹）。
 */
const IPC_BYTE_LIMIT = 32 * 1024 * 1024

/**
 * 下载一个需要 cookie 鉴权的地址。
 * 返回 `false` 表示桌面端用户在保存对话框里点了取消；浏览器路径恒为 `true`。
 */
export async function downloadUrl(url: string, filename?: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    browserDownload(url, filename)
    return true
  }

  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) throw new Error(`download failed: ${res.status}`)

  const blob = await res.blob()
  const suggestedName =
    filename ?? filenameFromDisposition(res.headers.get('content-disposition')) ?? 'download'

  if (blob.size > IPC_BYTE_LIMIT) {
    // 大文件：交给 WebView2 默认下载（静默落盘到「下载」文件夹）
    browserDownload(url, suggestedName)
    return true
  }

  const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()))
  const { invoke } = await import('@tauri-apps/api/core')
  const saved = await invoke<string | null>('save_export', { suggestedName, bytes })
  return saved !== null
}
