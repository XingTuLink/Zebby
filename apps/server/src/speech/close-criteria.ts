import type {
  CloseReason,
  CloseCriteriaState,
  RoomSettings,
} from '@zebby/shared'
import type { Repositories, RoomRow } from '@zebby/db'

/** 判定读取事件流的上限（轮次事件量小，千条足够单场会议） */
const EVENT_LIMIT = 2000

/** 房间设置里的会议总时长（毫秒）；未配置或损坏时返回 null */
export function readRoomMaxDurationMs(room: RoomRow): number | null {
  try {
    const settings = JSON.parse(room.settingsJson) as Partial<RoomSettings>
    const minutes = settings.maxDurationMinutes
    if (typeof minutes === 'number' && Number.isInteger(minutes) && minutes > 0) {
      return minutes * 60_000
    }
  } catch {
    // 损坏口袋不影响其他条件
  }
  return null
}

/** 下一个人工轮次编号（从 1 起） */
export function nextRoundNumber(repos: Repositories, roomId: string): number {
  const count = repos.eventLogs
    .listByRoom(roomId, { limit: EVENT_LIMIT })
    .filter((e) => e.kind === 'round_started').length
  return count + 1
}

/**
 * 收尾客观条件判定（F13 确定性函数；模型不参与闸门裁决）。
 * 这里是纯数据判定：轮次 / token / 费用 / 超时。
 * "是否停滞、是否该由代码强制收口"由讨论循环里的会议状态机决定，
 * 不再依赖旁路打标事件。
 */
export function evaluateCloseCriteria(
  repos: Repositories,
  room: RoomRow,
  nowMs: number = Date.now(),
): CloseCriteriaState {
  const events = repos.eventLogs.listByRoom(room.id, { limit: EVENT_LIMIT })
  const rounds = events.filter((e) => e.kind === 'round_started').length

  const usage = repos.messages.sumDoneUsage(room.id)
  const tokensUsed = usage.tokensIn + usage.tokensOut
  const elapsedMs = Math.max(0, nowMs - room.createdAt.getTime())
  const maxDurationMs = readRoomMaxDurationMs(room)

  const reasons: CloseReason[] = []
  if (room.maxRounds !== null && rounds >= room.maxRounds) reasons.push('max_rounds')
  if (room.budgetTokens !== null && tokensUsed >= room.budgetTokens) reasons.push('token_budget')
  if (room.budgetCost !== null && usage.cost >= room.budgetCost) reasons.push('cost_budget')
  if (maxDurationMs !== null && elapsedMs >= maxDurationMs) reasons.push('timeout')

  return {
    satisfied: reasons.length > 0,
    reasons,
    rounds,
    maxRounds: room.maxRounds,
    tokensUsed,
    budgetTokens: room.budgetTokens,
    costUsed: usage.cost,
    budgetCost: room.budgetCost,
    elapsedMs,
    maxDurationMs,
  }
}
