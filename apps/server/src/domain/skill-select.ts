import type { SkillRow } from '@zebby/db'

export interface SkillSelection {
  /** 整块注入全文：常驻技能 + 命中当前话题的技能 */
  expanded: SkillRow[]
  /** 只注入名称与描述：让模型知道能力存在，需要时再展开 */
  collapsed: SkillRow[]
}

/** 英文按整词、中文按二元字组切分，用作话题命中判定的词项 */
function termsOf(text: string): string[] {
  const lower = text.toLowerCase()
  const terms = new Set<string>()
  for (const word of lower.match(/[a-z0-9]{2,}/g) ?? []) terms.add(word)
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i < run.length - 1; i += 1) terms.add(run.slice(i, i + 2))
  }
  return [...terms]
}

/** 技能名称或描述里任一术语出现在话题文本中即视为命中 */
function matchesQuery(skill: SkillRow, query: string): boolean {
  if (query.trim().length === 0) return false
  const haystack = query.toLowerCase()
  return termsOf(`${skill.name}\n${skill.description}`).some((term) => haystack.includes(term))
}

/**
 * 技能注入筛选：常驻技能始终展开；其余技能按当前话题匹配结果展开，
 * 未命中的只保留索引条目，避免把整个技能库塞进上下文。
 */
export function selectSkills(rows: SkillRow[], query: string): SkillSelection {
  const expanded: SkillRow[] = []
  const collapsed: SkillRow[] = []
  for (const row of rows) {
    if (row.alwaysInject || matchesQuery(row, query)) expanded.push(row)
    else collapsed.push(row)
  }
  return { expanded, collapsed }
}
