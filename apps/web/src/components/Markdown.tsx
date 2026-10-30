import { useEffect, isValidElement, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { MessageStatus } from '@zebby/shared'
import 'katex/dist/katex.min.css'
import { openExternal } from '../lib/external.js'
import { isTauriRuntime } from '../lib/tauri.js'
import { ChartBlock } from './richtext/ChartBlock.js'
import { CodeBlock } from './richtext/CodeBlock.js'
import { HtmlBlock } from './richtext/HtmlBlock.js'
import { MermaidBlock } from './richtext/MermaidBlock.js'

/**
 * KaTeX 体积大，按需加载：只有正文出现 `$` 时才把 rehype 插件拉进来。
 * 加载完成前正文按普通 Markdown 渲染，公式在终态一次性成型。
 */
let katexPlugin: typeof import('rehype-katex').default | null = null
let katexLoading: Promise<void> | null = null

function loadKatex(): Promise<void> {
  if (!katexLoading) {
    katexLoading = import('rehype-katex')
      .then((module) => {
        katexPlugin = module.default
      })
      .catch(() => {
        katexLoading = null
      })
  }
  return katexLoading
}

/**
 * 消息正文的 Markdown 渲染。
 * react-markdown 只映射为 React 元素、不注入原始 HTML，天然免疫 Markdown 内嵌 XSS。
 * 流式增量文本可直接反复传入。
 *
 * `onCite` 存在时把正文里的 `[n]` 变成可点击角标：
 * 跳转到本轮证据卡的第 n 条片段（证据卡来自房间工作区检索）。
 * `status` 非 done 时围栏统一按纯文本代码块渲染，避免流式中途反复重排。
 */
export function Markdown({
  text,
  onCite,
  status = 'done',
}: {
  text: string
  onCite?: (index: number) => void
  status?: MessageStatus
}) {
  const [katexReady, setKatexReady] = useState(() => katexPlugin !== null)
  const hasMath = text.includes('$')
  // 角标回调走 ref：父级每次渲染都会传新函数，但组件身份不能因此变化
  const onCiteRef = useRef(onCite)
  onCiteRef.current = onCite
  const hasCite = Boolean(onCite)

  // 正文出现 $ 就预加载 KaTeX，等消息终态再真正解析公式
  useEffect(() => {
    if (katexReady || !hasMath) return
    let cancelled = false
    void loadKatex().then(() => {
      if (!cancelled) setKatexReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [hasMath, katexReady])

  const prepared = hasCite ? linkCitations(text) : text
  const plain = status !== 'done'
  const richBlocks = useMemo(() => (plain ? null : selectRichBlocks(text)), [plain, text])
  const mathOn = !plain && katexReady && hasMath && katexPlugin !== null
  // 组件映射必须稳定引用：身份一变，react-markdown 会把它当作新元素类型，
  // 导致 Mermaid/Chart iframe 子树被卸载重挂，表现为图表反复闪烁重绘
  const components = useMemo(
    () => ({
      a: hasCite
        ? (props: ComponentPropsWithoutRef<'a'>) => (
            <CiteAnchor {...props} onCite={(index) => onCiteRef.current?.(index)} />
          )
        : Anchor,
      pre: (props: ComponentPropsWithoutRef<'pre'>) => (
        <Pre {...props} plain={plain} richBlocks={richBlocks} />
      ),
    }),
    [hasCite, plain, richBlocks],
  )
  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={mathOn ? [remarkGfm, remarkMath] : [remarkGfm]}
        rehypePlugins={mathOn && katexPlugin ? [katexPlugin] : []}
        components={components}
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

/** 所有链接新窗口打开，并阻断 window.opener 与 referrer 泄漏；
 *  Tauri 壳内外部链接用 shell.open 打开（webview 默认拦截外部导航） */
function Anchor({ children, ...rest }: ComponentPropsWithoutRef<'a'>) {
  const isExternal =
    typeof rest.href === 'string' &&
    /^https?:\/\//i.test(rest.href)
  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isTauriRuntime() || !isExternal) return
    e.preventDefault()
    void openExternal(rest.href as string)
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

/** 可升级为图形渲染的围栏语言：流式期间仍走纯代码块 */
const MERMAID_LANGS = new Set(['mermaid', 'mmd'])
/** 可直接内嵌预览的 HTML 围栏 */
const HTML_LANGS = new Set(['html', 'htm'])

/** 单条消息里可升级为图形的富块上限：超出部分保留源码，避免一屏挂满重型组件 */
const RICH_BLOCKS_MAX = 20

function richKey(lang: string, code: string): string {
  // mdast 会吃掉围栏末尾的换行，扫描时同样去掉，保证两边键一致
  return `${lang}\u0000${code.replace(/\r?\n$/, '')}`
}

/** 按围栏扫描，最多放行 20 种富块内容（mermaid / chart / html），超出保留源码 */
function selectRichBlocks(text: string): Set<string> {
  const allowed = new Set<string>()
  const fences = /```([^\s`]+)[^\n]*\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = fences.exec(text)) !== null) {
    const lang = (match[1] ?? '').toLowerCase()
    if (!MERMAID_LANGS.has(lang) && !HTML_LANGS.has(lang) && lang !== 'chart') continue
    const key = richKey(lang, match[2] ?? '')
    // 同内容重复出现不再占额度：渲染结果按内容哈希复用
    if (allowed.has(key) || allowed.size < RICH_BLOCKS_MAX) allowed.add(key)
  }
  return allowed
}

function Pre({
  children,
  plain,
  richBlocks,
}: {
  children?: ReactNode
  plain?: boolean
  richBlocks?: Set<string> | null
}) {
  const className =
    (children as { props?: { className?: string } } | undefined)?.props?.className ?? ''
  if (HIDDEN_BLOCK_RE.test(className)) return null
  const lang = /language-([^\s]+)/.exec(className)?.[1]
  const code = codeText(children)
  if (!plain && lang && richBlocks) {
    const normalized = lang.toLowerCase()
    if (richBlocks.has(richKey(normalized, code))) {
      if (MERMAID_LANGS.has(normalized)) return <MermaidBlock code={code} />
      if (normalized === 'chart') return <ChartBlock code={code} />
      if (HTML_LANGS.has(normalized)) return <HtmlBlock code={code} />
    }
  }
  return <CodeBlock code={code} language={lang} plain={plain} />
}

/** 从 react-markdown 的 `<pre><code>` 子树取出纯文本（围栏原文） */
function codeText(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(codeText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return codeText(node.props.children)
  return ''
}
