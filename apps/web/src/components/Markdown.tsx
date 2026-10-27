import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

/**
 * 消息正文的 Markdown 渲染。
 * react-markdown 只映射为 React 元素、不注入原始 HTML，天然免疫 Markdown 内嵌 XSS。
 * 流式增量文本可直接反复传入。
 *
 * `onCite` 存在时把正文里的 `[n]` 变成可点击角标：
 * 跳转到本轮证据卡的第 n 条片段（证据卡来自房间工作区检索）。
 */
export function Markdown({
  text,
  onCite,
}: {
  text: string
  onCite?: (index: number) => void
}) {
  const prepared = onCite ? linkCitations(text) : text
  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={
          onCite ? { a: (props) => <CiteAnchor {...props} onCite={onCite} />, pre: Pre } : { a: Anchor, pre: Pre }
        }
      >
        {prepared}
      </ReactMarkdown>
    </div>
  )
}

const CITE_HREF = /^#zebby-cite-(\d{1,2})$/

/** 把独立成组的 [n] 改写为内部链接；代码块不参与，数组下标（arr[1]）也被排除 */
function linkCitations(text: string): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((segment, index) => {
      if (index % 2 === 1) return segment
      return segment.replace(/(?<![A-Za-z0-9_])[[](\d{1,2})[\]]/g, '[[$1]](#zebby-cite-$1)')
    })
    .join('')
}

/** `[n]` 角标：点击跳到证据卡对应条目，不参与页面跳转 */
function CiteAnchor({
  href,
  children,
  onCite,
}: ComponentPropsWithoutRef<'a'> & { onCite: (index: number) => void }) {
  const matched = href ? CITE_HREF.exec(href) : null
  if (matched) {
    return (
      <button
        type="button"
        onClick={() => onCite(Number(matched[1]))}
        className="cursor-pointer rounded-tag border border-line bg-muted px-1 text-[11px] align-super leading-none text-accent transition-colors hover:border-accent/50 hover:bg-accent-soft"
        aria-label={`evidence ${matched[1]}`}
      >
        {children}
      </button>
    )
  }
  return <Anchor href={href}>{children}</Anchor>
}

/** 是否运行在 Tauri 桌面壳 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** Tauri 2 壳内用 shell plugin 打开系统浏览器；动态 import 避免 Vite web build 硬打包 */
async function tauriOpenInBrowser(url: string): Promise<void> {
  try {
    const { open } = await import('@tauri-apps/plugin-shell')
    await open(url)
  } catch (err) {
    console.warn('shell.open failed', err)
  }
}

/** 所有链接新窗口打开，并阻断 window.opener 与 referrer 泄漏；
 *  Tauri 壳内外部链接用 shell.open 打开（webview 默认拦截外部导航） */
function Anchor({ children, ...rest }: ComponentPropsWithoutRef<'a'>) {
  const isExternal =
    typeof rest.href === 'string' &&
    /^https?:\/\//i.test(rest.href)
  const handleClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isTauri() || !isExternal) return
    e.preventDefault()
    await tauriOpenInBrowser(rest.href as string)
  }
  return (
    <a target="_blank" rel="noreferrer noopener" onClick={handleClick} {...rest}>
      {children}
    </a>
  )
}

/**
 * 结构化协议块（引用 zebby-refs、会议职能 zebby-fac/board/draft、写作意图 zebby-write）
 * 不面向读者：流式期间模型逐字吐出时整块隐藏，终态由服务端剥离，避免 JSON 裸奔。
 * 容忍模型把连字符替换成 en/em dash 等 Unicode 短横的常见偏差。
 */
const HIDDEN_BLOCK_RE =
  /language-zebby[-\u2010-\u2015\u2212\uFF0D]?(?:refs|fac|board|draft|write)/

function Pre({ children }: { children?: ReactNode }) {
  const className =
    (children as { props?: { className?: string } } | undefined)?.props?.className ?? ''
  if (HIDDEN_BLOCK_RE.test(className)) return null
  return <pre>{children}</pre>
}
