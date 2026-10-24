import {
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
  SKILL_REQUIRE_MAX,
  SKILL_REQUIRES_MAX,
} from '@zebby/shared'

export interface ParsedSkillMarkdown {
  name: string
  description: string
  body: string
  /** 依赖的 MCP 工具，格式 server/tool */
  requires: string[]
}

const FRONTMATTER_EDGE = /^---\s*$/

/** 去掉包裹的成对引号，保留正文 */
function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '"' || first === "'") && first === last) return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/** 收集块标量（| 或 >）后续的缩进行，去掉公共缩进与首尾空行 */
function collectBlock(
  lines: string[],
  start: number,
  end: number,
): { text: string; next: number } {
  const block: string[] = []
  let i = start
  while (i < end) {
    const line = lines[i]!
    if (line.trim() !== '' && !/^\s/.test(line)) break
    block.push(line)
    i += 1
  }
  const nonEmpty = block.filter((line) => line.trim() !== '')
  const indent =
    nonEmpty.length > 0
      ? Math.min(...nonEmpty.map((line) => line.length - line.trimStart().length))
      : 0
  const text = block
    .map((line) => line.slice(Math.min(indent, line.length - line.trimStart().length)))
    .join('\n')
    .trim()
  return { text, next: i }
}

interface Frontmatter {
  name: string
  description: string
  shortDescription: string
  requires: string[]
  bodyStart: number
}

/**
 * 归一化依赖声明：去引号与空项、按出现顺序去重、截断到上限。
 * 只接受 server/tool 形式，其余写法原样保留，交给授权比对判为未绑定。
 */
function normalizeRequires(items: string[]): string[] {
  const result: string[] = []
  for (const raw of items) {
    const item = unquote(raw).slice(0, SKILL_REQUIRE_MAX)
    if (!item || result.includes(item)) continue
    result.push(item)
    if (result.length >= SKILL_REQUIRES_MAX) break
  }
  return result
}

/** 读取 requires：支持内联数组、单个标量和缩进列表三种写法 */
function readRequires(lines: string[], value: string, start: number, end: number): {
  requires: string[]
  next: number
} {
  const trimmed = value.trim()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return {
      requires: normalizeRequires(trimmed.slice(1, -1).split(',')),
      next: start,
    }
  }
  const items: string[] = []
  if (trimmed) items.push(trimmed)
  let i = start
  while (i < end) {
    const match = /^\s*-\s+(.+?)\s*$/.exec(lines[i]!)
    if (!match) break
    items.push(match[1]!)
    i += 1
  }
  return { requires: normalizeRequires(items), next: i }
}

/**
 * 读取开头的 YAML frontmatter，只关心 name / description / metadata.short-description / requires；
 * 未闭合时视为没有 frontmatter，整篇按正文处理。
 */
function readFrontmatter(lines: string[]): Frontmatter {
  const empty: Frontmatter = {
    name: '',
    description: '',
    shortDescription: '',
    requires: [],
    bodyStart: 0,
  }
  if (!FRONTMATTER_EDGE.test(lines[0] ?? '')) return empty
  const end = lines.findIndex((line, index) => index > 0 && FRONTMATTER_EDGE.test(line))
  if (end < 0) return empty

  let name = ''
  let description = ''
  let shortDescription = ''
  let requires: string[] = []
  let section = ''
  let i = 1
  while (i < end) {
    const raw = lines[i]!
    const top = /^([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(raw)
    if (top && !/^\s/.test(raw)) {
      const key = top[1]!
      let value = top[2] ?? ''
      section = key
      i += 1
      if (key === 'requires') {
        const parsed = readRequires(lines, value, i, end)
        requires = parsed.requires
        i = parsed.next
        continue
      }
      if (/^[|>][+-]?$/.test(value)) {
        const block = collectBlock(lines, i, end)
        // 「>」按 YAML 规则把换行折成空格，「|」保留换行
        value = value.startsWith('>')
          ? block.text.split('\n').map((line) => line.trim()).filter(Boolean).join(' ')
          : block.text
        i = block.next
      } else if (key === 'name' || key === 'description') {
        // 普通标量允许缩进续行，按空格拼接
        const extra: string[] = []
        while (i < end && /^\s+\S/.test(lines[i]!)) {
          extra.push(lines[i]!.trim())
          i += 1
        }
        if (extra.length > 0) value = [value, ...extra].join(' ')
      }
      const text = unquote(value)
      if (key === 'name') name = text
      else if (key === 'description') description = text
      continue
    }
    if (section === 'metadata') {
      const nested = /^\s+short[-_]description:\s*(.*?)\s*$/.exec(raw)
      if (nested) shortDescription = unquote(nested[1] ?? '')
    }
    i += 1
  }
  return { name, description, shortDescription, requires, bodyStart: end + 1 }
}

/** 正文里首个一级标题 */
function firstHeading(body: string): string {
  const match = /^#\s+(.+)$/m.exec(body)
  return match ? match[1]!.trim() : ''
}

/** 摘要缺省值：首个非标题、非空的段落行 */
function firstParagraph(body: string): string {
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    return line.replace(/^[-*+]\s+/, '')
  }
  return ''
}

/** 截断到上限，超出时用省略号收尾 */
function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

/** 正文开头的 H1 与技能名重复时去掉，避免注入后标题重复 */
function stripLeadingHeading(body: string, name: string): string {
  const lines = body.split('\n')
  let index = 0
  while (index < lines.length && lines[index]!.trim() === '') index += 1
  const heading = /^#\s+(.+)$/.exec(lines[index]?.trim() ?? '')
  if (!heading) return body
  if (heading[1]!.trim().toLowerCase() !== name.trim().toLowerCase()) return body
  return lines
    .slice(index + 1)
    .join('\n')
    .trim()
}

/**
 * 解析 SKILL.md 风格的 Markdown：
 * 名字取 frontmatter.name → 正文首个 H1 → 文件名；摘要取 metadata.short-description
 * → frontmatter.description → 正文首段；两者都截断到与手工创建一致的长度上限。
 */
export function parseSkillMarkdown(input: { fileName?: string; content: string }): ParsedSkillMarkdown {
  const normalized = input.content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const front = readFrontmatter(lines)
  const rawBody = lines.slice(front.bodyStart).join('\n').trim()

  const heading = firstHeading(rawBody)
  const fileStem = (input.fileName ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.md$/i, '')
    .trim()

  const name = front.name || heading || fileStem
  const description =
    front.shortDescription || front.description || firstParagraph(rawBody)

  return {
    name: clip(name, SKILL_NAME_MAX),
    description: clip(description, SKILL_DESCRIPTION_MAX),
    body: stripLeadingHeading(rawBody, name),
    requires: front.requires,
  }
}
