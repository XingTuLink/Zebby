import type { ComponentPropsWithoutRef } from 'react'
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
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: Anchor }}>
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
