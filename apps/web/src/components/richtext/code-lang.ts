import { markdown } from '@codemirror/lang-markdown'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { xml } from '@codemirror/lang-xml'
import { sql } from '@codemirror/lang-sql'
import { yaml } from '@codemirror/lang-yaml'

/** CodeMirror 语言扩展类型（由已有语言包推导，避免额外依赖 @codemirror/state） */
type LangExtension = ReturnType<typeof markdown>

/** 围栏语言别名 → 规范 id；`ts/tsx/js/jsx/sh/bash/zsh/py/yml/md` 都归一 */
const ALIASES: Record<string, string> = {
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  py: 'py',
  python: 'py',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  shell: 'sh',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  md: 'md',
  markdown: 'md',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  css: 'css',
  scss: 'css',
  less: 'css',
  xml: 'xml',
  svg: 'xml',
  sql: 'sql',
  text: 'text',
  txt: 'text',
  plaintext: 'text',
  plain: 'text',
}

/** 围栏信息串可能带附加标记（`ts title=foo`、`js {1,3}`），只取第一个词 */
function fenceToken(raw?: string | null): string {
  const token = (raw ?? '').trim().split(/[\s{]/)[0] ?? ''
  return token.toLowerCase()
}

/** 归一围栏语言；未知语言返回原词的小写形式（用于显示），空则返回 '' */
export function normalizeFenceLang(raw?: string | null): string {
  const token = fenceToken(raw)
  if (!token) return ''
  return ALIASES[token] ?? token
}

/** 头部条展示的语言名：未知语言仍显示原词，空围栏显示 text */
export function fenceLangLabel(raw?: string | null): string {
  return normalizeFenceLang(raw) || 'text'
}

/** 按规范语言 id 取 CodeMirror 扩展；未知返回空数组（走纯文本） */
export function extensionsForLang(lang?: string | null): LangExtension[] {
  switch (normalizeFenceLang(lang)) {
    case 'md':
      return [markdown()]
    case 'js':
      return [javascript({ jsx: true })]
    case 'jsx':
      return [javascript({ jsx: true })]
    case 'ts':
      return [javascript({ typescript: true })]
    case 'tsx':
      return [javascript({ typescript: true, jsx: true })]
    case 'json':
      return [json()]
    case 'html':
      return [html()]
    case 'css':
      return [css()]
    case 'xml':
      return [xml()]
    case 'sql':
      return [sql()]
    case 'yaml':
    case 'toml':
      return [yaml()]
    case 'py':
      return [python()]
    default:
      return []
  }
}

/** 按文件名取扩展名（小写，无扩展名返回空串） */
export function extOf(name: string): string {
  const index = name.lastIndexOf('.')
  return index < 0 ? '' : name.slice(index + 1).toLowerCase()
}

/** 工作区文件编辑器的语法扩展：按扩展名挑选 */
export function extensionsForFile(name: string): LangExtension[] {
  return extensionsForLang(extOf(name))
}
