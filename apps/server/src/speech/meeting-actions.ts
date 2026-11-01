import {
  AI_WRITE_CONTENT_MAX,
  AI_WRITE_DIR_MAX,
  AI_WRITE_FILE_MAX,
  ROOM_DOC_MAX_COUNT,
  boardOpBlockSchema,
  draftMetaSchema,
  facBlockSchema,
  writeBlockSchema,
  type BoardOp,
  type FacAction,
} from '@zebby/shared'
import type { ModelConfigRow, PersonaRow, Repositories, RoomMemberRow, RoomRow } from '@zebby/db'
import {
  aiWriteStem,
  isValidAiWriteFileName,
  isValidAiWriteName,
  normalizeAiWriteContent,
  persistAiDocument,
} from '../domain/ai-write.js'
import { toWriteProposalDto } from '../serializers.js'
import type { RoomHub } from '../ws/room-channel.js'
import { evaluateCloseCriteria } from './close-criteria.js'
import type { DraftService } from './decision.js'
import { extractTrailingFunctionBlocks, type ExtractedBlock } from './function-blocks.js'

export interface SpeakerSeat {
  personaId: string
  seatRole: string | null
}

interface AppliedAction {
  type: string
  applied: boolean
  detail?: string
  /** 写作已直接落盘（无待确认提案） */
  autoCommitted?: boolean
}

/** 点名动作的收集回调：讨论循环据此决定下一位发言人，不在动作执行时直接发起生成 */
export type CallOnHandler = (persona: PersonaRow, config: ModelConfigRow, task?: string) => void

/** 主持人向真人提问的决策题：讨论循环据此暂停等真人选择 */
export interface AskUserQuestion {
  question: string
  options: string[]
  multi: boolean
}
export type AskUserHandler = (q: AskUserQuestion) => void

/** 职能动作执行选项（讨论循环按轮传入） */
export interface ApplyOptions {
  /** 点名只收集目标，由调用方串行编排 */
  onCallOn?: CallOnHandler
  /** 主持人 ask_user：把决策题交给讨论循环暂停等待真人 */
  onAskUser?: AskUserHandler
  /** 最后一轮：允许主持人以"讨论收尾"为由提议关闭，放宽客观条件闸门 */
  allowClose?: boolean
}

/** 会议模式写作自动落盘：落盘成功后广播工作区更新 */
export interface AutoWriteWiring {
  filesDir: string
  onCommitted: (room: RoomRow) => void
}

/** 席位职能的中英文别名：模型按职能点名时要能落到具体席位 */
export const SEAT_ROLE_KEYWORDS: Record<string, string> = {
  facilitator: 'facilitator',
  主持人: 'facilitator',
  clerk: 'clerk',
  秘书: 'clerk',
  draftsperson: 'draftsperson',
  起草人: 'draftsperson',
}

/**
 * 会议职能动作执行器（T-04：LLM 只提议，白名单校验通过后由代码执行）。
 * 输入发言人最终正文，返回剥离全部职能围栏后的纯正文；
 * 执行结果落 event_log 审计并广播 meeting.action。
 */
export class MeetingActionService {
  constructor(
    private readonly repos: Repositories,
    private readonly hub: RoomHub,
    /** 客观收尾条件成立时自动调起草人出草案（未配置则只留痕不起草） */
    private readonly drafter?: DraftService,
    /** 会议模式写作直接落盘；未配置则退回"待房主确认"提案 */
    private readonly autoWrite?: AutoWriteWiring,
  ) {}

  /** 处理一条分身终态消息的全部尾部职能块；无块时原样返回 */
  async apply(
    room: RoomRow,
    messageId: string,
    seat: SpeakerSeat,
    raw: string,
    opts: ApplyOptions = {},
  ): Promise<string> {
    const { text, blocks } = extractTrailingFunctionBlocks(raw)
    if (blocks.length === 0) return raw

    const results: AppliedAction[] = []
    // 自由房间所有分身可提议写作；会议房间只认 起草人 → 书记 → 主持人 中的一位；
    // 三个席位都空缺时不做限制，避免写作能力整体失效
    const writerRole = room.mode === 'meeting' ? this.resolveWriterRole(room) : null
    for (const block of blocks) {
      const allowed =
        block.tag === 'zebby-write'
          ? room.mode === 'free' ||
            writerRole === null ||
            (Boolean(seat.seatRole) && seat.seatRole === writerRole)
          : Boolean(seat.seatRole) && this.blockAllowedForSeat(block.tag, seat.seatRole!)
      if (!allowed) {
        results.push({ type: block.tag, applied: false, detail: 'seat_role_mismatch' })
        continue
      }
      results.push(...(await this.executeBlock(room, messageId, seat, block, text, opts)))
    }

    if (results.length > 0) {
      this.hub.sinkFor(room.id).emit('meeting.action', {
        messageId,
        personaId: seat.personaId,
        actions: results,
      })
    }
    return text
  }

  private blockAllowedForSeat(tag: ExtractedBlock['tag'], seatRole: string): boolean {
    return (
      (tag === 'zebby-fac' && seatRole === 'facilitator') ||
      (tag === 'zebby-board' && seatRole === 'clerk') ||
      (tag === 'zebby-draft' && seatRole === 'draftsperson')
    )
  }

  /** 写作执行席位：起草人优先，其次书记，最后主持人；都未配置则不可写 */
  private resolveWriterRole(room: RoomRow): string | null {
    const seats = this.repos.roomMembers
      .listByRoom(room.id)
      .filter((m) => m.memberKind === 'persona' && m.personaId !== null)
    for (const role of ['draftsperson', 'clerk', 'facilitator']) {
      if (seats.some((m) => m.seatRole === role)) return role
    }
    return null
  }

  private async executeBlock(
    room: RoomRow,
    messageId: string,
    seat: SpeakerSeat,
    block: ExtractedBlock,
    text: string,
    opts: ApplyOptions,
  ): Promise<AppliedAction[]> {
    let data: unknown
    try {
      data = JSON.parse(block.body)
    } catch {
      return [{ type: block.tag, applied: false, detail: 'invalid_json' }]
    }

    if (block.tag === 'zebby-write') {
      return this.createWriteProposal(room, messageId, seat, data, text)
    }
    if (block.tag === 'zebby-fac') {
      const parsed = facBlockSchema.safeParse(data)
      if (!parsed.success) return [{ type: 'zebby-fac', applied: false, detail: 'schema_rejected' }]
      const results: AppliedAction[] = []
      for (const action of parsed.data.actions) {
        results.push(await this.executeFacAction(room, seat, action, opts))
      }
      return results
    }
    if (block.tag === 'zebby-board') {
      const parsed = boardOpBlockSchema.safeParse(data)
      if (!parsed.success) {
        return [{ type: 'zebby-board', applied: false, detail: 'schema_rejected' }]
      }
      const results = parsed.data.ops.map((op) => this.executeBoardOp(room, seat, op))
      if (results.some((r) => r.applied)) this.hub.manager.get(room.id)?.emitBoard()
      return results
    }
    // zebby-draft：元数据仅校验落审计，决议机在后续阶段消费
    const parsed = draftMetaSchema.safeParse(data)
    if (!parsed.success) {
      return [{ type: 'zebby-draft', applied: false, detail: 'schema_rejected' }]
    }
    this.repos.eventLogs.append({
      roomId: room.id,
      kind: 'draft_metadata',
      payload: { messageId, personaId: seat.personaId, meta: parsed.data },
    })
    return [{ type: 'zebby-draft', applied: true, detail: parsed.data.topic }]
  }

  /* -------------------------------- AI 写作 ------------------------------- */

  /**
   * 分身自判写作：自由房间登记待确认提案；会议房间（讨论模式）直接落盘，不再等房主确认。
   * 正文取该条发言剥离职能围栏后的纯文本，避免围栏内嵌代码块提前闭合。
   */
  private createWriteProposal(
    room: RoomRow,
    messageId: string,
    seat: SpeakerSeat,
    data: unknown,
    text: string,
  ): AppliedAction[] {
    const parsed = writeBlockSchema.safeParse(data)
    if (!parsed.success) {
      return [{ type: 'zebby-write', applied: false, detail: 'schema_rejected' }]
    }
    const { dir, file } = parsed.data
    if (
      !isValidAiWriteName(dir, AI_WRITE_DIR_MAX) ||
      !isValidAiWriteFileName(file)
    ) {
      return [{ type: 'zebby-write', applied: false, detail: 'invalid_target' }]
    }
    // 模型可能在正文前加开场白或包一层代码围栏，按产物类型提取真正内容
    const content = normalizeAiWriteContent(file, text.trim())
    if (!content) return [{ type: 'zebby-write', applied: false, detail: 'empty_content' }]
    if (content.length > AI_WRITE_CONTENT_MAX) {
      return [{ type: 'zebby-write', applied: false, detail: 'content_too_large' }]
    }
    if (this.repos.roomWriteProposals.findPendingByMessage(room.id, messageId)) {
      return [{ type: 'zebby-write', applied: false, detail: 'duplicate' }]
    }
    if (this.repos.roomDocs.countByRoom(room.id) >= ROOM_DOC_MAX_COUNT) {
      return [{ type: 'zebby-write', applied: false, detail: 'doc_limit' }]
    }
    // 讨论模式：主持人协调下的产物直接落盘，省掉房主逐条确认
    if (room.mode === 'meeting' && this.autoWrite) {
      const written = persistAiDocument(this.repos, this.autoWrite.filesDir, room, {
        dir,
        file,
        title: parsed.data.title,
        content,
        uploaderId: seat.personaId,
      })
      if (!written.ok) {
        return [{ type: 'zebby-write', applied: false, detail: written.error }]
      }
      this.repos.eventLogs.append({
        roomId: room.id,
        kind: 'ai_write_auto_committed',
        payload: { messageId, personaId: seat.personaId, docId: written.doc.id, path: `${dir}/${file}` },
      })
      this.autoWrite.onCommitted(room)
      return [{ type: 'zebby-write', applied: true, detail: `${dir}/${file}`, autoCommitted: true }]
    }
    const proposal = this.repos.roomWriteProposals.create({
      roomId: room.id,
      messageId,
      personaId: seat.personaId,
      dirName: dir,
      fileName: file,
      title: parsed.data.title ?? aiWriteStem(file),
      content,
    })
    this.hub.sinkFor(room.id).emit('write.proposed', { proposal: toWriteProposalDto(proposal) })
    return [{ type: 'zebby-write', applied: true, detail: `${dir}/${file}` }]
  }

  /* ------------------------------- 主持人动作 ------------------------------ */

  private async executeFacAction(
    room: RoomRow,
    seat: SpeakerSeat,
    action: FacAction,
    opts: ApplyOptions,
  ): Promise<AppliedAction> {
    const log = (kind: string, payload: Record<string, unknown>) => {
      this.repos.eventLogs.append({
        roomId: room.id,
        kind,
        payload: { ...payload, personaId: seat.personaId },
      })
    }

    switch (action.type) {
      case 'call_on': {
        const target = this.resolvePersonaMember(room, action.target)
        if (!target) return { type: 'call_on', applied: false, detail: 'unresolved_target' }
        const speaking = this.hub.manager.get(room.id)?.currentSpeakOrder() ?? []
        if (speaking.includes(target.member.personaId!) || target.member.personaId === seat.personaId) {
          return { type: 'call_on', applied: false, detail: 'already_speaking' }
        }
        log('facilitator_call_on', {
          target: action.target,
          personaId: target.member.personaId,
          task: action.task ?? null,
        })
        // 只收集目标：由讨论循环编排，等上一位说完或按批次并行
        opts.onCallOn?.(target.persona, target.config, action.task)
        return { type: 'call_on', applied: true, detail: action.target }
      }
      case 'queue_order':
        log('facilitator_queue_order', { order: action.order })
        return { type: 'queue_order', applied: true }
      case 'return_to_agenda':
        log('facilitator_return_to_agenda', { item: action.item })
        return { type: 'return_to_agenda', applied: true, detail: action.item }
      case 'pivot_agenda':
        log('facilitator_pivot_agenda', { newItem: action.new_item, parked: action.parked ?? null })
        return { type: 'pivot_agenda', applied: true, detail: action.new_item }
      case 'propose_board_item': {
        const created = this.createBoardItem(room, action.title, seat.personaId, action.owner, action.origin_message_id)
        if (created) this.hub.manager.get(room.id)?.emitBoard()
        return {
          type: 'propose_board_item',
          applied: Boolean(created),
          detail: created ? undefined : 'rejected',
        }
      }
      case 'propose_close': {
        // 闸门：主持人只能提议，客观条件由确定性函数裁决（F13）；
        // 讨论循环判定已到最后一轮时放宽，保证能正经收尾出草案
        const fresh = this.repos.rooms.get(room.id) ?? room
        const state = evaluateCloseCriteria(this.repos, fresh, Date.now())
        if (!state.satisfied && !opts.allowClose) {
          log('facilitator_propose_close_rejected', { condition: action.condition, state })
          return { type: 'propose_close', applied: false, detail: 'objective_criteria_unmet' }
        }
        // 条件成立：已有在途决议不重复起草，否则自动起草案（仍需真人签字才生效）
        const activeDecision = this.repos.decisions.listByRoom(room.id).some((d) => !d.archived)
        let outcome: string
        if (activeDecision) {
          outcome = 'decision_exists'
        } else if (this.drafter) {
          const drafted = await this.drafter.draft(fresh)
          outcome = drafted ? 'decision_drafted' : 'draft_unavailable'
          if (drafted) {
            // 决议草案刚生成：主动通知前端弹窗，不用等用户切到决议 tab
            this.hub.sinkFor(room.id).emit('decision.drafted', { decisionId: drafted.id })
          }
        } else {
          outcome = 'draft_unavailable'
        }
        log('facilitator_propose_close', {
          condition: action.condition,
          reasons: state.reasons,
          outcome,
          state,
        })
        return {
          type: 'propose_close',
          applied: true,
          detail: `objective:${state.reasons.length > 0 ? state.reasons.join('+') : 'discussion_end'}:${outcome}`,
        }
      }
      case 'ask_user': {
        // 主持人需要真人决策：把题目交给讨论循环暂停，不要在同一回合 call_on 别人
        opts.onAskUser?.({
          question: action.question,
          options: action.options,
          multi: action.multi === true,
        })
        log('facilitator_ask_user', {
          question: action.question,
          options: action.options,
          multi: action.multi === true,
        })
        return {
          type: 'ask_user',
          applied: true,
          detail: action.options.length.toString(),
        }
      }
      case 'correct_bias':
        // 不变量 13：纠偏必须留痕
        log('facilitator_correct', {
          target: action.target,
          violation: action.violation,
          instruction: action.instruction ?? null,
        })
        return { type: 'correct_bias', applied: true, detail: action.target }
    }
  }

  /* -------------------------------- 秘书看板 ------------------------------- */

  private executeBoardOp(room: RoomRow, seat: SpeakerSeat, op: BoardOp): AppliedAction {
    if (op.op === 'create') {
      const created = this.createBoardItem(room, op.title, seat.personaId, op.owner, op.origin_message_id)
      return { type: 'board_create', applied: Boolean(created), detail: created ? undefined : 'rejected' }
    }
    const item = this.findActiveItem(room, op.item)
    if (!item) return { type: `board_${op.op}`, applied: false, detail: 'item_not_found' }
    if (op.op === 'suspend') {
      this.repos.boardItems.patch(item.id, { status: 'suspended' })
      this.repos.eventLogs.append({
        roomId: room.id,
        kind: 'clerk_board_suspend',
        payload: { itemId: item.id, personaId: seat.personaId },
      })
      return { type: 'board_suspend', applied: true, detail: item.content }
    }
    // transfer
    const assignee = this.resolveOwner(room, op.to)
    if (!assignee) return { type: 'board_transfer', applied: false, detail: 'unresolved_owner' }
    this.repos.boardItems.assign(item.id, assignee)
    this.repos.eventLogs.append({
      roomId: room.id,
      kind: 'clerk_board_transfer',
      payload: { itemId: item.id, assignee, personaId: seat.personaId },
    })
    return { type: 'board_transfer', applied: true, detail: item.content }
  }

  /* --------------------------------- 辅助 --------------------------------- */

  private createBoardItem(
    room: RoomRow,
    title: string,
    raisedBy: string,
    owner?: string,
    originMessageId?: string,
  ): boolean {
    let sourceMessageId: string | null = null
    if (originMessageId) {
      const src = this.repos.messages.get(originMessageId)
      if (
        src &&
        src.roomId === room.id &&
        src.status === 'done' &&
        (src.senderKind === 'human' || src.senderKind === 'persona')
      ) {
        sourceMessageId = src.id
      }
    }
    const assignee = owner ? this.resolveOwner(room, owner) : null
    this.repos.boardItems.create({
      roomId: room.id,
      content: title,
      sourceMessageId,
      raisedBy,
      ...(assignee ? { assigneeKind: assignee.kind, assigneeRef: assignee.ref } : {}),
    })
    return true
  }

  private findActiveItem(room: RoomRow, ref: string) {
    const active = this.repos.boardItems.listByRoom(room.id)
    const needle = ref.trim()
    return (
      active.find((i) => i.content === needle) ??
      active.find((i) => i.content.includes(needle) || needle.includes(i.content)) ??
      null
    )
  }

  /** owner 文本 → 具体席位成员（account）或席位职能（seat_role）；模糊归属返回 null */
  private resolveOwner(
    room: RoomRow,
    owner: string,
  ): { kind: 'account'; ref: string } | { kind: 'seat_role'; ref: string } | null {
    const name = owner.trim()
    if (!name) return null
    const members = this.repos.roomMembers.listByRoom(room.id)
    const member = members.find((m) => m.displayName === name)
    if (member) return { kind: 'account', ref: member.id }
    const role = SEAT_ROLE_KEYWORDS[name]
    if (role) return { kind: 'seat_role', ref: role }
    return null
  }

  private resolvePersonaMember(
    room: RoomRow,
    name: string,
  ): { member: RoomMemberRow; persona: PersonaRow; config: ModelConfigRow } | null {
    const needle = name.trim()
    if (!needle) return null
    const seated = this.repos.roomMembers
      .listByRoom(room.id)
      .filter((m) => m.memberKind === 'persona' && m.personaId !== null)
    // 依次按显示名、席位职能别名（秘书/起草人/主持人）、分身真名解析；
    // 模型常按职能点名而不是成员显示名，只认显示名会让 call_on 静默失效
    const member =
      seated.find((m) => m.displayName === needle) ??
      seated.find((m) => m.seatRole === SEAT_ROLE_KEYWORDS[needle]) ??
      seated.find((m) => {
        const persona = this.repos.personas.get(m.personaId!)
        return persona?.name === needle
      })
    if (!member?.personaId) return null
    const persona = this.repos.personas.get(member.personaId)
    if (!persona) return null
    const config = this.repos.modelConfigs.get(persona.modelConfigId)
    if (!config) return null
    return { member, persona, config }
  }
}
