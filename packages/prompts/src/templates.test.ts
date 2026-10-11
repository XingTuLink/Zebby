import { describe, expect, test } from 'bun:test'
import { DISCUSSION_TEMPLATES, DISCUSSION_TEMPLATE_IDS } from './templates.js'

describe('讨论模板角色卡', () => {
  test('四套模板齐全：每套≥2 个固定角色，本本为可选记录位', () => {
    expect([...DISCUSSION_TEMPLATE_IDS]).toEqual([
      'debate',
      'compare',
      'code_review',
      'red_team',
    ])
    for (const id of DISCUSSION_TEMPLATE_IDS) {
      const spec = DISCUSSION_TEMPLATES[id]
      expect(spec.id).toBe(id)
      expect(spec.roles.length).toBeGreaterThanOrEqual(2)
      expect(spec.optionalRoles.map((r) => r.role)).toContain('benben')
    }
  })

  test('角色卡均为英文主稿并锁定简体中文输出，长度可入 personality 字段', () => {
    for (const spec of Object.values(DISCUSSION_TEMPLATES)) {
      for (const role of [...spec.roles, ...spec.optionalRoles]) {
        expect(role.card).toContain('Default: Simplified Chinese')
        expect(role.personaName.length).toBeGreaterThan(0)
        expect(role.card.length).toBeLessThanOrEqual(4000)
      }
    }
  })

  test('每套模板槽位 key 与分身名唯一', () => {
    for (const spec of Object.values(DISCUSSION_TEMPLATES)) {
      const keys = [...spec.roles, ...spec.optionalRoles].map((r) => r.key)
      expect(new Set(keys).size).toBe(keys.length)
      const names = [...spec.roles].map((r) => r.personaName)
      expect(new Set(names).size).toBe(names.length)
    }
  })

  test('辩论为正反方固定立场；方案对比/红队为双同名角色', () => {
    expect(DISCUSSION_TEMPLATES.debate.roles.map((r) => r.role)).toEqual(['pro', 'con'])
    expect(DISCUSSION_TEMPLATES.compare.roles.map((r) => r.role)).toEqual([
      'diandian',
      'diandian',
    ])
    expect(DISCUSSION_TEMPLATES.red_team.roles.map((r) => r.role)).toEqual(['cici', 'cici'])
    expect(DISCUSSION_TEMPLATES.compare.roles.map((r) => r.series)).toEqual(['a', 'b'])
  })
})
