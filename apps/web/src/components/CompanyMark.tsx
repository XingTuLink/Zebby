import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { cn } from './ui.js'
import { openExternal } from '../lib/external.js'
import { isTauriRuntime } from '../lib/tauri.js'

/** 开发方站点：署名点击后新开页签跳转 */
export const COMPANY_URL = 'https://zsoftym.com/'

/** 开发方署名标记（未登录页与登录后侧栏底部共用） */
export function CompanyMark({
  className,
  showUrl = false,
}: {
  className?: string
  /** 隐私说明等场景需要同时展示官网域名 */
  showUrl?: boolean
}) {
  const { t } = useTranslation()
  const cls = cn(
    'inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11px] text-tertiary transition-colors hover:text-accent',
    className,
  )
  const label = (
    <>
      {t('app.company')}
      {showUrl ? <span className="text-tertiary"> · zsoftym.com</span> : null}
      <ExternalLink size={11} strokeWidth={1.6} />
    </>
  )

  // 桌面壳里用 button 而不是 <a>：彻底没有默认跳转，只剩一次 shell.open，
  // 避免 <a target="_blank"> 的默认行为与 IPC 各自开一次浏览器
  if (isTauriRuntime()) {
    return (
      <button type="button" onClick={() => void openExternal(COMPANY_URL)} className={cls}>
        {label}
      </button>
    )
  }

  return (
    <a href={COMPANY_URL} target="_blank" rel="noreferrer" className={cls}>
      {label}
    </a>
  )
}
