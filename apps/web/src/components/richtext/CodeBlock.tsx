import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import CodeMirror from '@uiw/react-codemirror'
import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react'
import { copyText } from '../../lib/clipboard.js'
import { useIsDarkMode } from '../../lib/theme.js'
import { extensionsForLang, fenceLangLabel } from './code-lang.js'

/** 超过这个高度先折叠，避免一条消息占满屏 */
const COLLAPSE_HEIGHT = 360
/** 行数/字节超过上限不挂编辑器，直接纯文本（避免长代码拖死渲染） */
const MAX_HIGHLIGHT_LINES = 400
const MAX_HIGHLIGHT_BYTES = 1024 * 1024

/**
 * 代码块：语言标签 + 复制 + 超长折叠，进入视口后才挂只读 CodeMirror。
 * `plain=true`（流式期间或超出上限）不挂编辑器，仅高亮缺失、其余能力保留。
 */
export function CodeBlock({
  code,
  language,
  plain = false,
}: {
  code: string
  language?: string
  plain?: boolean
}) {
  const { t } = useTranslation()
  const isDark = useIsDarkMode()
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)

  const tooLarge =
    code.length > MAX_HIGHLIGHT_BYTES || code.split('\n').length > MAX_HIGHLIGHT_LINES
  const editable = !plain && !tooLarge
  const [mounted, setMounted] = useState(editable)

  // 只读编辑器按需挂载：进入视口（含 200px 提前量）才实例化
  useEffect(() => {
    if (!editable) {
      setMounted(false)
      return
    }
    const host = hostRef.current
    if (!host || typeof IntersectionObserver === 'undefined') {
      setMounted(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setMounted(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(host)
    return () => observer.disconnect()
  }, [editable])

  // 高度超过阈值时提供展开/收起；内容变化后重新量
  useEffect(() => {
    const inner = innerRef.current
    if (!inner) return
    const measure = () => setOverflowing(inner.offsetHeight > COLLAPSE_HEIGHT)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [mounted, code])

  async function handleCopy() {
    if (await copyText(code)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }
  }

  const label = fenceLangLabel(language)
  const clamped = overflowing && !expanded

  return (
    <div ref={hostRef} className="my-2 overflow-hidden rounded-card border border-line">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-muted px-2.5 py-1 text-[11px] text-tertiary">
        <span className="truncate font-mono">{label}</span>
        <div className="flex shrink-0 items-center gap-1">
          {overflowing ? (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="flex cursor-pointer items-center gap-0.5 rounded-tag px-1 py-0.5 transition-colors hover:bg-muted-block hover:text-secondary"
            >
              {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              {expanded ? t('rooms.collapseText') : t('rooms.expandText')}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex cursor-pointer items-center gap-0.5 rounded-tag px-1 py-0.5 transition-colors hover:bg-muted-block hover:text-secondary"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? t('rooms.copied') : t('rooms.copy')}
          </button>
        </div>
      </div>
      <div
        style={clamped ? { maxHeight: COLLAPSE_HEIGHT } : undefined}
        className={clamped ? 'relative overflow-hidden' : ''}
      >
        <div ref={innerRef}>
          {editable && mounted ? (
            <CodeMirror
              value={code}
              theme={isDark ? 'dark' : 'light'}
              extensions={extensionsForLang(language)}
              editable={false}
              basicSetup={{
                lineNumbers: true,
                foldGutter: false,
                highlightActiveLine: false,
                highlightActiveLineGutter: false,
                autocompletion: false,
                bracketMatching: false,
                closeBrackets: false,
                indentOnInput: false,
                highlightSelectionMatches: false,
                searchKeymap: false,
              }}
            />
          ) : (
            <pre className="!my-0">
              <code>{code}</code>
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}
