/**
 * 复制文本到剪贴板：优先异步剪贴板 API（要求安全上下文），
 * 不可用或被浏览器拒绝时降级为临时 textarea + execCommand。
 * 返回是否复制成功。
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      // 移出视口避免闪动，同时保持可聚焦以支持选中
      ta.style.position = 'fixed'
      ta.style.top = '-9999px'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    } catch {
      return false
    }
  }
}
