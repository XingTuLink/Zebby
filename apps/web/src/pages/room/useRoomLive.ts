import { useCallback, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { workspaceScopeMatches } from '@zebby/shared'
import type {
  BoardItemDto,
  BroadcastEvent,
  EvidenceDto,
  MessageDto,
  ReactionCounts,
  RoomDto,
  RoomMemberDto,
  WriteProposalDto,
  ConfigProposalDto,
  TaskProposalDto,
} from '@zebby/shared'
import { useRoomChannel } from '../../lib/useRoomChannel.js'
import type { PresenceMap, RoomNotice } from './types.js'

/** 触顶播报载荷（预算事件 hit=true 时才有） */
export interface BudgetHit {
  reason: 'tokens' | 'cost'
  usedTokens: number
  limitTokens: number | null
  usedCost?: number
  limitCost?: number | null
}

/**
 * 房间实时态：WS snapshot/broadcast 驱动的集合全部收敛在这里，
 * 页面只负责 REST 查询、动作回调与组件编排。
 */
export function useRoomLive(
  roomId: string | undefined,
  opts: { onMessageCreated?: (message: MessageDto) => void } = {},
) {
  const { onMessageCreated } = opts
  const queryClient = useQueryClient()
  const [room, setRoom] = useState<RoomDto | null>(null)
  const [members, setMembers] = useState<RoomMemberDto[]>([])
  const [messages, setMessages] = useState<MessageDto[]>([])
  /** 议事模式旁观批注：独立集合，不混入时间线 */
  const [comments, setComments] = useState<MessageDto[]>([])
  const [presence, setPresence] = useState<PresenceMap>({})
  const [notices, setNotices] = useState<RoomNotice[]>([])
  const [queue, setQueue] = useState<{ speak: string[]; hands: string[] }>({ speak: [], hands: [] })
  /** 串行接龙中"下一位正在输入"的分身 id；null/无链时为 null */
  const [chainTypingPersonaId, setChainTypingPersonaIdState] = useState<string | null>(null)
  /** 房间是否有在途发言（含工具轮间隙）：中止按钮与"仍在处理"条据此常驻 */
  const [invokeBusy, setInvokeBusy] = useState(false)
  const chainTypingPersonaIdRef = useRef<string | null>(null)
  /** 已点击中止：抑制在途流式事件，避免界面"停了又动" */
  const stoppingRef = useRef(false)
  const setChainTypingPersonaId = useCallback((id: string | null) => {
    chainTypingPersonaIdRef.current = id
    setChainTypingPersonaIdState(id)
  }, [])
  const [board, setBoard] = useState<BoardItemDto[]>([])
  /** 工作区证据卡：宿主检索结果上墙，默认收起 */
  const [evidences, setEvidences] = useState<EvidenceDto[]>([])
  /** 待真人确认的 AI 写作提案 */
  const [writeProposals, setWriteProposals] = useState<WriteProposalDto[]>([])
  /** 待管理员确认的全局配置变更提案 */
  const [configProposals, setConfigProposals] = useState<ConfigProposalDto[]>([])
  /** 待真人确认的定时任务草案（内存驻留，确认前不落库） */
  const [taskProposals, setTaskProposals] = useState<TaskProposalDto[]>([])
  const [threadCounts, setThreadCounts] = useState<Record<string, number>>({})
  /** 消息 → 花/茄计数（snapshot 基线 + reaction.updated 增量） */
  const [reactions, setReactions] = useState<Record<string, ReactionCounts>>({})
  /** 分身 → 跨房间花茄累计 */
  const [personaTotals, setPersonaTotals] = useState<
    Record<string, { flowers: number; tomatoes: number }>
  >({})
  const [budgetHit, setBudgetHit] = useState<BudgetHit | null>(null)
  const clearBudgetHit = useCallback(() => setBudgetHit(null), [])
  const [summaryError, setSummaryError] = useState(false)
  /** 秘书压缩状态：null=空闲，'compressing'=正在整理，'skipped'=无可用分身 */
  const [summaryStatus, setSummaryStatus] = useState<null | 'compressing' | 'skipped'>(null)
  /** 主持人 ask_user 等待真人决策的题目；null 表示无待决 */
  const [askUser, setAskUser] = useState<{
    question: string
    options: string[]
    multi: boolean
    askedBy: string
  } | null>(null)
  /** 刚起草完成、需要主动弹窗确认的决议 id */
  const [pendingDecisionId, setPendingDecisionId] = useState<string | null>(null)
  /** 被房主移出席位：服务端已收线，页面据此提示并离开 */
  const [kicked, setKicked] = useState(false)
  const clearSummaryError = useCallback(() => setSummaryError(false), [])

  /**
   * 中止的本地收口：清掉"正在输入"并把进行中的消息立刻标成已中止，
   * 让界面在点击瞬间就停住；服务端随后发出的 aborted/done 事件只是一致性校正。
   */
  const abortLocal = useCallback(() => {
    stoppingRef.current = true
    // 兜底：服务端长时间不回包时解除抑制，避免事件被永久丢弃
    window.setTimeout(() => {
      stoppingRef.current = false
    }, 10000)
    chainTypingPersonaIdRef.current = null
    setChainTypingPersonaIdState(null)
    setInvokeBusy(false)
    setMessages((prev) =>
      prev.map((m) => {
        if (m.status !== 'streaming') return m
        if (m.payload.type === 'tool') {
          return {
            ...m,
            status: 'aborted' as const,
            payload: {
              ...m.payload,
              calls: m.payload.calls.map((c) =>
                c.status === 'running'
                  ? {
                      ...c,
                      status: 'aborted' as const,
                      errorKey: 'mcp.callAborted',
                      progressText: undefined,
                    }
                  : c,
              ),
            },
          }
        }
        return { ...m, status: 'aborted' as const }
      }),
    )
  }, [])

  const upsertMessage = useCallback((incoming: MessageDto) => {
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === incoming.id)
      if (idx === -1) {
        // 迟到的 created 直接追加：保持"谁先上墙谁在上"的现身顺序。
        // 并行回答时同批次消息 createdAt 同毫秒，重排会退化成 UUID 随机序，把后出现的消息插到前面。
        return [...prev, incoming]
      }
      const next = [...prev]
      next[idx] = incoming
      return next
    })
  }, [])

  const onBroadcast = useCallback(
    (event: BroadcastEvent) => {
      switch (event.event) {
        case 'room.updated':
          setRoom(event.payload.room)
          if (event.payload.room.status !== 'open') {
            void queryClient.invalidateQueries({ queryKey: ['rooms'] })
          }
          break
        case 'message.created': {
          upsertMessage(event.payload.message)
          onMessageCreated?.(event.payload.message)
          // 任何有正文的消息上墙，三点指示立即让位（不管是不是当前 typing 分身）。
          // 点名缓冲期的提前 created 是空消息（text 为空），不清 typing。
          const p = event.payload.message.payload
          const hasText = (p.type === 'text' || p.type === 'quote') && p.text.trim()
          if (hasText && chainTypingPersonaIdRef.current) {
            chainTypingPersonaIdRef.current = null
            setChainTypingPersonaId(null)
          }
          break
        }
        case 'message.updated': {
          // 中止期间的流式快照一律丢弃：否则服务端还在跑的旧快照会把本地"已中止"冲回去
          if (stoppingRef.current && event.payload.message.status === 'streaming') break
          // 工具记录消息逐次推进：整行替换为最新快照
          upsertMessage(event.payload.message)
          // 推理模型先流"思考"、工具调用推进都走 updated：一旦这条消息属于当前 typing
          // 分身且已有可见内容（正文/推理/工具卡），三点就该让位，不能等第一个正文 token
          const up = event.payload.message
          const upHasVisible =
            up.payload.type === 'text' || up.payload.type === 'quote'
              ? Boolean(up.payload.text.trim() || up.payload.reasoning?.trim())
              : true
          if (upHasVisible && up.personaId === chainTypingPersonaIdRef.current) {
            chainTypingPersonaIdRef.current = null
            setChainTypingPersonaId(null)
          }
          break
        }
        case 'message.delta':
          if (stoppingRef.current) break
          // 正文开始流动：三点指示立即让位
          if (chainTypingPersonaIdRef.current) {
            chainTypingPersonaIdRef.current = null
            setChainTypingPersonaId(null)
          }
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== event.payload.messageId) return m
              if (m.payload.type !== 'text' && m.payload.type !== 'quote') return m
              return {
                ...m,
                payload: { ...m.payload, text: m.payload.text + event.payload.textDelta },
              }
            }),
          )
          break
        case 'message.reasoning':
          if (stoppingRef.current) break
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== event.payload.messageId) return m
              if (m.payload.type !== 'text' && m.payload.type !== 'quote') return m
              return {
                ...m,
                payload: {
                  ...m.payload,
                  reasoning: (m.payload.reasoning ?? '') + event.payload.textDelta,
                },
              }
            }),
          )
          break
        case 'message.done':
          stoppingRef.current = false
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== event.payload.messageId) return m
              const p = event.payload
              let nextPayload = m.payload
              if (m.payload.type === 'text' || m.payload.type === 'quote') {
                // 服务端可选给出：因引用上限未下发的条数
                const omitted = (p as { refsOmitted?: unknown }).refsOmitted
                const hasOmitted = typeof omitted === 'number' && omitted > 0
                if ((p.refs && p.refs.length > 0) || hasOmitted) {
                  // 终态服务端确认引用：流式 text 载荷转为 quote 载荷
                  nextPayload = {
                    type: 'quote' as const,
                    text: p.text ?? m.payload.text,
                    refs: p.refs ?? [],
                    ...(hasOmitted ? { refsOmitted: omitted } : {}),
                    ...(m.payload.reasoning ? { reasoning: m.payload.reasoning } : {}),
                  } as typeof m.payload
                } else if (p.text !== undefined) {
                  nextPayload = { ...m.payload, text: p.text }
                }
              }
              return {
                ...m,
                payload: nextPayload,
                status: 'done' as const,
                tokensIn: p.tokensIn,
                tokensOut: p.tokensOut,
                cost: p.cost,
                costEstimated: p.costEstimated,
              }
            }),
          )
          break
        case 'message.aborted':
          stoppingRef.current = false
          setMessages((prev) =>
            prev.map((m) => (m.id === event.payload.messageId ? { ...m, status: 'aborted' as const } : m)),
          )
          break
        case 'message.failed':
          setMessages((prev) =>
            prev.map((m) => (m.id === event.payload.messageId ? { ...m, status: 'failed' as const } : m)),
          )
          break
        case 'message.removed':
          // 接龙静默：分身占位消息从未真正上墙过，直接从本地时间线移除
          setMessages((prev) => prev.filter((m) => m.id !== event.payload.messageId))
          break
        case 'message.pinned':
          setMessages((prev) =>
            prev.map((m) =>
              m.id === event.payload.messageId ? { ...m, pinned: event.payload.pinned } : m,
            ),
          )
          break
        case 'comment.created':
          // 批注只进独立面板；按 id 去重，避免 HTTP 回包与广播重复追加
          setComments((prev) =>
            prev.some((c) => c.id === event.payload.comment.id)
              ? prev
              : [...prev, event.payload.comment],
          )
          break
        case 'presence':
          setPresence((prev) => ({ ...prev, [event.payload.memberId]: event.payload.status }))
          break
        case 'members.updated': {
          const next = event.payload.members
          setMembers(next)
          // 在线态跟随成员表收敛，被移出的席位不残留
          setPresence((prev) => {
            const allowed = new Set(next.map((m) => m.id))
            const kept: PresenceMap = {}
            for (const [id, status] of Object.entries(prev)) {
              if (allowed.has(id)) kept[id] = status
            }
            return kept
          })
          break
        }
        case 'member.kicked':
          setKicked(true)
          break
        case 'room.event.batch': {
          const p = event.payload
          setNotices((prev) => [
            ...prev,
            {
              key: `${p.at}-${p.joins.map((m) => m.memberId).join(',')}-${p.leaves.map((m) => m.memberId).join(',')}`,
              at: p.at,
              joins: p.joins.map((m) => m.displayName),
              leaves: p.leaves.map((m) => m.displayName),
            },
          ])
          break
        }
        case 'queue':
          setQueue({ speak: event.payload.speak, hands: event.payload.hands })
          break
        case 'invoke.busy':
          setInvokeBusy(event.payload.active)
          break
        case 'chain.typing':
          setChainTypingPersonaId(event.payload.personaId)
          break
        case 'board.updated':
          setBoard(event.payload.items)
          break
        case 'summary.updated':
          void queryClient.invalidateQueries({ queryKey: ['summary', roomId] })
          setSummaryStatus(null)
          break
        case 'summary.failed':
          setSummaryError(true)
          setSummaryStatus(null)
          break
        case 'summary.compressing':
          setSummaryStatus('compressing')
          break
        case 'summary.skipped':
          setSummaryStatus('skipped')
          break
        case 'decision.updated':
          void queryClient.invalidateQueries({ queryKey: ['decisions', roomId] })
          break
        case 'decision.drafted':
          setPendingDecisionId(event.payload.decisionId)
          void queryClient.invalidateQueries({ queryKey: ['decisions', roomId] })
          break
        case 'discussion.paused':
          setAskUser({
            question: event.payload.question,
            options: event.payload.options,
            multi: event.payload.multi,
            askedBy: event.payload.askedBy,
          })
          break
        case 'discussion.resumed':
          setAskUser(null)
          break
        case 'workspace.updated':
          // 按广播范围只刷新受影响的一侧；不带 scope 的旧广播两边都刷
          if (workspaceScopeMatches(event.payload.scope, 'docs')) {
            void queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
          }
          if (workspaceScopeMatches(event.payload.scope, 'files')) {
            void queryClient.invalidateQueries({ queryKey: ['room-files', roomId] })
          }
          break
        case 'evidence.created':
          setEvidences((prev) =>
            prev.some((e) => e.id === event.payload.evidence.id)
              ? prev
              : [...prev, event.payload.evidence],
          )
          break
        case 'write.proposed':
          setWriteProposals((prev) =>
            prev.some((p) => p.id === event.payload.proposal.id)
              ? prev
              : [...prev, event.payload.proposal],
          )
          break
        case 'write.resolved':
          setWriteProposals((prev) =>
            prev.filter((p) => p.id !== event.payload.proposalId),
          )
          break
        case 'config.proposed':
          setConfigProposals((prev) =>
            prev.some((p) => p.id === event.payload.proposal.id)
              ? prev
              : [...prev, event.payload.proposal],
          )
          break
        case 'config.resolved':
          setConfigProposals((prev) =>
            prev.filter((p) => p.id !== event.payload.proposalId),
          )
          break
        case 'task.proposed':
          setTaskProposals((prev) =>
            prev.some((p) => p.id === event.payload.proposal.id)
              ? prev
              : [...prev, event.payload.proposal],
          )
          break
        case 'task.resolved':
          setTaskProposals((prev) =>
            prev.filter((p) => p.id !== event.payload.proposalId),
          )
          break
        case 'task:changed':
          void queryClient.invalidateQueries({ queryKey: ['room-tasks', roomId] })
          break
        case 'task-run:changed':
          void queryClient.invalidateQueries({
            queryKey: ['room-task-runs', roomId, event.payload.run.taskId],
          })
          void queryClient.invalidateQueries({ queryKey: ['room-tasks', roomId] })
          break
        case 'reaction.updated': {
          const p = event.payload
          setReactions((prev) => ({
            ...prev,
            [p.messageId]: { flower: p.flower, tomato: p.tomato },
          }))
          setPersonaTotals((prev) => ({
            ...prev,
            [p.personaId]: { flowers: p.totalFlowers, tomatoes: p.totalTomatoes },
          }))
          break
        }
        case 'signal.updated':
          setPersonaTotals((prev) => ({
            ...prev,
            [event.payload.personaId]: {
              flowers: event.payload.flowers,
              tomatoes: event.payload.tomatoes,
            },
          }))
          break
        case 'budget':
          if (event.payload.hit && event.payload.reason) {
            setBudgetHit({
              reason: event.payload.reason,
              usedTokens: event.payload.usedTokens,
              limitTokens: event.payload.limitTokens,
              usedCost: event.payload.usedCost,
              limitCost: event.payload.limitCost,
            })
          }
          break
        default:
          break
      }
    },
    [queryClient, roomId, upsertMessage, setChainTypingPersonaId, onMessageCreated],
  )

  const { connected, send } = useRoomChannel(roomId, {
    onSnapshot: (payload) => {
      setRoom(payload.room)
      setMembers(payload.members)
      setThreadCounts(payload.threadCounts ?? {})
      setBoard(payload.board ?? [])
      setEvidences(payload.evidences ?? [])
      setWriteProposals(payload.writeProposals ?? [])
      setConfigProposals(payload.configProposals ?? [])
      setTaskProposals(payload.taskProposals ?? [])
      setReactions(payload.signals?.reactions ?? {})
      setPersonaTotals(payload.signals?.personaTotals ?? {})
      // 合并而非整体替换：已展开线程里加载的回复保留
      setMessages((prev) => {
        const byId = new Map(prev.map((m) => [m.id, m]))
        for (const m of payload.messages) byId.set(m.id, m)
        return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt)
      })
      setComments(payload.comments ?? [])
      const next: PresenceMap = {}
      for (const m of payload.members) next[m.id] = m.online ? 'online' : 'offline'
      setPresence(next)
      // 快照基线不携带瞬态接龙指示；若链仍在跑，后续事件会立即重新驱动
      setChainTypingPersonaId(null)
    },
    onBroadcast,
  })

  return {
    room,
    setRoom,
    members,
    setMembers,
    messages,
    setMessages,
    comments,
    presence,
    notices,
    queue,
    chainTypingPersonaId,
    board,
    evidences,
    writeProposals,
    configProposals,
    taskProposals,
    threadCounts,
    reactions,
    setReactions,
    personaTotals,
    budgetHit,
    clearBudgetHit,
    connected,
    send,
    upsertMessage,
    summaryError,
    clearSummaryError,
    summaryStatus,
    askUser,
    pendingDecisionId,
    clearPendingDecision: () => setPendingDecisionId(null),
    kicked,
    /** 中止按下时本地立即收口，不等服务端收尾事件 */
    abortLocal,
    invokeBusy,
  }
}
