import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from './ui.js'
import { reportComponentError } from '../lib/web-log.js'

interface Props {
  children: ReactNode
}

interface State {
  failed: boolean
}

/**
 * 组件树兜底：任何未捕获的渲染错误都换成可读的故障页，
 * 同时把错误信息、堆栈与组件栈交给 web.log，避免整页白屏后什么线索都没有。
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    reportComponentError(error, info.componentStack ?? undefined)
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return <CrashFallback onRetry={() => this.setState({ failed: false })} />
    }
    return this.props.children
  }
}

function CrashFallback({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
      <div className="text-[15px] font-medium text-content">{t('crash.title')}</div>
      <div className="max-w-md text-[13px] leading-relaxed text-secondary">{t('crash.hint')}</div>
      <Button onClick={onRetry}>{t('crash.retry')}</Button>
    </div>
  )
}
