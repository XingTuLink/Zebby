import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CalendarClock, ChartNoAxesColumn, ChevronDown, FileSignature, Filter, FolderOpen, ListTodo, MessageSquarePlus, MessagesSquare, ScrollText, SlidersHorizontal, UserCog, Users } from 'lucide-react'
import type {
  BoardCreateRequest,
  BoardItemDto,
  DecisionDto,
  MessageDto,
  Persona,
  ReactionKind,
  RoomDocDto,
  RoomMemberDto,
  RoomSettings,
  RoomShellSettings,
  SummaryBody,
  SummaryVersionDto,
  WriteProposalDto,
  ConfigProposalDto,
  TaskProposalDto,
  TaskProposalConfirm,
  TaskReviewerSuggestion,
} from '@zebby/shared'
import {
  PLAN_MAX_DURATION_MINUTES_DEFAULT,
  PLAN_TOOL_ROUNDS_DEFAULT,
  TOOL_CALLS_PER_ROUND_DEFAULT,
  TOOL_ROUNDS_DEFAULT,
  XLSX_MIME,
} from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { isTauriRuntime } from '../lib/tauri.js'
import { hasPermission, useAuthStatus, AUTH_QUERY_KEY } from '../lib/auth.js'
import { playNotificationSound, unlockNotificationSound } from '../lib/notify-sound.js'
import type { HumanRefMeta } from '../components/QuoteCard.js'
import { InviteLinksDialog } from '../components/InviteLinksDialog.js'
import { Button, ConfirmDialog, EmptyState, Modal, Select, Spinner } from '../components/ui.js'
import { BoardPanel } from './room/BoardPanel.js'
import { CommentDialog } from './room/CommentDialog.js'
import { CommentPanel } from './room/CommentPanel.js'
import { AiWriteDialog, WriteProposalDialog } from './room/AiWriteDialog.js'
import { ConfigProposalDialog } from './room/ConfigProposalDialog.js'
import { TaskProposalDialog } from './room/TaskProposalDialog.js'
import { AskUserDialog } from './room/AskUserDialog.js'
import {
  Composer,
  type ComposerAttachment,
  type ComposerChip,
  type Mentionable,
  type ReplyMode,
} from './room/Composer.js'
import { DecisionsPanel } from './room/DecisionsPanel.js'
import { EvidenceCard } from './room/EvidenceCard.js'
import { MembersPanel } from './room/MembersPanel.js'
import { MessageBubble } from './room/MessageBubble.js'
import { ProcessBubble } from './room/ProcessBubble.js'
import { ChainTypingRow, QueueBar, RoomHeader } from './room/RoomHeader.js'
import { RightRail } from './room/RightRail.js'
import { RoomConfigPanel } from './room/RoomConfigPanel.js'
import { RoomPasswordModal } from './room/RoomPasswordModal.js'
import { RoomPasswordGate } from './room/RoomPasswordGate.js'
import { RoomUsagePanel } from './room/RoomUsagePanel.js'
import { SearchPanel } from './room/SearchPanel.js'
import { SeatsPanel } from './room/SeatsPanel.js'
import { SummaryPanel, type SummaryDraft } from './room/SummaryPanel.js'
import { TasksPanel } from './room/TasksPanel.js'
import { ThreadPopover } from './room/ThreadPopover.js'
import { roomDocFileName, WorkspacePanel, type DocPreview } from './room/WorkspacePanel.js'
import type { InvokeGroup, RailTab, RightTab, SeatRole, TimelineNode } from './room/types.js'
import { useRoomLive } from './room/useRoomLive.js'
import { isOwnMessage, resolveAvatar, resolveName } from './room/messageView.js'

/** 新式任务消息：同一 invokeId + 片段序号；旧消息没有 seq，继续走父消息并链 */
function invokeGroupMeta(m: MessageDto): { invokeId: string; seq: number } | null {
  const p = m.payload
  if (p.type !== 'tool' && p.type !== 'text' && p.type !== 'quote') return null
  if (typeof p.invokeId !== 'string' || typeof p.seq !== 'number') return null
  return { invokeId: p.invokeId, seq: p.seq }
}

function invokeSeqOf(m: MessageDto): number {
  return invokeGroupMeta(m)?.seq ?? 0
}

export function RoomPage() {
  const { roomId } = useParams<{ roomId: string }>()
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { data: auth } = useAuthStatus()
  // 访客只有本房访问权，账号级资源（分身/资料）不可读
  const isVisitor = auth?.sessionKind === 'visitor'
  // 消息左右归属：账号比 user id，访客比席位 id
  const selfIdentity = useMemo(
    () => ({ userId: auth?.user?.id ?? null, memberId: auth?.memberId ?? null }),
    [auth?.user?.id, auth?.memberId],
  )

  // 新消息提示音：他人正常发言上墙时响一声；工具/状态消息与自己的发言不响
  const onMessageCreated = useCallback(
    (message: MessageDto) => {
      if (message.payload.type !== 'text' && message.payload.type !== 'quote') return
      if (isOwnMessage(message, selfIdentity)) return
      playNotificationSound()
    },
    [selfIdentity],
  )

  // 浏览器要求在用户交互后才能播放音频：首次点击/按键时静音解锁
  useEffect(() => {
    const unlock = () => unlockNotificationSound()
    window.addEventListener('pointerdown', unlock, { once: true })
    window.addEventListener('keydown', unlock, { once: true })
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [])

  // 房间详情：入口口令未通过时不建实时通道，避免对拦截态反复握手
  const detailQuery = useQuery({
    queryKey: ['room', roomId],
    queryFn: () => api.getRoom(roomId!),
    enabled: Boolean(roomId),
  })
  const passwordRequired =
    detailQuery.error instanceof ApiError &&
    detailQuery.error.messageKey === 'room.passwordRequired'

  const {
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
    connected,
    send,
    upsertMessage,
    summaryError,
    clearSummaryError,
    summaryStatus,
    askUser,
    pendingDecisionId,
    clearPendingDecision,
    kicked,
    abortLocal,
    invokeBusy,
  } = useRoomLive(passwordRequired ? undefined : roomId, { onMessageCreated })

  // 仅属于页面交互的本地态
  const [boardDraft, setBoardDraft] = useState('')
  const [boardAssignee, setBoardAssignee] = useState('')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [summaryEditing, setSummaryEditing] = useState(false)
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [summaryDraft, setSummaryDraft] = useState<SummaryDraft>({
    facts: '',
    disagreements: '',
    openQuestions: '',
  })
  const [decisionsBusy, setDecisionsBusy] = useState(false)
  const [seatBusy, setSeatBusy] = useState(false)
  /** 命令执行开关/工作区绑定的提交状态 */
  const [shellBusy, setShellBusy] = useState(false)
  /** 配置面板里的邀请分身入席：记录正在提交的分身 id 与最近一次失败原因 */
  const [inviteBusyId, setInviteBusyId] = useState<string | null>(null)
  const [inviteError, setInviteError] = useState<string | null>(null)
  /** 待确认移出的真人席位（房主操作） */
  const [kickTarget, setKickTarget] = useState<RoomMemberDto | null>(null)
  const [kickBusy, setKickBusy] = useState(false)
  // 右侧功能栏：null=收起为窄条；其余为当前展开的面板
  const [rightTab, setRightTab] = useState<RightTab | null>(null)
  const [objectionDrafts, setObjectionDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  // 散桌与删除工作区文档的二次确认：同一时刻只会打开一个
  const [closePending, setClosePending] = useState(false)
  const [docPending, setDocPending] = useState<RoomDocDto | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  // 房间入口口令拦截态：提交中与上次失败的错误键
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  // 房主设置口令弹窗
  const [pwManageOpen, setPwManageOpen] = useState(false)
  const [pwManageBusy, setPwManageBusy] = useState(false)
  const [pwManageError, setPwManageError] = useState<string | null>(null)
  // 议事模式旁观批注：新建弹窗状态
  const [commentOpen, setCommentOpen] = useState(false)
  const [commentBusy, setCommentBusy] = useState(false)
  const [commentError, setCommentError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  /** 本条消息附件：上传后即落进工作区，发送时只带文档 id */
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([])
  const [attachUploading, setAttachUploading] = useState(false)
  /** 本条消息附带的聊天图片 asset id（上传后存数组，最多 3 张） */
  const [selectedImageAssetIds, setSelectedImageAssetIds] = useState<string[]>([])
  /** 本条消息附带的语音资产 id（录完即上传，随消息一起提交） */
  const [voiceAssetId, setVoiceAssetId] = useState<string | null>(null)
  /** 语音上传 + 转写进行中（输入区显示"转写中"） */
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [imageUploading, setImageUploading] = useState(false)
  /** 本条消息附带的视频资产 id（上传后随消息一起提交，一条消息最多一段） */
  const [videoAssetId, setVideoAssetId] = useState<string | null>(null)
  const [videoUploading, setVideoUploading] = useState(false)
  /** 拖拽文件进入聊天窗口：松手后上传到工作区并挂到本条发言 */
  const [dragActive, setDragActive] = useState(false)
  const dragDepth = useRef(0)
  const [quoteTargetId, setQuoteTargetId] = useState<string | null>(null)
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null)
  const [threadRootOpen, setThreadRootOpen] = useState<string | null>(null)
  const [popoverReplyId, setPopoverReplyId] = useState<string | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  /** 房间内消息搜索弹窗 */
  const [searchOpen, setSearchOpen] = useState(false)
  /**
   * 花/茄在途队列：同一 msg+kind 串行落账，连点时回包不会乱序覆盖计数；
   * 乐观 +1 立即反馈，失败回滚，成功以回包做权威对齐。
   */
  const reactionChainRef = useRef(new Map<string, Promise<unknown>>())

  // 分身库与资料属组织级资源，访客会话读取会 403，直接不发请求
  const personasQuery = useQuery({
    queryKey: ['personas'],
    queryFn: api.listPersonas,
    enabled: !isVisitor,
  })
  const profileQuery = useQuery({
    queryKey: ['profile'],
    queryFn: api.getProfile,
    enabled: !isVisitor,
  })
  // 部门简表仅账号可读，用于展示房间归属；访客不展示
  const departmentsQuery = useQuery({
    queryKey: ['departments'],
    queryFn: async () => (await api.listDepartments()).departments,
    enabled: !isVisitor,
  })
  const departmentLabel =
    !isVisitor && room
      ? room.departmentId
        ? departmentsQuery.data?.find((d) => d.id === room.departmentId)?.name ??
          null
        : t('rooms.departmentAll')
      : null

  /** 房主对自己房间的邀请/导出天然可用；非房主账号需持对应权限点；访客两者皆无 */
  const isHost = Boolean(auth?.user && room?.createdBy === auth.user.id)
  const canInvite = isHost || hasPermission(auth, 'room.invite')
  const canExport = isHost || hasPermission(auth, 'room.export')

  const isMeetingRoom = room?.mode === 'meeting'
  const summaryQuery = useQuery({
    queryKey: ['summary', roomId],
    queryFn: () => api.getSummary(roomId!),
    enabled: Boolean(roomId) && isMeetingRoom,
  })
  const summary: SummaryVersionDto | null = summaryQuery.data?.current ?? null

  const decisionsQuery = useQuery({
    queryKey: ['decisions', roomId],
    queryFn: () => api.listDecisions(roomId!),
    enabled: Boolean(roomId) && isMeetingRoom,
  })
  const decisions: DecisionDto[] = decisionsQuery.data?.decisions ?? []

  // 房间工作区：所有可读房间的成员（含访客）都能取列表，写操作在面板内按身份收口
  const docsQuery = useQuery({
    queryKey: ['room-docs', roomId],
    queryFn: () => api.listRoomDocs(roomId!),
    enabled: Boolean(roomId),
  })
  const roomDocs: RoomDocDto[] = docsQuery.data?.docs ?? []
  // 语义索引状态：仅在展开工作区面板时轮询，未配置 embedding 时服务端返回 modelName=null
  const vectorIndexQuery = useQuery({
    queryKey: ['vector-index', roomId],
    queryFn: () => api.getVectorIndexStatus(roomId!),
    enabled: Boolean(roomId) && rightTab === 'workspace',
    refetchInterval: 5_000,
  })
  const [vectorIndexRebuilding, setVectorIndexRebuilding] = useState(false)
  const [docUploading, setDocUploading] = useState(false)
  const [docTextBusy, setDocTextBusy] = useState(false)
  const [docPreview, setDocPreview] = useState<DocPreview | null>(null)
  // AI 写作：真人指令弹窗 + 待确认提案
  const [aiWriteOpen, setAiWriteOpen] = useState(false)
  const [aiWriteBusy, setAiWriteBusy] = useState(false)
  const [aiWriteError, setAiWriteError] = useState<string | null>(null)
  const [proposalBusy, setProposalBusy] = useState(false)
  const [proposalError, setProposalError] = useState<string | null>(null)
  /** 用户关掉提案弹窗后先不打扰；提案仍在待确认列表中 */
  const [proposalDismissed, setProposalDismissed] = useState<string | null>(null)
  // 全局配置提案：仅管理员看到审批卡
  const [configBusy, setConfigBusy] = useState(false)
  const [configError, setConfigError] = useState<string | null>(null)
  const [configDismissed, setConfigDismissed] = useState<string | null>(null)
  // 定时任务提案：确认前不落库，取消无残留
  const [taskBusy, setTaskBusy] = useState(false)
  const [taskError, setTaskError] = useState<string | null>(null)
  const [taskDismissed, setTaskDismissed] = useState<string | null>(null)

  // 预算用量轮询：open 房间每 20s 拉一次收尾条件（含 token/费用用量）
  const closeCriteriaQuery = useQuery({
    queryKey: ['close-criteria', roomId],
    queryFn: () => api.getCloseCriteria(roomId!),
    enabled: Boolean(roomId) && room?.status === 'open',
    refetchInterval: 20_000,
  })

  const personaById = useMemo(() => {
    const map = new Map<string, Persona>()
    for (const p of personasQuery.data ?? []) map.set(p.id, p)
    return map
  }, [personasQuery.data])

  /** 分身头像兜底：账号会话从完整分身档案取，访客会话从 snapshot members 席位头像取 */
  const avatarOfPersona = useCallback(
    (personaId: string): string | null =>
      personaById.get(personaId)?.avatarRef ??
      members.find((m) => m.personaId === personaId)?.avatarRef ??
      null,
    [personaById, members],
  )

  /** 分身库中尚未入席的分身，供配置面板一键邀请 */
  const inviteCandidates = useMemo(() => {
    const seated = new Set(
      members.filter((m) => m.personaId !== null).map((m) => m.personaId as string),
    )
    return (personasQuery.data ?? []).filter((p) => !seated.has(p.id))
  }, [members, personasQuery.data])

  /** 在席分身档案：配置面板的总结分身选择器只列本房可用的人 */
  const seatedPersonas = useMemo(() => {
    return members
      .flatMap((m) => (m.personaId ? [personaById.get(m.personaId)] : []))
      .filter((p): p is Persona => p !== undefined)
  }, [members, personaById])

  // REST 详情在首个 snapshot 前兜底；snapshot 后以实时态为准
  useEffect(() => {
    if (detailQuery.data && !room) {
      setRoom(detailQuery.data.room)
      setMembers(detailQuery.data.members)
    }
  }, [detailQuery.data, room, setRoom, setMembers])

  // 新版本到达即清除上一次失败提示
  useEffect(() => {
    if (summary) clearSummaryError()
  }, [summary, clearSummaryError])

  const messageById = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages])

  /** 解析任意消息的发言人信息（引用卡、回复抬头共用） */
  const resolveMeta = useCallback(
    (id: string): HumanRefMeta | undefined => {
      const x = messageById.get(id)
      if (!x) return undefined
      if (x.senderKind === 'human') {
        return {
          name: members.find((mm) => mm.userId === x.senderId || mm.id === x.senderId)?.displayName ?? '',
          avatarRef: profileQuery.data?.avatarRef ?? null,
        }
      }
      if (x.personaId) {
        const seat = members.find((mm) => mm.personaId === x.personaId)
        return {
          name: seat?.displayName ?? personaById.get(x.personaId)?.name ?? '',
          avatarRef: avatarOfPersona(x.personaId),
        }
      }
      return undefined
    },
    [messageById, members, personaById, profileQuery.data],
  )

  // 线程回复数：服务端 snapshot 计数与本地已加载回复取大
  const replyCountOf = useCallback(
    (rootId: string) => {
      const local = messages.reduce((n, m) => (m.threadRootId === rootId ? n + 1 : n), 0)
      return Math.max(threadCounts[rootId] ?? 0, local)
    },
    [messages, threadCounts],
  )

  const streamingCount = messages.filter((m) => m.status === 'streaming').length

  /** 正在执行中的工具调用：用于顶部常驻条，避免长任务看起来像卡死 */
  const runningTools = useMemo(() => {
    const list: Array<{ id: string; tool: string; startedAt?: number }> = []
    for (const m of messages) {
      if (m.payload.type !== 'tool') continue
      for (const c of m.payload.calls) {
        if (c.status === 'running') list.push({ id: c.callId, tool: c.toolName, startedAt: c.startedAt })
      }
    }
    return list
  }, [messages])
  const [toolClock, setToolClock] = useState(() => Date.now())
  useEffect(() => {
    if (runningTools.length === 0) return
    const timer = setInterval(() => setToolClock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [runningTools.length])
  const isClosed = room?.status !== 'open'

  /** 头部预算条：WS 触顶事件优先，其次轮询收尾条件 */
  const budgetView = useMemo(() => {
    if (budgetHit) {
      return {
        usedTokens: budgetHit.usedTokens,
        limitTokens: budgetHit.limitTokens,
        hit: true,
        reason: budgetHit.reason,
      }
    }
    const c = closeCriteriaQuery.data
    const limitTokens = room?.budgetTokens ?? c?.budgetTokens ?? null
    if (limitTokens === null) return null
    const reason: 'tokens' | 'cost' | null = c?.reasons.includes('token_budget')
      ? 'tokens'
      : c?.reasons.includes('cost_budget')
        ? 'cost'
        : null
    return {
      usedTokens: c?.tokensUsed ?? 0,
      limitTokens,
      hit: reason !== null,
      reason,
    }
  }, [budgetHit, closeCriteriaQuery.data, room?.budgetTokens])
  const timelineRef = useRef<HTMLDivElement>(null)
  const threadScrollRef = useRef<HTMLDivElement>(null)
  const timeline = useMemo(
    () =>
      messages.filter(
        (m) =>
          !m.threadRootId &&
          // 计划中间步骤等内部工具记录只用于审计，不上时间线
          !(m.payload.type === 'tool' && m.payload.hidden === true),
      ),
    [messages],
  )
  /** 时间线发送者筛选：all=全部，personas=全部分身，humans=真人，其余值=分身 id */
  const [senderFilter, setSenderFilter] = useState<string>('all')
  /** 用户向上翻历史时新到达的消息数；贴底时为 0 */
  const [unseenCount, setUnseenCount] = useState(0)
  /** 是否贴底：贴底才自动跟随新内容，翻历史时不打扰 */
  const atBottomRef = useRef(true)
  const filteringTimeline = senderFilter !== 'all'
  const filteredTimeline = useMemo(() => {
    if (!filteringTimeline) return timeline
    return timeline.filter((m) => {
      if (m.senderKind === 'system') return false
      if (senderFilter === 'personas') return m.senderKind === 'persona'
      if (senderFilter === 'humans') return m.senderKind === 'human'
      return m.personaId === senderFilter
    })
  }, [timeline, senderFilter, filteringTimeline])
  /**
   * 任务聚合：同一 invokeId 的正文与工具轮归成一组。
   * 组内第一条正文是锚点；没有正文时由过程卡承载。旧消息没有 seq，保持原有并链逻辑。
   */
  const taskGrouping = useMemo(() => {
    const groups = new Map<string, InvokeGroup>()
    const groupOf = new Map<string, InvokeGroup>()
    for (const m of filteredTimeline) {
      const meta = invokeGroupMeta(m)
      if (!meta) continue
      let group = groups.get(meta.invokeId)
      if (!group) {
        group = { invokeId: meta.invokeId, rows: [], contents: [], tools: [], anchor: m }
        groups.set(meta.invokeId, group)
      }
      group.rows.push(m)
      if (m.payload.type === 'tool') group.tools.push(m)
      else group.contents.push(m)
    }
    for (const group of groups.values()) {
      group.rows.sort((a, b) => invokeSeqOf(a) - invokeSeqOf(b) || a.createdAt - b.createdAt)
      group.contents.sort((a, b) => invokeSeqOf(a) - invokeSeqOf(b) || a.createdAt - b.createdAt)
      group.tools.sort((a, b) => invokeSeqOf(a) - invokeSeqOf(b) || a.createdAt - b.createdAt)
      group.anchor = group.contents[0] ?? group.rows[0]!
      for (const m of group.rows) groupOf.set(m.id, group)
    }
    return { groups, groupOf }
  }, [filteredTimeline])
  const invokeGroups = taskGrouping.groups
  const invokeGroupOf = taskGrouping.groupOf
  /**
   * 旧消息工具调用链：以发起调用的分身正文为根，把工具记录消息与续答正文归到同一条链，
   * 时间线上只保留根气泡，链内片段嵌入气泡展示。
   * 新式任务消息已由 invokeId 聚合，这里只处理没有片段序号的旧数据。
   */
  const messageChains = useMemo(() => {
    const byId = new Map(filteredTimeline.map((m) => [m.id, m]))
    const chainOf = new Map<string, { root: MessageDto; parts: MessageDto[] }>()
    /** 分身 id → 等待续答的链（工具刚执行完） */
    const pending = new Map<string, { root: MessageDto; parts: MessageDto[] }>()
    for (const m of filteredTimeline) {
      if (invokeGroupOf.has(m.id)) continue
      if (m.type === 'tool' && m.payload.type === 'tool') {
        const parent = byId.get(m.payload.parentMessageId)
        // 只有挂在可见分身正文下的工具记录才并入气泡；父消息被静默隐藏时单独展示
        const parentVisible =
          parent !== undefined &&
          parent.senderKind === 'persona' &&
          parent.type !== 'tool' &&
          parent.type !== 'status' &&
          (parent.payload.type === 'text' || parent.payload.type === 'quote')
        let chain = parentVisible ? chainOf.get(parent.id) : undefined
        if (!chain && parentVisible && parent) {
          chain = { root: parent, parts: [] }
          chainOf.set(parent.id, chain)
        }
        if (chain) {
          chain.parts.push(m)
          chainOf.set(m.id, chain)
          if (m.personaId) pending.set(m.personaId, chain)
        }
        continue
      }
      // 真人插话打断本轮，后续分身消息不再并入旧链
      if (m.senderKind === 'human') {
        pending.clear()
        continue
      }
      if (m.payload.type !== 'text' && m.payload.type !== 'quote') continue
      const chain = m.personaId ? pending.get(m.personaId) : undefined
      if (!chain) continue
      chain.parts.push(m)
      chainOf.set(m.id, chain)
      if (m.personaId) pending.delete(m.personaId)
    }
    return chainOf
  }, [filteredTimeline, invokeGroupOf])
  const lastTimeline = filteredTimeline[filteredTimeline.length - 1]
  /** 证据卡默认收起；点正文角标时自动展开并定位 */
  const [expandedEvidences, setExpandedEvidences] = useState<Set<string>>(new Set())
  const [evidenceFocus, setEvidenceFocus] = useState<{ id: string; index: number } | null>(null)
  const toggleEvidence = useCallback((id: string) => {
    setExpandedEvidences((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])
  const focusEvidence = useCallback((id: string, index: number) => {
    setExpandedEvidences((prev) => new Set(prev).add(id))
    setEvidenceFocus({ id, index })
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document
          .getElementById(`evidence-${id}-item-${index}`)
          ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }),
    )
  }, [])

  /** 根消息、任务组、进出贴条与证据卡按时间交错；证据卡紧随触发它的真人消息 */
  const timelineItems = useMemo(() => {
    const items: Array<{ at: number; key: string; node: TimelineNode }> = [
      // 旧链内片段（工具记录、续答）不单独上时间线，随根气泡一起渲染
      ...filteredTimeline
        .filter((m) => {
          if (invokeGroupOf.has(m.id)) return false
          const chain = messageChains.get(m.id)
          return !chain || chain.root.id === m.id
        })
        .map((m) => ({ at: m.createdAt, key: `m-${m.id}`, node: { kind: 'msg' as const, msg: m } })),
      // 新式任务组只保留一个锚点：有正文时渲染正文气泡，没有正文时渲染过程卡
      ...Array.from(invokeGroups.values()).map((group) => ({
        at: group.rows[0]?.createdAt ?? group.anchor.createdAt,
        key: `g-${group.invokeId}`,
        node:
          group.contents.length > 0
            ? ({ kind: 'msg' as const, msg: group.anchor } satisfies TimelineNode)
            : ({ kind: 'process' as const, group } satisfies TimelineNode),
      })),
      // 筛选时不混入成员进出、证据卡，避免与「只看某分身」的语义打架
      ...(filteringTimeline
        ? []
        : notices.map((n) => ({
            at: n.at,
            key: `n-${n.key}`,
            node: { kind: 'notice' as const, notice: n },
          }))),
      ...(filteringTimeline
        ? []
        : evidences.map((e) => ({
            at: (messageById.get(e.triggerMessageId)?.createdAt ?? e.createdAt) + 1,
            key: `e-${e.id}`,
            node: { kind: 'evidence' as const, evidence: e },
          }))),
    ]
    return items.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))
  }, [
    filteredTimeline,
    notices,
    evidences,
    messageById,
    messageChains,
    invokeGroups,
    invokeGroupOf,
    filteringTimeline,
  ])

  /** 一条分身发言对应的证据卡：触发消息不晚于该发言的最近一张 */
  const evidenceForMessage = useCallback(
    (m: MessageDto) => {
      let found: (typeof evidences)[number] | undefined
      for (const e of evidences) {
        const trigger = messageById.get(e.triggerMessageId)
        if (trigger && trigger.createdAt <= m.createdAt) found = e
      }
      return found
    },
    [evidences, messageById],
  )
  useEffect(() => {
    const el = timelineRef.current
    if (!el || !atBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [
    lastTimeline?.id,
    (lastTimeline as { payload?: { text?: string } } | undefined)?.payload?.text,
    (lastTimeline as { payload?: { reasoning?: string } } | undefined)?.payload?.reasoning,
    notices.length,
    chainTypingPersonaId,
  ])

  /** 切换筛选后回到最新，避免停在旧位置 */
  useEffect(() => {
    atBottomRef.current = true
    setUnseenCount(0)
    const el = timelineRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [senderFilter])

  /** 翻历史时新根消息只累计提示，不抢滚动 */
  useEffect(() => {
    if (!lastTimeline || atBottomRef.current) return
    setUnseenCount((n) => n + 1)
  }, [lastTimeline?.id])

  const handleTimelineScroll = useCallback(() => {
    const el = timelineRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48
    atBottomRef.current = atBottom
    if (atBottom) setUnseenCount(0)
  }, [])

  const scrollToLatest = useCallback(() => {
    const el = timelineRef.current
    if (!el) return
    atBottomRef.current = true
    setUnseenCount(0)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [])

  const flashError = useCallback((key: string) => setError(t(key)), [t])
  useEffect(() => {
    if (!error) return
    const timer = setTimeout(() => setError(null), 4000)
    return () => clearTimeout(timer)
  }, [error])

  const scrollMessageIntoView = useCallback((targetId: string, inThread: boolean) => {
    const doScroll = () => {
      const node = document.getElementById(`msg-${targetId}`)
      const container = inThread ? threadScrollRef.current : timelineRef.current
      if (node && container) {
        container.scrollTop +=
          node.getBoundingClientRect().top - container.getBoundingClientRect().top - 80
      }
    }
    requestAnimationFrame(() => requestAnimationFrame(doScroll))
  }, [])

  const openThread = useCallback(
    async (rootId: string, pendingId?: string) => {
      if (!roomId) return
      setThreadRootOpen(rootId)
      setPopoverReplyId(null)
      try {
        const data = await api.getThread(roomId, rootId)
        upsertMessage(data.root)
        for (const r of data.replies) upsertMessage(r)
        if (pendingId) scrollMessageIntoView(pendingId, true)
        else
          requestAnimationFrame(() => {
            const el = threadScrollRef.current
            if (el) el.scrollTop = el.scrollHeight
          })
      } catch {
        // 线程加载失败不打断阅读，浮层展示本地已有内容
      }
    },
    [roomId, upsertMessage, scrollMessageIntoView],
  )

  const jumpToMessage = useCallback(
    (targetId: string) => {
      const target = messageById.get(targetId)
      if (!target) return // 不在已加载范围：静默
      // 目标被当前筛选隐藏时先放开筛选，否则点击引用/搜索命中会看不到人
      if (filteringTimeline && !filteredTimeline.some((m) => m.id === targetId)) {
        setSenderFilter('all')
      }
      setHighlightId(targetId)
      if (target.threadRootId) {
        void openThread(target.threadRootId, targetId)
      } else {
        scrollMessageIntoView(targetId, false)
      }
      window.setTimeout(
        () => setHighlightId((cur) => (cur === targetId ? null : cur)),
        2000,
      )
    },
    [messageById, openThread, scrollMessageIntoView, filteringTimeline, filteredTimeline],
  )

  /** 搜索结果发送者展示：优先复用消息解析，缺失时按成员/分身档案兜底 */
  const resolveSearchSender = useCallback(
    (m: MessageDto) => {
      const meta = resolveMeta(m.id)
      if (meta?.name) return { name: meta.name, avatarRef: meta.avatarRef }
      return {
        name: resolveName(m, members, personaById),
        avatarRef: resolveAvatar(m, members, personaById, profileQuery.data?.avatarRef ?? null),
      }
    },
    [resolveMeta, members, personaById, profileQuery.data?.avatarRef],
  )

  /**
   * 点击搜索命中：已加载直接高亮定位；未加载先补上下文，
   * 线程回复走线程浮层（浮层会自行加载根与回复）。
   */
  const jumpToSearchHit = useCallback(
    async (target: MessageDto) => {
      if (messageById.has(target.id)) {
        jumpToMessage(target.id)
        return
      }
      if (target.threadRootId) {
        setHighlightId(target.id)
        void openThread(target.threadRootId, target.id)
      } else {
        try {
          const data = await api.getMessageContext(target.roomId, target.id)
          for (const m of data.messages) upsertMessage(m)
        } catch {
          flashError('rooms.searchJumpFailed')
          return
        }
        setHighlightId(target.id)
        scrollMessageIntoView(target.id, false)
      }
      window.setTimeout(() => setHighlightId((cur) => (cur === target.id ? null : cur)), 2000)
    },
    [messageById, jumpToMessage, openThread, upsertMessage, flashError, scrollMessageIntoView],
  )

  // Esc 关闭线程浮层
  useEffect(() => {
    if (!threadRootOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThreadRootOpen(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [threadRootOpen])

  /* ------------------------------- 动作回调 ------------------------------- */

  async function submitMessage(
    text: string,
    opts: {
      refs?: string[]
      attachmentDocIds?: string[]
      replyToId?: string | null
      mentionPersonaIds?: string[]
      imageAssetIds?: string[]
      attachmentAssetIds?: string[]
    } = {},
  ): Promise<boolean> {
    if (!roomId || isClosed) return false
    try {
      const saved = await api.postMessage(roomId, {
        text,
        ...(opts.refs?.length ? { refs: opts.refs } : {}),
        ...(opts.attachmentDocIds?.length
          ? { attachmentDocIds: opts.attachmentDocIds }
          : {}),
        ...(opts.replyToId ? { replyToId: opts.replyToId } : {}),
        ...(opts.mentionPersonaIds?.length
          ? { mentionPersonaIds: opts.mentionPersonaIds }
          : {}),
        ...(opts.imageAssetIds?.length ? { imageAssetIds: opts.imageAssetIds } : {}),
        ...(opts.attachmentAssetIds?.length
          ? { attachmentAssetIds: opts.attachmentAssetIds }
          : {}),
      })
      upsertMessage(saved)
      return true
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
      return false
    }
  }

  /** 录完语音：先上传拿转写稿，转写稿回填输入框，音频随后随消息一起提交 */
  async function handleVoiceCaptured(blob: Blob) {
    if (!roomId || isClosed) return
    setVoiceBusy(true)
    try {
      const out = await api.uploadAudio(roomId, blob)
      setVoiceAssetId(out.assetId)
      if (out.transcript) setDraft(out.transcript)
      if (out.asrErrorKey) flashError(out.asrErrorKey)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setVoiceBusy(false)
    }
  }

  async function handleSend(mentionIds: string[] = []) {
    const text = draft.trim()
    const hasImages = selectedImageAssetIds.length > 0
    const hasVoice = Boolean(voiceAssetId)
    const mediaAssetIds = [
      ...(voiceAssetId ? [voiceAssetId] : []),
      ...(videoAssetId ? [videoAssetId] : []),
    ]
    if ((!text && !hasImages && !hasVoice && !videoAssetId) || !roomId || isClosed) return
    setDraft('')
    const ok = await submitMessage(text || '', {
      refs: quoteTargetId ? [quoteTargetId] : undefined,
      attachmentDocIds: attachments.map((a) => a.docId),
      replyToId: replyTargetId,
      mentionPersonaIds: mentionIds,
      imageAssetIds: hasImages ? selectedImageAssetIds : undefined,
      attachmentAssetIds: mediaAssetIds.length > 0 ? mediaAssetIds : undefined,
    })
    if (ok) {
      setQuoteTargetId(null)
      setReplyTargetId(null)
      setAttachments([])
      setSelectedImageAssetIds([])
      setVoiceAssetId(null)
      setVideoAssetId(null)
    } else {
      setDraft(text)
    }
  }

  /** 提交旁观批注：成功即关闭弹窗，列表由 comment.created 广播补齐 */
  async function submitComment(text: string) {
    if (!roomId || isClosed) return
    setCommentBusy(true)
    setCommentError(null)
    try {
      await api.postComment(roomId, text)
      setCommentOpen(false)
    } catch (err) {
      setCommentError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setCommentBusy(false)
    }
  }

  /** 上传聊天图片到资产服务，成功把 assetId 加进待发送列表 */
  async function handleUploadImage(file: File) {
    if (isClosed || imageUploading) return
    if (selectedImageAssetIds.length >= 3) {
      flashError('message.maxImages')
      return
    }
    setImageUploading(true)
    try {
      const res = await api.uploadChatImage(file)
      setSelectedImageAssetIds((prev) => [...prev, res.id].slice(0, 3))
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setImageUploading(false)
    }
  }

  function handleRemoveImage(assetId: string) {
    setSelectedImageAssetIds((prev) => prev.filter((id) => id !== assetId))
  }

  /** 上传聊天视频；未配置可读视频的分身会在自动应答里被静默跳过 */
  async function handleUploadVideo(file: File) {
    if (isClosed || videoUploading) return
    setVideoUploading(true)
    try {
      const res = await api.uploadVideo(roomId!, file, file.name)
      setVideoAssetId(res.assetId)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setVideoUploading(false)
    }
  }

  async function handleInvoke(target: 'all' | string) {
    if (!roomId || isClosed) return
    try {
      await api.invoke(
        roomId,
        target === 'all' ? { target: 'all' } : { target: 'personas', personaIds: [target] },
      )
    } catch (err) {
      if (err instanceof ApiError && err.messageKey === 'room.budgetExceeded') {
        flashError('rooms.budgetExceeded')
      } else {
        flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
      }
    }
  }

  async function handleAbort() {
    if (!roomId) return
    // 先本地收口：点击瞬间就停住气泡与"正在输入"，不等服务端回包
    abortLocal()
    try {
      await api.abort(roomId)
    } catch {
      // 中止失败不打断界面，进行中的流会随连接状态自然收口
    }
  }

  /** 计划卡停止：只中止本次受理，计划由服务端标记为 abandoned 后回写卡片 */
  async function handleStopPlan(invokeId: string) {
    if (!roomId) return
    try {
      await api.abort(roomId, invokeId)
    } catch {
      // 计划已结束或消息已撤回时中止会失败，交给后续 message.updated 收口
    }
  }

  function handleClose() {
    if (!roomId) return
    setConfirmError(null)
    setClosePending(true)
  }

  async function confirmClose() {
    if (!roomId || confirmBusy) return
    setConfirmBusy(true)
    setConfirmError(null)
    try {
      const detail = await api.closeRoom(roomId)
      setRoom(detail.room)
      setClosePending(false)
      void queryClient.invalidateQueries({ queryKey: ['rooms'] })
    } catch (err) {
      setConfirmError(t(err instanceof ApiError ? err.messageKey : 'error.generic'))
    } finally {
      setConfirmBusy(false)
    }
  }

  // 自由模式应答方式：串行接龙(round) / 并行齐答(parallel) / 不自动(off)
  async function handleReplyModeChange(mode: 'round' | 'parallel' | 'off') {
    if (!roomId || !room) return
    try {
      const detail = await api.patchRoom(roomId, { settings: { autoReply: mode } })
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  // 协作编排：并行取人上限、总结分身、会议策略与批量点名上限，逐字段提交
  async function patchCollaborationSettings(patch: RoomSettings) {
    if (!roomId || !room) return
    try {
      const detail = await api.patchRoom(roomId, { settings: patch })
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  // 工作区自动检索：只切开关，预算仍由模型配置决定
  async function handleAutoRetrievalChange() {
    if (!roomId || !room) return
    try {
      const detail = await api.patchRoom(roomId, {
        settings: { autoRetrieval: room.settings.autoRetrieval === false },
      })
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  // 外部工具总开关：关闭后提示词不再注入工具清单，模型也不会发起调用
  async function handleToolsEnabledChange() {
    if (!roomId || !room) return
    try {
      const detail = await api.patchRoom(roomId, {
        settings: { toolsEnabled: room.settings.toolsEnabled === false },
      })
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  // 运行日志诊断：只读运行日志与失败记录，服务端脱敏并按预算截断；仅管理员可用
  async function handleDiagnosticsChange() {
    if (!roomId || !room) return
    try {
      const detail = await api.patchRoom(roomId, {
        settings: { diagnostics: { enabled: room.settings.diagnostics?.enabled !== true } },
      })
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  // 工具额度：单条发言最多几轮、每轮最多几个调用；缺省值由服务端补齐
  async function handleToolLimitChange(patch: { maxRounds?: number; calls?: number }) {
    if (!roomId || !room) return
    try {
      const detail = await api.patchRoom(roomId, {
        settings: {
          ...(patch.maxRounds !== undefined ? { toolMaxRounds: patch.maxRounds } : {}),
          ...(patch.calls !== undefined ? { toolCallsPerRound: patch.calls } : {}),
        },
      })
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  // 计划级预算：整个计划的工具轮与总时长，跨步骤共享
  async function handlePlanBudgetChange(patch: { toolRounds?: number; durationMinutes?: number }) {
    if (!roomId || !room) return
    try {
      const detail = await api.patchRoom(roomId, {
        settings: {
          ...(patch.toolRounds !== undefined ? { planToolMaxRounds: patch.toolRounds } : {}),
          ...(patch.durationMinutes !== undefined
            ? { planMaxDurationMinutes: patch.durationMinutes }
            : {}),
        },
      })
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  // 命令执行（shell）配置：settings.shell 是整块覆盖，改任一字段都要带上现有值
  async function patchShellSettings(patch: Partial<RoomShellSettings>): Promise<boolean> {
    if (!roomId || !room) return false
    setShellBusy(true)
    try {
      const detail = await api.patchRoom(roomId, {
        settings: { shell: { ...(room.settings.shell ?? {}), ...patch } },
      })
      setRoom(detail.room)
      return true
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
      return false
    } finally {
      setShellBusy(false)
    }
  }

  async function handleShellToggle() {
    await patchShellSettings({ enabled: room?.settings.shell?.enabled !== true })
  }

  async function handleShellPolicyChange(policy: NonNullable<RoomShellSettings['policy']>) {
    await patchShellSettings({ policy })
  }

  async function bindWorkspace(path: string) {
    if (!roomId) return
    setShellBusy(true)
    try {
      const detail = await api.bindRoomWorkspace(roomId, path)
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setShellBusy(false)
    }
  }

  // 桌面端弹系统目录选择器；网页端没有原生能力，退回手动输入
  async function handlePickWorkspace() {
    if (!roomId || !isTauriRuntime()) return
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const picked = await invoke<string | null>('pick_directory')
      if (picked) await bindWorkspace(picked)
    } catch (err) {
      console.error('[pick_directory]', err)
      flashError('error.generic')
    }
  }

  async function handleUnbindWorkspace() {
    if (!roomId) return
    setShellBusy(true)
    try {
      const detail = await api.unbindRoomWorkspace(roomId)
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setShellBusy(false)
    }
  }

  async function handleCreateBoard() {
    if (!roomId) return
    const content = boardDraft.trim()
    if (!content) return
    const [kind, ref] = boardAssignee.split(':')
    const input: BoardCreateRequest = {
      content,
      ...(kind === 'account' && ref
        ? { assigneeKind: 'account' as const, assigneeRef: ref }
        : {}),
      ...(kind === 'seat_role' && ref
        ? { assigneeKind: 'seat_role' as const, assigneeRef: ref }
        : {}),
    }
    setBoardDraft('')
    try {
      await api.createBoardItem(roomId, input)
      setBoardAssignee('')
    } catch (err) {
      setBoardDraft(content)
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  async function handleUploadDoc(file: File) {
    if (!roomId) return
    setDocUploading(true)
    try {
      const { doc } = await api.uploadRoomDoc(roomId, file)
      await queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
      await queryClient.invalidateQueries({ queryKey: ['vector-index', roomId] })
      if (doc.status === 'failed') flashError('rooms.workspaceScanned')
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setDocUploading(false)
    }
  }

  /** 手写文本补充工作区 */
  async function handleSubmitDocText(title: string, text: string) {
    if (!roomId) return
    setDocTextBusy(true)
    try {
      await api.createRoomDocText(roomId, { title, text })
      await queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
      await queryClient.invalidateQueries({ queryKey: ['vector-index', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setDocTextBusy(false)
    }
  }

  /** 发言附件：先落进房间工作区，成功后挂到待发送消息上 */
  async function handleAttachFiles(files: File[]) {
    if (!roomId) return
    // 访客可以发图片（走 /api/assets/images），但不能上传工作区文档（服务端要求账号）
    if (isVisitor) {
      flashError('rooms.visitorNoFiles')
      return
    }
    setAttachUploading(true)
    try {
      for (const file of files) {
        const { doc } = await api.uploadRoomDoc(roomId, file)
        if (doc.status === 'failed') {
          flashError('rooms.workspaceScanned')
          continue
        }
        setAttachments((prev) =>
          prev.some((a) => a.docId === doc.id)
            ? prev
            : [...prev, { docId: doc.id, title: doc.title }],
        )
      }
      await queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
      await queryClient.invalidateQueries({ queryKey: ['vector-index', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setAttachUploading(false)
    }
  }

  /** 拖拽文件进聊天窗口：默认上传到工作区，成功后挂到本条发言 */
  const canDropFiles = !isVisitor && !isClosed

  function dragHasFiles(e: DragEvent<HTMLElement>): boolean {
    return e.dataTransfer.types.includes('Files')
  }

  function onChatDragEnter(e: DragEvent<HTMLElement>) {
    if (!dragHasFiles(e)) return
    e.preventDefault()
    if (!canDropFiles) return
    dragDepth.current += 1
    setDragActive(true)
  }

  function onChatDragOver(e: DragEvent<HTMLElement>) {
    if (!dragHasFiles(e)) return
    // 必须阻止默认行为，否则浏览器会直接打开被拖入的文件
    e.preventDefault()
    e.dataTransfer.dropEffect = canDropFiles ? 'copy' : 'none'
  }

  function onChatDragLeave(e: DragEvent<HTMLElement>) {
    if (!dragHasFiles(e)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragActive(false)
  }

  function onChatDrop(e: DragEvent<HTMLElement>) {
    if (!dragHasFiles(e)) return
    e.preventDefault()
    dragDepth.current = 0
    setDragActive(false)
    if (!canDropFiles) return
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    // 图片进聊天，其余进工作区——与 Composer 拖放区保持同一套分流规则，
    // 否则拖 PNG 会走到工作区上传并被服务端以 workspace.notText / 415 拒掉
    const images = files.filter((f) => f.type.startsWith('image/'))
    const docs = files.filter((f) => !f.type.startsWith('image/'))
    if (docs.length > 0) void handleAttachFiles(docs)
    images.forEach((img) => void handleUploadImage(img))
  }

  async function togglePinDoc(doc: RoomDocDto) {
    if (!roomId) return
    try {
      await api.patchRoomDoc(roomId, doc.id, { pinned: !doc.pinned })
      await queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  function deleteDoc(doc: RoomDocDto) {
    if (!roomId) return
    setConfirmError(null)
    setDocPending(doc)
  }

  async function confirmDeleteDoc() {
    if (!roomId || !docPending || confirmBusy) return
    setConfirmBusy(true)
    setConfirmError(null)
    try {
      await api.deleteRoomDoc(roomId, docPending.id)
      await queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
      await queryClient.invalidateQueries({ queryKey: ['vector-index', roomId] })
      setDocPending(null)
    } catch (err) {
      setConfirmError(t(err instanceof ApiError ? err.messageKey : 'error.generic'))
    } finally {
      setConfirmBusy(false)
    }
  }

  async function viewDoc(doc: RoomDocDto) {
    if (!roomId) return
    try {
      if (doc.mime === XLSX_MIME) {
        // 表格走服务端解析，前端只渲染受限行列
        const preview = await api.getRoomDocSheets(roomId, doc.id)
        setDocPreview({
          title: roomDocFileName(doc),
          text: '',
          mime: doc.mime,
          sheets: preview.sheets,
          sheetsTruncated: preview.truncated,
        })
        return
      }
      const text = await api.getRoomDocRaw(roomId, doc.id)
      setDocPreview({ title: roomDocFileName(doc), text, mime: doc.mime })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  /** 房主手动重建本房间的语义索引 */
  async function rebuildVectorIndex() {
    if (!roomId) return
    setVectorIndexRebuilding(true)
    try {
      await api.rebuildVectorIndex(roomId)
      await queryClient.invalidateQueries({ queryKey: ['vector-index', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setVectorIndexRebuilding(false)
    }
  }

  /** 真人指令写作：写作席位生成后直接落盘，无需二次确认 */
  async function handleAiWrite(instruction: string) {
    if (!roomId) return
    setAiWriteBusy(true)
    setAiWriteError(null)
    try {
      await api.aiWriteRoomDoc(roomId, { instruction })
      await queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
      setAiWriteOpen(false)
    } catch (err) {
      setAiWriteError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setAiWriteBusy(false)
    }
  }

  /** 分身自判写作：只有房主确认后才真正写入工作区 */
  async function confirmWriteProposal(proposal: WriteProposalDto) {
    if (!roomId) return
    setProposalBusy(true)
    setProposalError(null)
    try {
      await api.confirmWriteProposal(roomId, proposal.id)
      await queryClient.invalidateQueries({ queryKey: ['room-docs', roomId] })
    } catch (err) {
      setProposalError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setProposalBusy(false)
    }
  }

  async function cancelWriteProposal(proposal: WriteProposalDto) {
    if (!roomId) return
    setProposalBusy(true)
    setProposalError(null)
    try {
      await api.cancelWriteProposal(roomId, proposal.id)
    } catch (err) {
      setProposalError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setProposalBusy(false)
    }
  }

  /** 全局配置提案：仅持 admin.settings 的管理员可确认，确认后服务端立即写入 */
  async function confirmConfigProposal(proposal: ConfigProposalDto) {
    if (!roomId) return
    setConfigBusy(true)
    setConfigError(null)
    try {
      await api.confirmConfigProposal(roomId, proposal.id)
    } catch (err) {
      setConfigError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setConfigBusy(false)
    }
  }

  async function cancelConfigProposal(proposal: ConfigProposalDto) {
    if (!roomId) return
    setConfigBusy(true)
    setConfigError(null)
    try {
      await api.cancelConfigProposal(roomId, proposal.id)
    } catch (err) {
      setConfigError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setConfigBusy(false)
    }
  }

  /** 确认定时任务提案：提交弹窗里的最终配置，服务端校验后写库 */
  async function confirmTaskProposal(proposal: TaskProposalDto, body: TaskProposalConfirm) {
    if (!roomId) return
    setTaskBusy(true)
    setTaskError(null)
    try {
      await api.confirmTaskProposal(roomId, proposal.id, body)
      void queryClient.invalidateQueries({ queryKey: ['room-tasks', roomId] })
    } catch (err) {
      setTaskError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setTaskBusy(false)
    }
  }

  async function cancelTaskProposal(proposal: TaskProposalDto) {
    if (!roomId) return
    setTaskBusy(true)
    setTaskError(null)
    try {
      await api.cancelTaskProposal(roomId, proposal.id)
    } catch (err) {
      setTaskError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setTaskBusy(false)
    }
  }

  /** 让执行人分身提议审阅人：一次静默调用，只回一条建议 */
  async function suggestTaskReviewer(
    proposal: TaskProposalDto,
  ): Promise<TaskReviewerSuggestion | null> {
    if (!roomId) return null
    return api.suggestTaskReviewer(roomId, proposal.id)
  }

  const patchBoard = useCallback(
    async (itemId: string, patch: { status: BoardItemDto['status'] }) => {
      if (!roomId) return
      try {
        await api.patchBoardItem(roomId, itemId, patch)
      } catch (err) {
        flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
      }
    },
    [roomId, flashError],
  )

  /** 摘要草稿 ↔ 三段式正文：分歧每行"一方：观点"，无冒号时 party 留空，展示层补本地化称呼 */
  function draftToBody(): SummaryBody {
    const lines = (s: string) =>
      s.split('\n').map((x) => x.trim()).filter(Boolean)
    const disagreements = lines(summaryDraft.disagreements).map((line) => {
      const m = line.match(/^([^:：]+)[:：]([\s\S]+)$/)
      return m
        ? { party: m[1]!.trim().slice(0, 200), claim: m[2]!.trim().slice(0, 2000) }
        : { party: '', claim: line.slice(0, 2000) }
    })
    return {
      facts: lines(summaryDraft.facts).map((x) => x.slice(0, 2000)),
      disagreements,
      openQuestions: lines(summaryDraft.openQuestions).map((x) => x.slice(0, 2000)),
    }
  }

  function startSummaryEdit() {
    clearSummaryError()
    setSummaryDraft({
      facts: (summary?.body.facts ?? []).join('\n'),
      disagreements: (summary?.body.disagreements ?? [])
        .map((d) => (d.party ? `${d.party}：${d.claim}` : d.claim))
        .join('\n'),
      openQuestions: (summary?.body.openQuestions ?? []).join('\n'),
    })
    setSummaryEditing(true)
  }

  async function saveSummaryEdit() {
    if (!roomId || summaryBusy) return
    setSummaryBusy(true)
    try {
      await api.editSummary(roomId, { body: draftToBody() })
      await queryClient.invalidateQueries({ queryKey: ['summary', roomId] })
      setSummaryEditing(false)
      clearSummaryError()
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setSummaryBusy(false)
    }
  }

  async function refreshSummary() {
    if (!roomId || summaryBusy) return
    setSummaryBusy(true)
    clearSummaryError()
    try {
      await api.refreshSummary(roomId)
      await queryClient.invalidateQueries({ queryKey: ['summary', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setSummaryBusy(false)
    }
  }

  async function draftDecision() {
    if (!roomId || decisionsBusy) return
    setDecisionsBusy(true)
    try {
      await api.draftDecision(roomId)
      setRightTab('decisions')
      await queryClient.invalidateQueries({ queryKey: ['decisions', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setDecisionsBusy(false)
    }
  }

  async function objectDecision(decisionId: string) {
    if (!roomId || decisionsBusy) return
    const content = (objectionDrafts[decisionId] ?? '').trim()
    if (!content) return
    setDecisionsBusy(true)
    try {
      await api.objectDecision(roomId, decisionId, { content })
      setObjectionDrafts((prev) => ({ ...prev, [decisionId]: '' }))
      await queryClient.invalidateQueries({ queryKey: ['decisions', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setDecisionsBusy(false)
    }
  }

  async function signDecision(decisionId: string) {
    if (!roomId) return
    // 起草/异议/签字共用忙碌位：占线时明确告知，避免"点了没反应"
    if (decisionsBusy) {
      flashError('rooms.decisionBusy')
      return
    }
    setDecisionsBusy(true)
    try {
      await api.signDecision(roomId, decisionId)
      await queryClient.invalidateQueries({ queryKey: ['decisions', roomId] })
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setDecisionsBusy(false)
    }
  }

  async function changeSeat(memberId: string, seatRole: SeatRole | null) {
    if (!roomId || seatBusy) return
    setSeatBusy(true)
    try {
      await api.setMemberSeat(roomId, memberId, seatRole)
      // 同房同席唯一：服务端可能卸任了其他人，直接重取详情对齐
      const detail = await api.getRoom(roomId)
      setMembers(detail.members)
      setRoom(detail.room)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setSeatBusy(false)
    }
  }

  async function invitePersona(personaId: string) {
    if (!roomId || inviteBusyId) return
    setInviteBusyId(personaId)
    setInviteError(null)
    try {
      const res = await api.addRoomPersona(roomId, personaId)
      setMembers(res.members)
    } catch (err) {
      setInviteError(t(err instanceof ApiError ? err.messageKey : 'error.generic'))
    } finally {
      setInviteBusyId(null)
    }
  }

  async function confirmKick() {
    if (!roomId || !kickTarget || kickBusy) return
    setKickBusy(true)
    try {
      const res = await api.kickMember(roomId, kickTarget.id)
      setMembers(res.members)
      setKickTarget(null)
    } catch (err) {
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setKickBusy(false)
    }
  }

  async function togglePin(messageId: string, pinned: boolean) {
    if (!roomId) return
    // 乐观更新，WS 事件会做权威对齐
    setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, pinned } : m)))
    try {
      await api.pinMessage(roomId, messageId, pinned)
    } catch (err) {
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, pinned: !pinned } : m)))
      flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
    }
  }

  /** 花/茄：无数量限制，连点连送；同 msg+kind 串行落账防回包乱序 */
  function sendReaction(messageId: string, kind: ReactionKind) {
    if (!roomId) return
    const lockKey = `${messageId}:${kind}`
    setReactions((prev) => ({
      ...prev,
      [messageId]: {
        flower: prev[messageId]?.flower ?? 0,
        tomato: prev[messageId]?.tomato ?? 0,
        [kind]: (prev[messageId]?.[kind] ?? 0) + 1,
      },
    }))

    const task = (reactionChainRef.current.get(lockKey) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const res = await api.putReaction(roomId, messageId, kind)
        setReactions((prev) => ({ ...prev, [messageId]: res }))
      })
      .catch((err: unknown) => {
        setReactions((prev) => ({
          ...prev,
          [messageId]: {
            flower: prev[messageId]?.flower ?? 0,
            tomato: prev[messageId]?.tomato ?? 0,
            [kind]: Math.max(0, (prev[messageId]?.[kind] ?? 0) - 1),
          },
        }))
        flashError(err instanceof ApiError ? err.messageKey : 'error.generic')
      })
    reactionChainRef.current.set(lockKey, task)
    void task.finally(() => {
      if (reactionChainRef.current.get(lockKey) === task) {
        reactionChainRef.current.delete(lockKey)
      }
    })
  }

  const seatRoleLabel = useCallback(
    (role: string): string => {
      const key =
        role === 'facilitator'
          ? 'rooms.seatFacilitator'
          : role === 'clerk'
            ? 'rooms.seatClerk'
            : role === 'draftsperson'
              ? 'rooms.seatDraftsperson'
              : null
      return key ? t(key) : role
    },
    [t],
  )

  /** 待办指派人显示名：席位职能走职能名，账号走成员名 */
  const boardAssigneeName = useCallback(
    (item: BoardItemDto): string | null => {
      if (!item.assigneeKind || !item.assigneeRef) return null
      if (item.assigneeKind === 'seat_role') return seatRoleLabel(item.assigneeRef)
      return members.find((m) => m.id === item.assigneeRef)?.displayName ?? item.assigneeRef
    },
    [members, seatRoleLabel],
  )

  /** 待办提出人：真人记成员 id，分身记 persona id */
  const boardRaisedByName = useCallback(
    (item: BoardItemDto): string | null => {
      const member = members.find(
        (m) => m.id === item.raisedBy || m.personaId === item.raisedBy,
      )
      return member?.displayName ?? null
    },
    [members],
  )

  /** 手动新增时的指派人选项：成员账号 + 在席职能 */
  const boardAssigneeOptions = useMemo(() => {
    const options = [{ value: '', label: t('rooms.boardAssigneeNone') }]
    for (const member of members) {
      options.push({ value: `account:${member.id}`, label: member.displayName })
    }
    const seenRoles = new Set<string>()
    for (const member of members) {
      if (!member.seatRole || seenRoles.has(member.seatRole)) continue
      seenRoles.add(member.seatRole)
      options.push({
        value: `seat_role:${member.seatRole}`,
        label: `${t('rooms.boardSeatOption')}：${seatRoleLabel(member.seatRole)}`,
      })
    }
    return options
  }, [members, seatRoleLabel, t])

  /* ------------------------------- 派生数据 ------------------------------- */

  /** 侧栏角标只统计未处理事项 */
  const activeBoardCount = useMemo(
    () => board.filter((item) => item.status !== 'decided').length,
    [board],
  )

  const personaMembers = members.filter((m) => m.memberKind === 'persona' && m.personaId)
  /** 写作执行席位：起草人 → 书记 → 主持人，至少配置一个才开放写作入口 */
  const hasWriterSeat = personaMembers.some(
    (m) => m.seatRole === 'draftsperson' || m.seatRole === 'clerk' || m.seatRole === 'facilitator',
  )
  const canAiWrite =
    isMeetingRoom && !isVisitor && !isClosed && Boolean(auth?.user) && hasWriterSeat
  /** 分身自判提案：仅房主看到确认弹窗，关掉后不再打扰 */
  const pendingProposal = isHost
    ? (writeProposals.find((p) => p.id !== proposalDismissed) ?? null)
    : null
  /** 配置提案只对持 admin.settings 的账号弹审批卡；其他在席者不被打扰 */
  const canManageConfig = Boolean(auth?.user) && hasPermission(auth, 'admin.settings')
  const pendingConfigProposal = canManageConfig
    ? (configProposals.find((p) => p.id !== configDismissed) ?? null)
    : null
  /** 任务提案沿用同一权限门控：只有能改配置的账号会看到确认卡 */
  const pendingTaskProposal = canManageConfig
    ? (taskProposals.find((p) => p.id !== taskDismissed) ?? null)
    : null
  /** 定时任务面板与手动运行沿用配置权限：房主或持 admin.settings 的账号 */
  const canManageTasks = isHost || canManageConfig
  const taskPersonaOptions = personaMembers
    .filter((m) => m.personaId)
    .map((m) => ({ id: m.personaId as string, name: m.displayName }))
  const humanMember = members.find((m) => m.memberKind === 'human')
  const speakNames = queue.speak
    .map((pid) => personaMembers.find((m) => m.personaId === pid)?.displayName)
    .filter((n): n is string => Boolean(n))
  const handEntries = queue.hands
    .map((id) => ({ id, name: members.find((m) => m.id === id)?.displayName ?? id }))
  const myHandRaised = humanMember ? queue.hands.includes(humanMember.id) : false
  /** 自己的席位 id：账号按 user 匹配，访客直接用会话席位 */
  const selfUserId = auth?.user?.id ?? null
  const selfMemberId =
    (selfUserId ? members.find((m) => m.userId === selfUserId)?.id : null) ??
    auth?.memberId ??
    null

  /** 右栏功能页签：工作区与成员对所有可见房间的成员开放；会议模式额外开放席位/摘要/决议 */
  const railTabs: RailTab[] = [
    { key: 'workspace', icon: FolderOpen, label: t('rooms.workspace'), badge: roomDocs.length },
    { key: 'members', icon: Users, label: t('rooms.members') },
    // 成本看板对房内所有可见角色开放（与预算用量接口的可见性一致）
    { key: 'usage', icon: ChartNoAxesColumn, label: t('rooms.usage') },
    // 定时任务面板：房主与能改配置的账号可见，普通成员看不到入口
    ...(canManageTasks
      ? [{ key: 'tasks' as const, icon: CalendarClock, label: t('rooms.tasks') }]
      : []),
    // 旁观批注仅议事模式开放；在席访客同样可见可写
    ...(isMeetingRoom
      ? [
          {
            key: 'comments' as const,
            icon: MessageSquarePlus,
            label: t('rooms.comments'),
            badge: comments.length,
          },
        ]
      : []),
    ...(isVisitor
      ? []
      : [
          ...(isMeetingRoom
            ? [{ key: 'board' as const, icon: ListTodo, label: t('rooms.board'), badge: activeBoardCount }]
            : []),
          ...(isMeetingRoom
            ? [
                { key: 'seats' as const, icon: UserCog, label: t('rooms.seats') },
                { key: 'summary' as const, icon: ScrollText, label: t('rooms.summary') },
                { key: 'decisions' as const, icon: FileSignature, label: t('rooms.decisions'), badge: decisions.length },
              ]
            : []),
          ...(isHost
            ? [
                {
                  key: 'config' as const,
                  icon: SlidersHorizontal,
                  label: t('rooms.tableConfig'),
                },
              ]
            : []),
        ]),
  ]

  const chipTargetId = quoteTargetId ?? replyTargetId
  const chipMeta = chipTargetId ? resolveMeta(chipTargetId) : undefined
  const composerChip: ComposerChip | null =
    chipTargetId && chipMeta
      ? { kind: quoteTargetId ? 'quote' : 'reply', name: chipMeta.name }
      : null

  const threadRoot = threadRootOpen ? messageById.get(threadRootOpen) : undefined
  const threadReplies = useMemo(
    () =>
      threadRootOpen
        ? messages.filter((m) => m.threadRootId === threadRootOpen).sort((a, b) => a.createdAt - b.createdAt)
        : [],
    [messages, threadRootOpen],
  )

  /** 提交房间口令：通过后服务端在该会话记解锁，重取详情即可进入 */
  const submitRoomPassword = async (password: string) => {
    if (!roomId) return
    setPasswordBusy(true)
    setPasswordError(null)
    try {
      await api.verifyRoomPassword(roomId, password)
      await detailQuery.refetch()
    } catch (err) {
      setPasswordError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setPasswordBusy(false)
    }
  }

  /** 房主设置/更换（非空）或清除（null）房间入口口令 */
  const submitRoomPasswordChange = async (password: string | null) => {
    if (!roomId) return
    setPwManageBusy(true)
    setPwManageError(null)
    try {
      const detail = await api.patchRoom(roomId, { password })
      setRoom(detail.room)
      setPwManageOpen(false)
    } catch (err) {
      setPwManageError(err instanceof ApiError ? err.messageKey : 'error.generic')
    } finally {
      setPwManageBusy(false)
    }
  }

  if (passwordRequired) {
    return (
      <RoomPasswordGate
        busy={passwordBusy}
        errorKey={passwordError}
        onSubmit={(password) => void submitRoomPassword(password)}
      />
    )
  }

  if (detailQuery.isLoading && !room) {
    return <p className="text-sm text-secondary">{t('common.loading')}</p>
  }
  if (detailQuery.isError || !room || !roomId) {
    return (
      <EmptyState
        icon={<MessagesSquare size={32} strokeWidth={1.25} />}
        text={t('rooms.notFound')}
        action={
          !isVisitor ? (
            <Link to="/">
              <Button variant="secondary">{t('rooms.backToList')}</Button>
            </Link>
          ) : undefined
        }
      />
    )
  }

  /** 分身消息标签：坐职能席显示其身份（主持人/秘书/起草人），否则为通用「分身」 */
  const personaSeatLabel = (personaId: string | null): string => {
    const role = personaId
      ? members.find((mm) => mm.personaId === personaId)?.seatRole
      : null
    if (role === 'facilitator') return t('rooms.seatFacilitator')
    if (role === 'clerk') return t('rooms.seatClerk')
    if (role === 'draftsperson') return t('rooms.seatDraftsperson')
    return t('rooms.personaLabel')
  }

  const bubbleCommon = {
    members,
    personaById,
    humanAvatar: profileQuery.data?.avatarRef ?? null,
    resolvePersonaLabel: personaSeatLabel,
  }

  // @ 候选：在席分身 + 尚未挂到本条消息的工作区文件
  const mentionables: Mentionable[] = [
    ...personaMembers
      .filter((m) => m.personaId !== null)
      .map((m) => ({
        id: m.personaId as string,
        name: m.displayName,
        avatarRef: m.personaId ? avatarOfPersona(m.personaId) : null,
        kind: 'persona' as const,
      })),
    // 访客不可加附件，因此也不把工作区文件列进候选
    ...(isVisitor
      ? []
      : roomDocs
          .filter(
            (doc) => doc.status === 'ready' && !attachments.some((a) => a.docId === doc.id),
          )
          .map((doc) => ({
            id: doc.id,
            name: roomDocFileName(doc),
            avatarRef: null,
            kind: 'doc' as const,
          }))),
  ]
  const replyMode: ReplyMode = room.settings.autoReply ?? 'round'
  const chainTypingMember = chainTypingPersonaId
    ? personaMembers.find((m) => m.personaId === chainTypingPersonaId)
    : undefined
  const chainTyping = chainTypingMember
    ? {
        name: chainTypingMember.displayName,
        avatarRef: avatarOfPersona(chainTypingPersonaId!),
      }
    : null

  return (
    <div className="flex h-dvh min-w-0 bg-page">
      {/* 中列：头部 + 发言时间线 + 输入 */}
      <main
        className="relative flex h-dvh min-w-0 flex-1 flex-col"
        onDragEnter={onChatDragEnter}
        onDragOver={onChatDragOver}
        onDragLeave={onChatDragLeave}
        onDrop={onChatDrop}
      >
        {/* 拖入文件时的落点提示：松手即上传到工作区 */}
        {dragActive ? (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-page/75 p-6">
            <div className="rounded-card border-2 border-dashed border-accent bg-surface px-5 py-4 text-[13px] text-secondary shadow-card">
              {t('rooms.dropToUpload')}
            </div>
          </div>
        ) : null}
        <RoomHeader
          roomId={roomId}
          title={room.title || t('rooms.untitled')}
          departmentLabel={departmentLabel}
          isClosed={isClosed}
          connected={connected}
          personaMembers={personaMembers}
          personaById={personaById}
          presence={presence}
          streamingCount={streamingCount > 0 || invokeBusy ? 1 : 0}
          budget={budgetView}
          isGuest={isVisitor}
          isHost={isHost}
          canInvite={canInvite}
          canExport={canExport}
          passwordSet={room.passwordSet}
          rightRailOpen={rightTab !== null}
          onManageInvite={() => setInviteOpen(true)}
          onManagePassword={() => {
            setPwManageError(null)
            setPwManageOpen(true)
          }}
          onSearch={() => setSearchOpen(true)}
          onOpenWorkspace={() => setRightTab('workspace')}
          onOpenMembers={() => setRightTab('members')}
          workspaceBadge={roomDocs.length}
          onInvokePersona={(id) => void handleInvoke(id)}
          onAbort={() => void handleAbort()}
          onClose={() => void handleClose()}
          onExportError={flashError}
        />

        {/* 工具执行中的常驻条：长任务不在视野里时也能知道分身还在干活 */}
        {runningTools.length > 0 ? (
          <div className="flex items-center gap-2 border-b px-4 py-2 text-xs text-secondary">
            <Spinner />
            <span>{t('tools.runningBanner', { tool: runningTools[0]!.tool })}</span>
            {runningTools.length > 1 ? (
              <span className="text-tertiary">
                {t('tools.runningMore', { n: runningTools.length - 1 })}
              </span>
            ) : null}
            <span className="ml-auto tabular-nums text-tertiary">
              {t('tools.runningFor', {
                s: runningTools[0]!.startedAt
                  ? Math.max(0, Math.floor((toolClock - runningTools[0]!.startedAt) / 1000))
                  : 0,
              })}
            </span>
          </div>
        ) : null}

        {/* 工具轮之间的空档：工具卡已显示"完成"，但整条发言还没结束 */}
        {invokeBusy && runningTools.length === 0 && streamingCount === 0 ? (
          <div className="flex items-center gap-2 border-b px-4 py-2 text-xs text-secondary">
            <Spinner />
            <span>{t('tools.continuing')}</span>
          </div>
        ) : null}
        {/* 发言队列与举手：议事模式专有，自由讨论房间不显示 */}
        {isMeetingRoom ? <QueueBar speakNames={speakNames} handEntries={handEntries} /> : null}

        {/* 时间线筛选：按发送者类型或具体分身收窄 */}
        {timeline.length > 0 ? (
          <div className="hidden items-center gap-2 border-b border-line px-3 py-1.5 sm:px-6 lg:flex">
            <Filter size={12} strokeWidth={1.6} className="shrink-0 text-tertiary" />
            <Select
              value={senderFilter}
              onChange={(e) => setSenderFilter(e.target.value)}
              aria-label={t('rooms.senderFilter')}
              className="h-7 w-40 shrink-0 rounded-pill bg-muted px-2.5 py-0 text-[12px] text-secondary hover:bg-surface"
            >
              <option value="all">{t('rooms.senderFilterAll')}</option>
              <option value="personas">{t('rooms.senderFilterPersonas')}</option>
              <option value="humans">{t('rooms.senderFilterHumans')}</option>
              {personaMembers.map((member) =>
                member.personaId ? (
                  <option key={member.personaId} value={member.personaId}>
                    {member.displayName || personaById.get(member.personaId)?.name || member.personaId}
                  </option>
                ) : null,
              )}
            </Select>
            {filteringTimeline ? (
              <span className="text-[11px] tabular-nums text-tertiary">
                {t('rooms.senderFilterCount', { count: filteredTimeline.length })}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* 时间线（线程回复收拢，只显示根消息） */}
        <div
          ref={timelineRef}
          onScroll={handleTimelineScroll}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-3 overscroll-contain sm:px-6 sm:py-5"
        >
          {timelineItems.length === 0 ? (
            <EmptyState
              icon={<MessagesSquare size={30} strokeWidth={1.25} />}
              text={filteringTimeline ? t('rooms.senderFilterEmpty') : t('rooms.timelineEmpty')}
            />
          ) : (
            <div className="mx-auto flex max-w-3xl flex-col gap-4">
              {timelineItems.map((item) => {
                if (item.node.kind === 'evidence') {
                  const evidence = item.node.evidence
                  return (
                    <EvidenceCard
                      key={item.key}
                      evidence={evidence}
                      expanded={
                        expandedEvidences.has(evidence.id) || evidenceFocus?.id === evidence.id
                      }
                      focusIndex={evidenceFocus?.id === evidence.id ? evidenceFocus.index : null}
                      onToggle={() => toggleEvidence(evidence.id)}
                    />
                  )
                }
                if (item.node.kind === 'notice') {
                  return (
                    <div key={item.key} className="flex flex-col items-center gap-1">
                      {item.node.notice.joins.length > 0 ? (
                        <span className="rounded-pill bg-muted px-3 py-1 text-xs text-tertiary">
                          {t('rooms.memberJoined', {
                            name: item.node.notice.joins.join(t('common.nameSeparator')),
                          })}
                        </span>
                      ) : null}
                      {item.node.notice.leaves.length > 0 ? (
                        <span className="rounded-pill bg-muted px-3 py-1 text-xs text-tertiary">
                          {t('rooms.memberLeft', {
                            name: item.node.notice.leaves.join(t('common.nameSeparator')),
                          })}
                        </span>
                      ) : null}
                    </div>
                  )
                }
                if (item.node.kind === 'process') {
                  const group = item.node.group
                  const anchor = group.anchor
                  return (
                    <ProcessBubble
                      key={item.key}
                      roomId={roomId}
                      displayName={resolveName(anchor, members, personaById)}
                      avatarRef={resolveAvatar(
                        anchor,
                        members,
                        personaById,
                        profileQuery.data?.avatarRef ?? null,
                      )}
                      personaLabel={personaSeatLabel(anchor.personaId)}
                      tools={group.tools}
                    />
                  )
                }
                const m: MessageDto = item.node.msg
                // 点名缓冲期的占位消息（streaming 但正文/推理/图都为空）在"三点正显示着
                // 这个分身"时隐藏——缓冲期只留 ChainTypingRow 一份。服务端在真正调用模型
                // 前会撤掉 typing，这时占位气泡（头像 + ▍）接管，任何时刻都不会出现两份。
                const emptyPlaceholder =
                  m.status === 'streaming' &&
                  (m.payload.type === 'text' || m.payload.type === 'quote') &&
                  !m.payload.text.trim() &&
                  !m.payload.reasoning?.trim() &&
                  !(m.payload.type === 'text' && m.payload.imageAssetIds?.length) &&
                  chainTypingPersonaId === m.personaId
                if (emptyPlaceholder) return null
                const chain = messageChains.get(m.id)
                const group = invokeGroupOf.get(m.id)
                const taskGroup =
                  group && group.contents[0]?.id === m.id
                    ? { contentParts: group.contents.slice(1), processParts: group.tools }
                    : undefined
                // 总结帖折叠条：按 summaryOf 顺序取原帖，缺失时只显示条数
                const summarySources =
                  m.payload.type === 'text' && m.payload.summaryOf?.length
                    ? m.payload.summaryOf.flatMap((id) => {
                        const source = messageById.get(id)
                        if (!source) return []
                        const text =
                          source.payload.type === 'text' || source.payload.type === 'quote'
                            ? source.payload.text
                            : ''
                        return [{ id, name: resolveName(source, members, personaById), text }]
                      })
                    : undefined
                // 只有分身已完成的发言才挂角标，真人原话保持原样
                const citedEvidence =
                  m.senderKind === 'persona' && m.status === 'done'
                    ? evidenceForMessage(m)
                    : undefined
                return (
                  <MessageBubble
                    key={item.key}
                    message={m}
                    chainParts={chain?.parts}
                    taskGroup={taskGroup}
                    displayName={resolveName(m, members, personaById)}
                    avatarRef={resolveAvatar(m, members, personaById, profileQuery.data?.avatarRef ?? null)}
                    personaLabel={personaSeatLabel(m.personaId)}
                    persona={m.personaId ? personaById.get(m.personaId) : undefined}
                    highlighted={highlightId === m.id}
                    cardHighlightId={highlightId}
                    replyToName={m.replyToId ? resolveMeta(m.replyToId)?.name ?? null : null}
                    resolveRefMeta={resolveMeta}
                    onJumpRef={jumpToMessage}
                    replyCount={replyCountOf(m.id)}
                    onOpenThread={() => void openThread(m.id)}
                    canAct={!isClosed}
                    onQuote={() => {
                      setQuoteTargetId(m.id)
                      setReplyTargetId(null)
                    }}
                    onReply={() => {
                      setReplyTargetId(m.id)
                      setQuoteTargetId(null)
                    }}
                    pinnable={m.status === 'done'}
                    onPin={(pinned) => void togglePin(m.id, pinned)}
                    reactionCounts={reactions[m.id]}
                    onSendReaction={(kind) => sendReaction(m.id, kind)}
                    isOwn={isOwnMessage(m, selfIdentity)}
                    onCite={
                      citedEvidence
                        ? (index) => focusEvidence(citedEvidence.id, index)
                        : undefined
                    }
                    onOpenTask={canManageTasks ? () => setRightTab('tasks') : undefined}
                    canReviewTasks={canManageTasks}
                    onStopPlan={!isClosed ? handleStopPlan : undefined}
                    summarySources={summarySources}
                  />
                )
              })}
            </div>
          )}
          {chainTyping ? (
            <div className="mx-auto mt-4 max-w-3xl">
              <ChainTypingRow name={chainTyping.name} avatarRef={chainTyping.avatarRef} />
            </div>
          ) : null}
          {/* 秘书压缩上下文状态提示 */}
          {summaryStatus === 'compressing' ? (
            <div className="mx-auto mt-2 max-w-3xl">
              <div className="flex items-center gap-1.5 rounded-card bg-accent-soft px-3 py-1.5 text-[12px] text-accent">
                <span className="animate-pulse">●</span>
                秘书正在整理会议纪要…
              </div>
            </div>
          ) : null}
          {summaryStatus === 'skipped' ? (
            <div className="mx-auto mt-2 max-w-3xl">
              <div className="rounded-card bg-muted px-3 py-1.5 text-[12px] text-tertiary">
                秘书无法压缩上下文：暂无可用的分身或模型已停用。
              </div>
            </div>
          ) : null}
          {/* 翻历史时新消息不抢滚动，给一个回到底部的入口 */}
          {unseenCount > 0 ? (
            <div className="sticky bottom-2 z-10 flex justify-center">
              <button
                type="button"
                onClick={scrollToLatest}
                className="flex items-center gap-1 rounded-pill border border-line bg-surface px-3 py-1 text-[12px] text-accent shadow-card transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <ChevronDown size={13} strokeWidth={1.8} />
                {t('rooms.unreadJump', { count: unseenCount })}
              </button>
            </div>
          ) : null}
        </div>

        {/* 错误提示 */}
        {error ? (
          <div className="mx-3 mb-2 rounded-button bg-danger-soft px-3 py-2 text-[13px] text-danger sm:mx-6">
            {error}
          </div>
        ) : null}

        <Composer
          isClosed={isClosed}
          draft={draft}
          onDraftChange={setDraft}
          myHandRaised={myHandRaised}
          onSend={(mentionIds) => void handleSend(mentionIds)}
          onTyping={(typing) => send({ op: 'typing', state: typing })}
          onToggleHand={() => send({ op: myHandRaised ? 'lower_hand' : 'raise_hand' })}
          canRaiseHand={isMeetingRoom}
          mentionables={mentionables}
          onAttachDoc={(doc) =>
            setAttachments((prev) =>
              prev.some((a) => a.docId === doc.docId) ? prev : [...prev, doc],
            )
          }
          chip={composerChip}
          onCancelChip={() => {
            setQuoteTargetId(null)
            setReplyTargetId(null)
          }}
          attachments={attachments}
          canAttach={!isClosed}
          attaching={attachUploading}
          onAttachFiles={(files) => void handleAttachFiles(files)}
          onRemoveAttachment={(docId) =>
            setAttachments((prev) => prev.filter((a) => a.docId !== docId))
          }
          canComment={isMeetingRoom && !isClosed}
          onComment={() => {
            setCommentError(null)
            setCommentOpen(true)
          }}
          selectedImageAssetIds={selectedImageAssetIds}
          onUploadImage={(file) => void handleUploadImage(file)}
          onRemoveImage={handleRemoveImage}
          imageUploading={imageUploading}
          selectedVideoAssetId={videoAssetId}
          onUploadVideo={(file) => void handleUploadVideo(file)}
          onRemoveVideo={() => setVideoAssetId(null)}
          videoUploading={videoUploading}
          onVoiceCaptured={(blob) => void handleVoiceCaptured(blob)}
          onVoiceError={flashError}
          voiceBusy={voiceBusy}
        />
      </main>

      {/* lg 以下：右栏抽屉遮罩 */}
      {rightTab ? (
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={() => setRightTab(null)}
          className="fixed inset-0 z-30 bg-overlay lg:hidden"
        />
      ) : null}

      {railTabs.length > 0 ? (
        <RightRail
          tabs={railTabs}
          active={rightTab}
          onSelect={setRightTab}
          onClose={() => setRightTab(null)}
          panels={{
            workspace: (
              <WorkspacePanel
                roomId={roomId!}
                docs={roomDocs}
                canUpload={!isVisitor}
                canEditFiles={!isVisitor}
                canManage={isHost}
                uploading={docUploading}
                preview={docPreview}
                onUpload={(file) => void handleUploadDoc(file)}
                onSubmitText={!isVisitor ? (title, text) => handleSubmitDocText(title, text) : undefined}
                textBusy={docTextBusy}
                onTogglePin={(doc) => void togglePinDoc(doc)}
                onDelete={(doc) => void deleteDoc(doc)}
                onView={(doc) => void viewDoc(doc)}
                onClosePreview={() => setDocPreview(null)}
                onError={flashError}
                vectorIndex={vectorIndexQuery.data ?? null}
                onRebuildIndex={
                  isHost ? () => void rebuildVectorIndex() : undefined
                }
                rebuildingIndex={vectorIndexRebuilding}
                onAiWrite={
                  canAiWrite
                    ? () => {
                        setAiWriteError(null)
                        setAiWriteOpen(true)
                      }
                    : undefined
                }
              />
            ),
            board: (
              <BoardPanel
                board={board}
                isClosed={isClosed}
                draft={boardDraft}
                assignee={boardAssignee}
                assigneeOptions={boardAssigneeOptions}
                onDraftChange={setBoardDraft}
                onAssigneeChange={setBoardAssignee}
                onCreate={() => void handleCreateBoard()}
                onPatch={(itemId, patch) => void patchBoard(itemId, patch)}
                assigneeName={boardAssigneeName}
                raisedByName={boardRaisedByName}
                onJumpToMessage={(messageId) => {
                  setRightTab(null)
                  jumpToMessage(messageId)
                }}
              />
            ),
            members: (
              <MembersPanel
                members={members}
                presence={presence}
                isHost={isHost}
                selfMemberId={selfMemberId}
                kickBusyId={kickBusy && kickTarget ? kickTarget.id : null}
                onKick={setKickTarget}
                inviteCandidates={isVisitor ? undefined : inviteCandidates}
                inviteBusyId={inviteBusyId}
                inviteError={inviteError}
                isClosed={isClosed}
                onInvite={(personaId) => void invitePersona(personaId)}
              />
            ),
            comments: <CommentPanel comments={comments} />,
            usage: <RoomUsagePanel roomId={roomId} open={rightTab === 'usage'} />,
            tasks: canManageTasks ? (
              <TasksPanel
                roomId={roomId!}
                personas={taskPersonaOptions}
                canManage={canManageTasks}
              />
            ) : undefined,
            seats: (
              <SeatsPanel
                members={personaMembers}
                isClosed={isClosed}
                busy={seatBusy}
                personaTotals={personaTotals}
                onChange={(memberId, role) => void changeSeat(memberId, role)}
              />
            ),
            summary: (
              <SummaryPanel
                summary={summary}
                isClosed={isClosed}
                editing={summaryEditing}
                busy={summaryBusy}
                error={summaryError}
                draft={summaryDraft}
                onDraftChange={(field, value) =>
                  setSummaryDraft((prev) => ({ ...prev, [field]: value }))
                }
                onStartEdit={startSummaryEdit}
                onSave={() => void saveSummaryEdit()}
                onCancel={() => setSummaryEditing(false)}
                onRefresh={() => void refreshSummary()}
              />
            ),
            decisions: (
                <DecisionsPanel
                  roomId={roomId}
                  decisions={decisions}
                  isClosed={isClosed}
                  canExport={canExport}
                  isHost={isHost}
                  busy={decisionsBusy}
                  drafts={objectionDrafts}
                  onDraftChange={(decisionId, value) =>
                    setObjectionDrafts((prev) => ({ ...prev, [decisionId]: value }))
                  }
                  onDraft={() => void draftDecision()}
                  onObject={(decisionId) => void objectDecision(decisionId)}
                  onSign={(decisionId) => void signDecision(decisionId)}
                />
              ),
              config: !isVisitor ? (
                <RoomConfigPanel
                  isMeetingRoom={isMeetingRoom}
                  isClosed={isClosed}
                  replyMode={replyMode}
                  onReplyModeChange={(mode) => void handleReplyModeChange(mode)}
                  parallelMax={room.settings.parallelMax ?? 3}
                  onParallelMaxChange={(value) =>
                    void patchCollaborationSettings({ parallelMax: value })
                  }
                  summaryPersonaId={room.settings.summaryPersonaId ?? null}
                  onSummaryPersonaChange={(personaId) =>
                    void patchCollaborationSettings({ summaryPersonaId: personaId })
                  }
                  meetingStrategy={room.settings.meetingStrategy ?? 'auto'}
                  onMeetingStrategyChange={(strategy) =>
                    void patchCollaborationSettings({ meetingStrategy: strategy })
                  }
                  maxParallelCallOns={room.settings.maxParallelCallOns ?? 3}
                  onMaxParallelCallOnsChange={(value) =>
                    void patchCollaborationSettings({ maxParallelCallOns: value })
                  }
                  seatedPersonas={seatedPersonas}
                  autoRetrieval={room.settings.autoRetrieval !== false}
                  onToggleAutoRetrieval={() => void handleAutoRetrievalChange()}
                  toolsEnabled={room.settings.toolsEnabled !== false}
                  onToggleTools={() => void handleToolsEnabledChange()}
                  toolMaxRounds={room.settings.toolMaxRounds ?? TOOL_ROUNDS_DEFAULT}
                  toolCallsPerRound={
                    room.settings.toolCallsPerRound ?? TOOL_CALLS_PER_ROUND_DEFAULT
                  }
                  onToolLimitChange={(patch) => void handleToolLimitChange(patch)}
                  planToolMaxRounds={
                    room.settings.planToolMaxRounds ?? PLAN_TOOL_ROUNDS_DEFAULT
                  }
                  planMaxDurationMinutes={
                    room.settings.planMaxDurationMinutes ?? PLAN_MAX_DURATION_MINUTES_DEFAULT
                  }
                  onPlanBudgetChange={(patch) => void handlePlanBudgetChange(patch)}
                  diagnosticsEnabled={room.settings.diagnostics?.enabled === true}
                  onToggleDiagnostics={() => void handleDiagnosticsChange()}
                  shellEnabled={room.settings.shell?.enabled === true}
                  shellPolicy={room.settings.shell?.policy ?? 'workspace-write'}
                  shellWorkspacePath={room.settings.shell?.workspacePath ?? ''}
                  shellBusy={shellBusy}
                  onToggleShell={() => void handleShellToggle()}
                  onShellPolicyChange={(policy) => void handleShellPolicyChange(policy)}
                  onPickWorkspace={() => void handlePickWorkspace()}
                  onBindWorkspace={(path) => void bindWorkspace(path)}
                  onUnbindWorkspace={() => void handleUnbindWorkspace()}
                />
              ) : undefined,
            }}
        />
      ) : null}

      {/* 线程浮层 */}
      {threadRootOpen && threadRoot ? (
        <ThreadPopover
          root={threadRoot}
          replies={threadReplies}
          members={bubbleCommon.members}
          personaById={bubbleCommon.personaById}
          humanAvatar={bubbleCommon.humanAvatar}
          resolvePersonaLabel={bubbleCommon.resolvePersonaLabel}
          highlightId={highlightId}
          resolveRefMeta={resolveMeta}
          onJumpRef={jumpToMessage}
          popoverReplyId={popoverReplyId}
          setPopoverReplyId={setPopoverReplyId}
          canSend={!isClosed}
          self={selfIdentity}
          onClose={() => setThreadRootOpen(null)}
          onSubmit={async (text, replyToId) => {
            const ok = await submitMessage(text, { replyToId })
            if (ok) setPopoverReplyId(null)
            return ok
          }}
          scrollRef={threadScrollRef}
        />
      ) : null}

      {/* 邀请链接管理：房主或持 room.invite 权限点的账号 */}
      {canInvite && roomId ? (
        <InviteLinksDialog
          roomId={roomId}
          open={inviteOpen}
          onClose={() => setInviteOpen(false)}
        />
      ) : null}

      {/* 房间内消息全文搜索 */}
      <SearchPanel
        roomId={room.id}
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        resolveSender={resolveSearchSender}
        onJump={(message) => void jumpToSearchHit(message)}
      />

      {/* 房主设置/更换/清除房间入口口令 */}
      {isHost ? (
        <RoomPasswordModal
          open={pwManageOpen}
          passwordSet={room.passwordSet}
          busy={pwManageBusy}
          errorKey={pwManageError}
          onClose={() => setPwManageOpen(false)}
          onSubmit={(password) => void submitRoomPasswordChange(password)}
        />
      ) : null}
      {/* 议事模式：新建旁观批注 */}
      {isMeetingRoom ? (
        <CommentDialog
          open={commentOpen}
          busy={commentBusy}
          errorKey={commentError}
          onClose={() => setCommentOpen(false)}
          onSubmit={(text) => void submitComment(text)}
        />
      ) : null}
      {/* 真人指令写作：写作席位生成后直接写入工作区 */}
      <AiWriteDialog
        open={aiWriteOpen}
        busy={aiWriteBusy}
        errorKey={aiWriteError}
        onClose={() => setAiWriteOpen(false)}
        onSubmit={(instruction) => void handleAiWrite(instruction)}
      />

      {/* 分身自判写作提案：房主确认后才落盘 */}
      <WriteProposalDialog
        proposal={pendingProposal}
        busy={proposalBusy}
        errorKey={proposalError}
        onClose={() => {
          if (pendingProposal) setProposalDismissed(pendingProposal.id)
        }}
        onConfirm={(proposal) => void confirmWriteProposal(proposal)}
        onCancel={(proposal) => void cancelWriteProposal(proposal)}
      />

      {/* 全局配置变更提案：管理员确认后才写入 */}
      <ConfigProposalDialog
        proposal={pendingConfigProposal}
        busy={configBusy}
        errorKey={configError}
        onClose={() => {
          if (pendingConfigProposal) setConfigDismissed(pendingConfigProposal.id)
        }}
        onConfirm={(proposal) => void confirmConfigProposal(proposal)}
        onCancel={(proposal) => void cancelConfigProposal(proposal)}
      />

      {/* 定时任务草案：确认前不落库，可改执行人/审阅方式 */}
      <TaskProposalDialog
        proposal={pendingTaskProposal}
        personas={taskPersonaOptions}
        busy={taskBusy}
        errorKey={taskError}
        onClose={() => {
          if (pendingTaskProposal) setTaskDismissed(pendingTaskProposal.id)
        }}
        onConfirm={(proposal, body) => void confirmTaskProposal(proposal, body)}
        onCancel={(proposal) => void cancelTaskProposal(proposal)}
        onSuggest={suggestTaskReviewer}
      />

      {/* 主持人 ask_user：真人决策弹窗 */}
      <AskUserDialog
        open={askUser !== null}
        question={askUser?.question ?? ''}
        options={askUser?.options ?? []}
        multi={askUser?.multi ?? false}
        askedBy={askUser?.askedBy ?? ''}
        busy={false}
        onSubmit={(selected) => {
          if (!askUser) return
          send({ op: 'decision.submit', question: askUser.question, selected })
        }}
      />

      {/* 决议草案刚生成：主动弹窗提醒房主确认 */}
      <Modal
        open={pendingDecisionId !== null}
        title="决议草案已生成"
        onClose={clearPendingDecision}
        footer={
          <>
            <Button variant="secondary" onClick={clearPendingDecision}>
              稍后处理
            </Button>
            <Button
              onClick={() => {
                setRightTab('decisions')
                clearPendingDecision()
              }}
            >
              查看并签字
            </Button>
          </>
        }
      >
        <p className="text-[14px] leading-relaxed text-secondary">
          起草人已根据讨论产出决议草案，请前往决议面板审阅、提出异议或签字确认。
        </p>
      </Modal>

      {/* 房主移出真人席位：二次确认，避免误触 */}
      <Modal
        open={kickTarget !== null}
        title={t('rooms.kickConfirmTitle', { name: kickTarget?.displayName ?? '' })}
        onClose={() => {
          if (!kickBusy) setKickTarget(null)
        }}
        footer={
          <>
            <Button variant="secondary" disabled={kickBusy} onClick={() => setKickTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" disabled={kickBusy} onClick={() => void confirmKick()}>
              {t('rooms.kickMember')}
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-secondary">
          {kickTarget?.memberKind === 'persona'
            ? t('rooms.kickPersonaConfirmBody')
            : t('rooms.kickConfirmBody')}
        </p>
      </Modal>

      {/* 散桌：可回看的收尾操作，不是删除 */}
      <ConfirmDialog
        open={closePending}
        tone="default"
        title={t('rooms.closeTitle')}
        description={
          <>
            <span>{t('rooms.closeBody')}</span>
            <span className="text-secondary">{t('rooms.closeImpact')}</span>
            <span className="text-secondary">{t('rooms.closeKeep')}</span>
          </>
        }
        confirmLabel={t('rooms.closeSubmit')}
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void confirmClose()}
        onClose={() => {
          if (!confirmBusy) {
            setClosePending(false)
            setConfirmError(null)
          }
        }}
      />

      {/* 删除工作区文档：记录与磁盘文件一并清理 */}
      <ConfirmDialog
        open={docPending !== null}
        title={t('rooms.workspaceDeleteTitle')}
        description={
          <>
            <span>{t('rooms.workspaceDeleteBody', { title: docPending?.title ?? '' })}</span>
            <span className="text-secondary">{t('rooms.workspaceDeleteImpact')}</span>
            <span className="font-medium text-danger">{t('rooms.workspaceDeleteIrreversible')}</span>
          </>
        }
        confirmLabel={t('rooms.workspaceDeleteSubmit')}
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void confirmDeleteDoc()}
        onClose={() => {
          if (!confirmBusy) {
            setDocPending(null)
            setConfirmError(null)
          }
        }}
      />

      {/* 被移出提示：服务端已收线，离开时同步刷新会话态 */}
      <Modal
        open={kicked}
        title={t('rooms.kickedTitle')}
        onClose={() => {
          void queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY })
          navigate('/', { replace: true })
        }}
        footer={
          <Button
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY })
              navigate('/', { replace: true })
            }}
          >
            {t('rooms.backToList')}
          </Button>
        }
      >
        <p className="text-[13px] text-secondary">{t('rooms.kickedBody')}</p>
      </Modal>
    </div>
  )
}
