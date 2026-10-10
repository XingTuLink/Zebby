import type { Repositories, RoomRow } from '@zebby/db'
import { estimateInputTokens, estimateTokens } from '@zebby/model-gateway'
import type { ChatMessage } from '@zebby/core'

/**
 * 房间预算硬顶（业务稿第十四章 / R-15 / 软件稿 7.12）：
 * - 第一道闸：invoke 受理前看已落账用量（done 消息 + 预算中止的 aborted 消息）；
 * - 第二道闸：流式期间用粗估（输入+已生成）做早停，阈值上浮 15%（T-05），
 *   最终扣减始终以厂商 usage 落账数为准；
 * - v0.1 只做每房间 token/费用上限；访客限速留待多人阶段。
 */

/** 流式粗估阈值上浮比例：宁可让本次生成收尾，也不被粗估提前砍断 */
export const STREAM_BUDGET_SLACK = 1.15

export type BudgetLimitKind = 'tokens' | 'cost'

export interface BudgetSnapshot {
  usedTokens: number
  usedCost: number
  limitTokens: number | null
  limitCost: number | null
}

/** 读取已落账用量与房间配置 */
export function readBudget(repos: Repositories, room: RoomRow): BudgetSnapshot {
  const used = repos.messages.sumDoneUsage(room.id)
  return {
    usedTokens: used.tokensIn + used.tokensOut,
    usedCost: used.cost,
    limitTokens: room.budgetTokens,
    limitCost: room.budgetCost,
  }
}

/** 第一道闸：已落账用量是否已触顶（超限拒绝新 invoke） */
export function budgetAlreadyExceeded(budget: BudgetSnapshot): BudgetLimitKind | null {
  if (budget.limitTokens !== null && budget.usedTokens >= budget.limitTokens) return 'tokens'
  if (budget.limitCost !== null && budget.usedCost >= budget.limitCost) return 'cost'
  return null
}

/**
 * 第二道闸：本次生成的投影用量（粗估）是否冲过浮动阈值。
 * 输入按整组上下文估算，输出按已流出正文估算。
 */
export function projectedBudgetHit(args: {
  budget: BudgetSnapshot
  messages: ChatMessage[]
  producedText: string
  priceInputPerMtok: number
  priceOutputPerMtok: number
}): BudgetLimitKind | null {
  const { budget } = args
  if (budget.limitTokens === null && budget.limitCost === null) return null
  const estIn = estimateInputTokens(args.messages)
  const estOut = estimateTokens(args.producedText)

  if (
    budget.limitTokens !== null &&
    budget.usedTokens + estIn + estOut >= budget.limitTokens * STREAM_BUDGET_SLACK
  ) {
    return 'tokens'
  }
  if (budget.limitCost !== null) {
    const projectedCost =
      budget.usedCost +
      (estIn / 1_000_000) * args.priceInputPerMtok +
      (estOut / 1_000_000) * args.priceOutputPerMtok
    if (projectedCost >= budget.limitCost * STREAM_BUDGET_SLACK) return 'cost'
  }
  return null
}
