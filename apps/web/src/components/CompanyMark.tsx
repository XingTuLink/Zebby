import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { cn } from './ui.js'

/** 开发方站点：署名点击后新开页签跳转 */
export const COMPANY_URL = 'https://zsoftym.com/'

/** 是否运行在 Tauri 桌面壳（webview 环境） */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** Tauri 2 壳内用全局 __TAURI__.shell.open 打开系统浏览器；
 *  不做 Vite/Rollup 静态 import，避免 web 纯前端 build 找不到 tauri 依赖 */
async function tauriOpenInBrowser(url: string): Promise<boolean> {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> })
    .__TAURI_INTERNALS__
  if (!internals) return false
  try {
    // @ts-expect-error — __TAURI__ 是 Tauri 运行时注入的全局变量
    const shell = window.__TAURI__?.shell
    if (typeof shell?.open === 'function') {
      await shell.open(url)
      return true
    }
  } catch {
    /* ignore */
  }
  return false
}

/** 开发方署名标记（未登录页与登录后侧栏底部共用） */
export function CompanyMark({ className }: { className?: string }) {
  const { t } = useTranslation()

  const handleClick = async (e: React.MouseEvent) => {
    if (!isTauri()) return // 浏览器环境：<a target="_blank"> 正常工作
    e.preventDefault()
    await tauriOpenInBrowser(COMPANY_URL)
  }

  return (
    <a
      href={COMPANY_URL}
      target="_blank"
      rel="noreferrer"
      onClick={handleClick}
      className={cn(
        'inline-flex items-center gap-1 text-[11px] text-tertiary transition-colors hover:text-accent',
        className,
      )}
    >
      {t('app.company')}
      <ExternalLink size={11} strokeWidth={1.6} />
    </a>
  )
}
