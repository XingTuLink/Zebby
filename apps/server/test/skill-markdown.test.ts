import { describe, expect, test } from 'bun:test'
import { parseSkillMarkdown } from '../src/domain/skill-markdown.js'

describe('SKILL.md 解析', () => {
  test('frontmatter 取 name/description，正文去掉 frontmatter 与重复的一级标题', () => {
    const md = [
      '---',
      'name: security-review',
      "description: '以攻击者视角检查'",
      '---',
      '',
      '# security-review',
      '',
      '先查权限边界。',
    ].join('\n')
    const parsed = parseSkillMarkdown({ fileName: 'whatever.md', content: md })
    expect(parsed.name).toBe('security-review')
    expect(parsed.description).toBe('以攻击者视角检查')
    expect(parsed.body).toBe('先查权限边界。')
  })

  test('requires 支持缩进列表与内联数组，去重后按出现顺序保留', () => {
    const block = parseSkillMarkdown({
      fileName: 'a.md',
      content: [
        '---',
        'name: 检索',
        'requires:',
        '  - github/search_repo',
        '  - files/read_file',
        '  - github/search_repo',
        '---',
        '正文。',
      ].join('\n'),
    })
    expect(block.requires).toEqual(['github/search_repo', 'files/read_file'])

    const inline = parseSkillMarkdown({
      fileName: 'b.md',
      content: ['---', 'name: 检索', 'requires: [github/search_repo, files/read_file]', '---', '正文。'].join(
        '\n',
      ),
    })
    expect(inline.requires).toEqual(['github/search_repo', 'files/read_file'])
  })

  test('缺 frontmatter 时用一级标题命名，摘要取首段', () => {
    const parsed = parseSkillMarkdown({
      fileName: '成本核算.md',
      content: '# 成本核算\n\n算清每一笔开销。\n\n- 细节',
    })
    expect(parsed.name).toBe('成本核算')
    expect(parsed.description).toBe('算清每一笔开销。')
    expect(parsed.body).toBe('算清每一笔开销。\n\n- 细节')
  })

  test('没有标题时退回文件名，兼容 CRLF 与 BOM', () => {
    const parsed = parseSkillMarkdown({
      fileName: '资料\\评审要点.md',
      content: '\uFEFF第一行说明。\r\n\r\n正文。',
    })
    expect(parsed.name).toBe('评审要点')
    expect(parsed.description).toBe('第一行说明。')
    expect(parsed.body).toBe('第一行说明。\n\n正文。')
  })

  test('metadata.short-description 优先，块标量描述可解析', () => {
    const md = [
      '---',
      'name: 长篇技能',
      'description: >',
      '  这是一段',
      '  跨行描述。',
      'metadata:',
      '  short-description: 一句话说明',
      '---',
      '正文开始。',
    ].join('\n')
    const parsed = parseSkillMarkdown({ fileName: 'x.md', content: md })
    expect(parsed.description).toBe('一句话说明')
  })

  test('跨行描述折成一行：折叠块与普通标量续行都支持', () => {
    const folded = parseSkillMarkdown({
      fileName: 'a.md',
      content: '---\nname: n\ndescription: >\n  第一行\n  第二行\n---\n正文',
    })
    expect(folded.description).toBe('第一行 第二行')

    const plain = parseSkillMarkdown({
      fileName: 'b.md',
      content: '---\nname: n\ndescription: 第一行\n  第二行\n---\n正文',
    })
    expect(plain.description).toBe('第一行 第二行')
  })

  test('名字与摘要超长时截断到与手工创建一致的上限', () => {
    const parsed = parseSkillMarkdown({
      fileName: 'x.md',
      content: `---\nname: ${'名'.repeat(80)}\ndescription: ${'述'.repeat(300)}\n---\n正文`,
    })
    expect(parsed.name.length).toBe(60)
    expect(parsed.description.length).toBe(200)
  })

  test('frontmatter 未闭合时整篇按正文处理，不吞内容', () => {
    const parsed = parseSkillMarkdown({
      fileName: 'broken.md',
      content: '---\nname: 未闭合\n\n正文仍然保留。',
    })
    expect(parsed.name).toBe('broken')
    expect(parsed.body).toContain('正文仍然保留。')
  })
})
