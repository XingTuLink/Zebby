import type {
  CloseReason,
  CloseCriteriaState,
  RoomSettings,
} from '@zebby/shared'
import type { Repositories, RoomRow } from '@zebby/db'

/** 连续多少轮无新论点才触发收尾（业务稿 F13） */
export const NO_NEW_ARGUMENT_ROUNDS = 2

/** 判定读取事件流的上限（轮次/打标事件量小，千条足够单场会议） */
const EVENT_LIMIT = 2000

interface RoundTagPayload {
  round?: unknown
  ok?: unknown
  noNewArguments?: unknown
}

function asInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) ? v : null
}

/** 容忍 settingsJson 里出现未知键或损坏 JSON：损坏时该条件视为未配置 */
function readMaxDurationMs(room: RoomRow): number | null {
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
 * 轮次/token/费用/超时取持久化数据；"无新论点"只在打标成功的轮上计数，
 * 打标失败或缺失一律中断连续计数（宁可不收，不可误触）。
 */
export function evaluateCloseCriteria(
  repos: Repositories,
  room: RoomRow,
  nowMs: number = Date.now(),
): CloseCriteriaState {
  const events = repos.eventLogs.listByRoom(room.id, { limit: EVENT_LIMIT })
  let rounds = 0
  const tags = new Map<number, { ok: boolean; noNew: boolean }>()
  for (const ev of events) {
    if (ev.kind === 'round_started') {
      rounds += 1
      continue
    }
    if (ev.kind === 'round_tagged') {
      let payload: RoundTagPayload
      try {
        payload = JSON.parse(ev.payloadJson) as RoundTagPayload
      } catch {
        continue
      }
      const round = asInt(payload.round)
      if (round === null) continue
      // 同一轮理论上只打标一次；若重跑以最后一次为准
      tags.set(round, {
        ok: payload.ok === true,
        noNew: payload.noNewArguments === true,
      })
    }
  }

  // 从最新一轮向前数连续"打标成功且无新论点"的轮
  let noNewArgumentStreak = 0
  for (let r = rounds; r >= 1; r -= 1) {
    const tag = tags.get(r)
    if (tag?.ok && tag.noNew) noNewArgumentStreak += 1
    else break
  }
  const taggingIncomplete = rounds > 0 && !tags.has(rounds)

  const usage = repos.messages.sumDoneUsage(room.id)
  const tokensUsed = usage.tokensIn + usage.tokensOut
  const elapsedMs = Math.max(0, nowMs - room.createdAt.getTime())
  const maxDurationMs = readMaxDurationMs(room)

  const reasons: CloseReason[] = []
  if (room.maxRounds !== null && rounds >= room.maxRounds) reasons.push('max_rounds')
  if (room.budgetTokens !== null && tokensUsed >= room.budgetTokens) reasons.push('token_budget')
  if (room.budgetCost !== null && usage.cost >= room.budgetCost) reasons.push('cost_budget')
  if (maxDurationMs !== null && elapsedMs >= maxDurationMs) reasons.push('timeout')
  if (noNewArgumentStreak >= NO_NEW_ARGUMENT_ROUNDS) reasons.push('no_new_arguments')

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
    noNewArgumentStreak,
    taggingIncomplete,
  }
}
