import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { cn } from './ui.js'

/** 开发方站点：署名点击后新开页签跳转 */
export const COMPANY_URL = 'https://zsoftym.com/'

/** 是否运行在 Tauri 桌面壳（webview 环境） */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** Tauri 2 壳内用 shell plugin 打开系统浏览器；
 *  动态 import 避免 Vite 纯 web build 硬打包 tauri 依赖 */
async function tauriOpenInBrowser(url: string): Promise<boolean> {
  try {
    const { open } = await import('@tauri-apps/plugin-shell')
    await open(url)
    return true
  } catch {
    return false
  }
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
