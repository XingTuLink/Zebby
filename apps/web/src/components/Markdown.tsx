import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

/**
 * 消息正文的 Markdown 渲染。
 * react-markdown 只映射为 React 元素、不注入原始 HTML，天然免疫 Markdown 内嵌 XSS。
 * 流式增量文本可直接反复传入。
 */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="md-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: Anchor, pre: Pre }}>
        {text}
      </ReactMarkdown>
    </div>
  )
}

/** 所有链接新窗口打开，并阻断 window.opener 与 referrer 泄漏 */
function Anchor({ children, ...rest }: ComponentPropsWithoutRef<'a'>) {
  return (
    <a target="_blank" rel="noreferrer noopener" {...rest}>
      {children}
    </a>
  )
}

/**
 * 结构化协议块（引用 zebby-refs、会议职能 zebby-fac/board/draft）不面向读者：
 * 流式期间模型逐字吐出时整块隐藏，终态由服务端剥离，避免 JSON 裸奔。
 * 容忍模型把连字符替换成 en/em dash 等 Unicode 短横的常见偏差。
 */
const HIDDEN_BLOCK_RE =
  /language-zebby[-\u2010-\u2015\u2212\uFF0D]?(?:refs|fac|board|draft)/

function Pre({ children }: { children?: ReactNode }) {
  const className =
    (children as { props?: { className?: string } } | undefined)?.props?.className ?? ''
  if (HIDDEN_BLOCK_RE.test(className)) return null
  return <pre>{children}</pre>
}
