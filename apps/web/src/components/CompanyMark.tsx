import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { FiGithub } from 'react-icons/fi'
import atomgitMark from '../assets/brand/atomgit.png'
import { cn } from './ui.js'
import { openExternal } from '../lib/external.js'
import { isTauriRuntime } from '../lib/tauri.js'

/** 开发方站点：署名点击后新开页签跳转 */
export const COMPANY_URL = 'https://zsoftym.com/'
/** 代码仓库：GitHub 为主，AtomGit 同步镜像 */
export const GITHUB_URL = 'https://github.com/XingTuLink/Zebby'
export const ATOMGIT_URL = 'https://atomgit.com/XingTuLink/Zebby'

/** 开发方署名标记（未登录页与登录后侧栏底部共用），右侧附代码仓库入口 */
export function CompanyMark({
  className,
  showUrl = false,
}: {
  className?: string
  /** 隐私说明等场景需要同时展示官网域名 */
  showUrl?: boolean
}) {
  const { t } = useTranslation()
  const textCls =
    'inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11px] text-tertiary transition-colors hover:text-accent'
  const label = (
    <>
      {t('app.company')}
      {showUrl ? <span className="text-tertiary"> · zsoftym.com</span> : null}
      <ExternalLink size={11} strokeWidth={1.6} />
    </>
  )

  // 桌面壳里用 button 而不是 <a>：彻底没有默认跳转，只剩一次 shell.open，
  // 避免 <a target="_blank"> 的默认行为与 IPC 各自开一次浏览器
  const company = isTauriRuntime() ? (
    <button type="button" onClick={() => void openExternal(COMPANY_URL)} className={textCls}>
      {label}
    </button>
  ) : (
    <a href={COMPANY_URL} target="_blank" rel="noreferrer" className={textCls}>
      {label}
    </a>
  )

  return (
    <div className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', className)}>
      {company}
      <span className="flex items-center gap-1.5">
        <RepoLink href={GITHUB_URL} label="GitHub">
          <FiGithub size={12} />
        </RepoLink>
        <RepoLink href={ATOMGIT_URL} label="AtomGit">
          <img src={atomgitMark} alt="" aria-hidden className="h-3 w-3" />
        </RepoLink>
      </span>
    </div>
  )
}

/** 仓库图标入口：桌面壳走 shell.open，浏览器直连新页签 */
function RepoLink({
  href,
  label,
  children,
}: {
  href: string
  label: string
  children: ReactNode
}) {
  const cls =
    'inline-flex items-center justify-center rounded-tag p-0.5 text-tertiary transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'
  if (isTauriRuntime()) {
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        onClick={() => void openExternal(href)}
        className={cls}
      >
        {children}
      </button>
    )
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" title={label} aria-label={label} className={cls}>
      {children}
    </a>
  )
}
