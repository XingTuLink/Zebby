import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import logoMark from '../assets/logo/logo-mark.png'
import { CompanyMark } from './CompanyMark.js'
import { Card } from './ui.js'

/** 未登录场景（首启/登录/受邀进场）共用的居中单卡布局 */
export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle?: string
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-screen items-center justify-center bg-page px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <img
            src={logoMark}
            alt=""
            width={64}
            height={64}
            className="h-16 w-16 rounded-card bg-surface object-cover shadow-card"
          />
          <div>
            <div className="text-[22px] font-semibold tracking-tight">{t('app.name')}</div>
            <div className="mt-1 text-[13px] text-tertiary">{t('app.tagline')}</div>
          </div>
        </div>
        <Card className="p-6">
          <h1 className="text-[17px]">{title}</h1>
          {subtitle ? (
            <p className="mt-1 text-[13px] text-secondary">{subtitle}</p>
          ) : null}
          {children ? <div className="mt-5">{children}</div> : null}
        </Card>
        <div className="mt-5 text-center">
          <CompanyMark />
        </div>
      </div>
    </div>
  )
}
