import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Card } from './ui.js'

/** 未登录场景（首启/登录/受邀进场）共用的居中单卡布局 */
export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle: string
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-screen items-center justify-center bg-page px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <div className="text-[22px] font-semibold tracking-tight">{t('app.name')}</div>
          <div className="mt-1 text-[13px] text-tertiary">{t('app.tagline')}</div>
        </div>
        <Card className="p-6">
          <h1 className="text-[17px]">{title}</h1>
          <p className="mt-1 text-[13px] text-secondary">{subtitle}</p>
          {children ? <div className="mt-5">{children}</div> : null}
        </Card>
      </div>
    </div>
  )
}
