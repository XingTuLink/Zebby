import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Code2, Maximize2 } from 'lucide-react'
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
  /** 放大预览是否打开：按视口宽度重绘同一份 SVG，避免贴内图形过小 */
  const [zoomOpen, setZoomOpen] = useState(false)
  /** 贴内切换为 Mermaid 源码 */
  const [showSource, setShowSource] = useState(false)
  /** 放大视图的缩放倍数：1 为铺满弹层宽度，超出部分横向滚动 */
  const [zoom, setZoom] = useState(1)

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

  // Esc 关闭放大预览
  useEffect(() => {
    if (!zoomOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [zoomOpen])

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
      className="my-2 overflow-hidden rounded-card border border-line bg-surface"
      style={{ minHeight: svg || showSource ? undefined : 120 }}
    >
      {showSource ? (
        <div className="relative p-2">
          <button
            type="button"
            onClick={() => setShowSource(false)}
            className="absolute right-2 top-2 z-10 rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-tertiary transition-colors hover:text-accent"
          >
            {t('richText.viewDiagram')}
          </button>
          <CodeBlock code={code} language="mermaid" />
        </div>
      ) : svg ? (
        <div className="relative p-2">
          <button
            type="button"
            title={t('richText.fullscreen')}
            className="block w-full cursor-zoom-in overflow-x-auto text-left"
            onClick={() => {
              setZoom(1)
              setZoomOpen(true)
            }}
          >
            <div
              className="flex justify-center [&_svg]:max-w-full"
              // mermaid 严格模式已清洗脚本与事件；SVG 只能以字符串注入
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </button>
          <div className="absolute right-3 top-3 flex gap-1">
            <button
              type="button"
              title={t('richText.viewSource')}
              aria-label={t('richText.viewSource')}
              onClick={() => setShowSource(true)}
              className="rounded border border-line bg-surface/90 p-1 text-tertiary transition-colors hover:text-accent"
            >
              <Code2 size={14} />
            </button>
            <button
              type="button"
              title={t('richText.fullscreen')}
              aria-label={t('richText.fullscreen')}
              onClick={() => {
                setZoom(1)
                setZoomOpen(true)
              }}
              className="rounded border border-line bg-surface/90 p-1 text-tertiary transition-colors hover:text-accent"
            >
              <Maximize2 size={14} />
            </button>
          </div>
        </div>
      ) : (
        <div className="flex h-[120px] items-center justify-center text-[11px] text-tertiary">
          {t('common.loading')}
        </div>
      )}
      {zoomOpen && svg
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
              onClick={() => setZoomOpen(false)}
            >
              <div
                className="flex w-[92vw] max-w-[1400px] flex-col overflow-hidden rounded-[16px] bg-surface shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="max-h-[72vh] overflow-auto p-5">
                  <div
                    className="[&_svg]:block! [&_svg]:h-auto! [&_svg]:w-full! [&_svg]:max-w-none!"
                    style={{ width: `${zoom * 100}%` }}
                    dangerouslySetInnerHTML={{ __html: svg }}
                  />
                </div>
                <div className="flex items-center gap-3 border-t border-line px-4 py-2.5">
                  <span className="shrink-0 text-[11px] text-tertiary">{t('richText.zoom')}</span>
                  <input
                    type="range"
                    min={0.5}
                    max={4}
                    step={0.1}
                    value={zoom}
                    aria-label={t('richText.zoom')}
                    onChange={(e) => setZoom(Number(e.target.value))}
                    className="h-1 flex-1 cursor-pointer accent-accent"
                  />
                  <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-tertiary">
                    {Math.round(zoom * 100)}%
                  </span>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
