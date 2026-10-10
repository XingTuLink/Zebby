import { describe, expect, test } from 'bun:test'
import type { ChatMessage } from '@zebby/core'
import {
  STREAM_BUDGET_SLACK,
  budgetAlreadyExceeded,
  projectedBudgetHit,
  type BudgetSnapshot,
} from '../src/speech/budget-guard.js'

const base: BudgetSnapshot = {
  usedTokens: 0,
  usedCost: 0,
  limitTokens: null,
  limitCost: null,
}

const messages: ChatMessage[] = [{ role: 'user', content: '一二三四五六七八九十' }] // 约 10 输入 token +4 开销

describe('预算第一道闸（已落账）', () => {
  test('无上限永不触顶', () => {
    expect(budgetAlreadyExceeded({ ...base, usedTokens: 9_999_999 })).toBeNull()
  })
  test('token 到顶即触顶；费用到顶即触顶', () => {
    expect(budgetAlreadyExceeded({ ...base, usedTokens: 100, limitTokens: 100 })).toBe('tokens')
    expect(budgetAlreadyExceeded({ ...base, usedCost: 2, limitCost: 1 })).toBe('cost')
    expect(budgetAlreadyExceeded({ ...base, usedTokens: 99, limitTokens: 100 })).toBeNull()
  })
})

describe('预算第二道闸（流式粗估）', () => {
  test('投影在阈值 115% 以内不中止', () => {
    const hit = projectedBudgetHit({
      budget: { ...base, limitTokens: 100 },
      messages,
      producedText: '',
      priceInputPerMtok: 0,
      priceOutputPerMtok: 0,
    })
    expect(hit).toBeNull()
  })

  test('输出冲过浮动阈值 → tokens 触顶', () => {
    // 已用 50，上限 100，浮动线 115；生成 70 个汉字即越过
    const hit = projectedBudgetHit({
      budget: { ...base, usedTokens: 50, limitTokens: 100 },
      messages: [],
      producedText: '汉'.repeat(70),
      priceInputPerMtok: 0,
      priceOutputPerMtok: 0,
    })
    expect(hit).toBe('tokens')
  })

  test('费用维度独立触顶（即便 token 未到顶）', () => {
    const hit = projectedBudgetHit({
      budget: { ...base, usedCost: 0.9, limitCost: 1 },
      messages: [],
      producedText: '汉'.repeat(300),
      // 300 token 输出，单价 1000 元/百万 → 0.3 元 → 投影 1.2 > 1.15
      priceInputPerMtok: 0,
      priceOutputPerMtok: 1000,
    })
    expect(hit).toBe('cost')
  })

  test('浮动常量固定为 1.15（T-05）', () => {
    expect(STREAM_BUDGET_SLACK).toBeCloseTo(1.15)
  })
})
