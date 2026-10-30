import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useIsDarkMode } from '../../lib/theme.js'
import { CodeBlock } from './CodeBlock.js'
import { enqueueMermaidRender, hashText, mermaidCache, mermaidCacheKey } from './mermaid-cache.js'

/** 渲染 id 必须全局唯一：mermaid 会把临时节点挂进 document */
let renderSeq = 0

/**
 * Mermaid 围栏：进入视口后动态加载 mermaid，严格模式渲染为 SVG。
 * 失败一律回退代码块并给一行提示，绝不吞掉原文。
 */
export function MermaidBlock({ code }: { code: string }) {
  const { t } = useTranslation()
  const isDark = useIsDarkMode()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) return
    const key = mermaidCacheKey(code, isDark)
    const cached = mermaidCache.get(key)
    if (cached) {
      setSvg(cached)
      setFailed(false)
      return
    }
    let cancelled = false
    const id = `zebby-mmd-${hashText(key)}-${renderSeq++}`
    void enqueueMermaidRender(async () => {
      const mermaid = (await import('mermaid')).default
      mermaid.initialize({
        startOnLoad: false,
        // 严格模式：不执行标签里的脚本，也不响应 click 跳转
        securityLevel: 'strict',
        theme: isDark ? 'dark' : 'default',
        fontFamily: 'inherit',
      })
      return mermaid.render(id, code)
    })
      .then((result) => {
        if (cancelled) return
        mermaidCache.set(key, result.svg)
        setSvg(result.svg)
        setFailed(false)
      })
      .catch(() => {
        if (!cancelled) {
          setSvg(null)
          setFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [visible, code, isDark])

  if (failed) {
    return (
      <div className="my-2">
        <CodeBlock code={code} language="mermaid" />
        <div className="text-[11px] text-danger">{t('richText.mermaidFailed')}</div>
      </div>
    )
  }

  return (
    <div
      ref={hostRef}
      className="my-2 overflow-x-auto rounded-card border border-line bg-surface p-2"
      style={{ minHeight: svg ? undefined : 120 }}
    >
      {svg ? (
        <div
          className="flex justify-center [&_svg]:max-w-full"
          // mermaid 严格模式已清洗脚本与事件；SVG 只能以字符串注入
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="flex h-[120px] items-center justify-center text-[11px] text-tertiary">
          {t('common.loading')}
        </div>
      )}
    </div>
  )
}
