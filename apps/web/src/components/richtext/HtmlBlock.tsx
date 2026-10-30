import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

/** 内嵌预览高度：按内容自动测高，限制在区间内，超出部分内部滚动 */
const MIN_HEIGHT = 160
const MAX_HEIGHT = 720
const DEFAULT_HEIGHT = 360

/** 页面高度回传标记：沙箱内是不透明源，只能靠 origin=null 的 message 传给父页 */
interface HeightMessage {
  __zebbyHtmlHeight?: unknown
}

/**
 * ```html 围栏：直接在气泡里预览生成的页面。
 * 用 sandbox iframe 隔离：脚本可运行但没有同源权限，碰不到会话数据与父页 DOM。
 */
export function HtmlBlock({ code }: { code: string }) {
  const { t } = useTranslation()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [height, setHeight] = useState(DEFAULT_HEIGHT)

  const srcDoc = useMemo(
    () =>
      `${code}\n<script>(function(){` +
      `function send(){try{parent.postMessage({__zebbyHtmlHeight:document.documentElement.scrollHeight},'*')}catch(e){}}` +
      `send();if(window.ResizeObserver){new ResizeObserver(send).observe(document.documentElement)}` +
      `window.addEventListener('load',send)})();</script>`,
    [code],
  )

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return
      const value = (event.data as HeightMessage | null)?.__zebbyHtmlHeight
      if (typeof value !== 'number' || !Number.isFinite(value)) return
      setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(value))))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  return (
    <div className="my-2 overflow-hidden rounded-card border border-line bg-surface">
      <div className="border-b border-line px-2.5 py-1 text-[11px] text-tertiary">
        {t('richText.htmlPreview')}
      </div>
      <iframe
        ref={frameRef}
        title={t('richText.htmlPreview')}
        srcDoc={srcDoc}
        sandbox="allow-scripts allow-forms allow-popups"
        className="block w-full border-0 bg-white"
        style={{ height }}
      />
    </div>
  )
}
