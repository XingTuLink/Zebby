import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { cn } from './ui.js'

/** 开发方站点：署名点击后新开页签跳转 */
export const COMPANY_URL = 'https://zsoftym.com/'

/** 开发方署名标记（未登录页与登录后侧栏底部共用） */
export function CompanyMark({ className }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <a
      href={COMPANY_URL}
      target="_blank"
      rel="noreferrer"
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
