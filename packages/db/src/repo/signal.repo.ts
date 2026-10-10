import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '../client.js'
import { messages, personaSignalTotals, personaTags, reactions, tagVotes } from '../schema/index.js'
import { UniqueViolationError } from './errors.js'
import type { PersonaTagRow, ReactionKind } from './types.js'

/** drizzle 直抛原生 SQLiteError，仓储未归一化处这里自己识别唯一冲突 */
function isUniqueError(err: unknown): boolean {
  return (
    err instanceof UniqueViolationError ||
    (err instanceof Error && err.message.includes('UNIQUE constraint failed'))
  )
}

/** 事务回调对象与 Db 的公共查询面（drizzle 事务类型不与 Db 直接互赋） */
type QueryRunner = Pick<Db, 'select' | 'insert' | 'update' | 'delete'>

/** 单条消息的花/茄计数 */
export interface MessageReactionCounts {
  flower: number
  tomato: number
}

/** 分身跨房间花茄累计 */
export interface PersonaTotals {
  personaId: string
  flowers: number
  tomatoes: number
}

/** 标签行 + 票数 + 当前主体是否已投 */
export interface TagWithVotes {
  tag: PersonaTagRow
  votes: number
  mine: boolean
}

/** 花茄写入结果：消息计数 + 分身累计一并返回 */
export interface ReactionChangeResult extends MessageReactionCounts {
  personaId: string
  totalFlowers: number
  totalTomatoes: number
}

/** 撤销结果：该主体在本条上本就没有这类花/茄时 changed=false */
export interface ReactionRemoveResult extends ReactionChangeResult {
  changed: boolean
}

/**
 * 分身信号仓储（业务稿第十三章）：
 * - reaction 明细与 persona_signal_totals 在同一事务内双写；
 * - 花/茄不设每人数限，连点连送，每次写入都真实累加一行；
 * - 标签投票走 persona_tags/tag_votes，撤票后零票标签软撤销，投票历史保留；
 * - 所有聚合纯 SQL，不依赖调用方状态。
 */
export class SignalRepository {
  constructor(private readonly db: Db) {}

  /* ------------------------------- 花 / 番茄 ------------------------------- */

  /** 投花/番茄；目标必须是分身发言。每次调用都新增一份，计数真实累加 */
  addReaction(messageId: string, kind: ReactionKind, voterKey: string): ReactionChangeResult | null {
    return this.db.transaction((tx) => {
      const msg = tx.select().from(messages).where(eq(messages.id, messageId)).get()
      if (!msg || !msg.personaId) return null
      const personaId = msg.personaId

      tx.insert(reactions)
        .values({
          id: randomUUID(),
          messageId,
          personaId,
          kind,
          voterKey,
          createdAt: new Date(),
        })
        .run()

      const incFlowers = kind === 'flower' ? 1 : 0
      const incTomatoes = kind === 'tomato' ? 1 : 0
      tx.insert(personaSignalTotals)
        .values({
          personaId,
          flowers: incFlowers,
          tomatoes: incTomatoes,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: personaSignalTotals.personaId,
          set: {
            flowers: sql`${personaSignalTotals.flowers} + ${incFlowers}`,
            tomatoes: sql`${personaSignalTotals.tomatoes} + ${incTomatoes}`,
            updatedAt: new Date(),
          },
        })
        .run()

      const counts = this.messageCountsTx(tx, messageId)
      const totals = this.totalsTx(tx, personaId)
      return {
        ...counts,
        personaId,
        totalFlowers: totals.flowers,
        totalTomatoes: totals.tomatoes,
      }
    })
  }

  /** 撤花/番茄：撤销该主体在本条上最近一次同类投入；从未投过返回 changed=false */
  removeReaction(messageId: string, kind: ReactionKind, voterKey: string): ReactionRemoveResult | null {
    return this.db.transaction((tx) => {
      const msg = tx.select().from(messages).where(eq(messages.id, messageId)).get()
      if (!msg || !msg.personaId) return null
      const personaId = msg.personaId

      const latest = tx
        .select()
        .from(reactions)
        .where(
          and(
            eq(reactions.messageId, messageId),
            eq(reactions.kind, kind),
            eq(reactions.voterKey, voterKey),
          ),
        )
        .orderBy(desc(reactions.createdAt))
        .limit(1)
        .all()
      if (latest.length === 0) {
        const counts = this.messageCountsTx(tx, messageId)
        const totals = this.totalsTx(tx, personaId)
        return {
          ...counts,
          personaId,
          totalFlowers: totals.flowers,
          totalTomatoes: totals.tomatoes,
          changed: false,
        }
      }

      tx.delete(reactions).where(eq(reactions.id, latest[0]!.id)).run()

      const decFlowers = kind === 'flower' ? 1 : 0
      const decTomatoes = kind === 'tomato' ? 1 : 0
      tx.update(personaSignalTotals)
        .set({
          flowers: sql`max(${personaSignalTotals.flowers} - ${decFlowers}, 0)`,
          tomatoes: sql`max(${personaSignalTotals.tomatoes} - ${decTomatoes}, 0)`,
          updatedAt: new Date(),
        })
        .where(eq(personaSignalTotals.personaId, personaId))
        .run()

      const counts = this.messageCountsTx(tx, messageId)
      const totals = this.totalsTx(tx, personaId)
      return {
        ...counts,
        personaId,
        totalFlowers: totals.flowers,
        totalTomatoes: totals.tomatoes,
        changed: true,
      }
    })
  }

  /** 房间内全部消息的花/茄计数（快照基线一次取齐） */
  countsForRoom(roomId: string): Record<string, MessageReactionCounts> {
    const rows = this.db
      .select({
        messageId: reactions.messageId,
        kind: reactions.kind,
        n: sql<number>`count(*)`,
      })
      .from(reactions)
      .innerJoin(messages, eq(messages.id, reactions.messageId))
      .where(eq(messages.roomId, roomId))
      .groupBy(reactions.messageId, reactions.kind)
      .all()
    const out: Record<string, MessageReactionCounts> = {}
    for (const r of rows) {
      const cur = out[r.messageId] ?? { flower: 0, tomato: 0 }
      if (r.kind === 'flower') cur.flower = r.n
      else if (r.kind === 'tomato') cur.tomato = r.n
      out[r.messageId] = cur
    }
    return out
  }

  /** 分身累计（无记录给 0） */
  totalsForPersonas(personaIds: string[]): Record<string, { flowers: number; tomatoes: number }> {
    const out: Record<string, { flowers: number; tomatoes: number }> = {}
    for (const id of personaIds) out[id] = { flowers: 0, tomatoes: 0 }
    if (personaIds.length === 0) return out
    const rows = this.db
      .select()
      .from(personaSignalTotals)
      .where(inArray(personaSignalTotals.personaId, personaIds))
      .all()
    for (const r of rows) out[r.personaId] = { flowers: r.flowers, tomatoes: r.tomatoes }
    return out
  }

  /**
   * 单次衰减注入的数据源：该分身在本房"最近一条 done 发言之后"收到的花/茄。
   * 下一次发言完成（新的 done 消息）后这些反馈自然滑出窗口——只生效一次，不落库。
   */
  pendingReactionCounts(
    roomId: string,
    personaId: string,
    triggerTs: number,
  ): MessageReactionCounts {
    const last = this.db
      .select({ at: sql<number | Date>`max(${messages.createdAt})` })
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          eq(messages.personaId, personaId),
          eq(messages.status, 'done'),
          // timestamp_ms 列底表为整数，裸 sql 直接绑毫秒数（Date 不被 bun:sqlite 接受）
          sql`${messages.createdAt} <= ${triggerTs}`,
        ),
      )
      .get()
    const rawAt = last?.at
    const since =
      typeof rawAt === 'number' ? rawAt : rawAt instanceof Date ? rawAt.getTime() : 0
    const rows = this.db
      .select({ kind: reactions.kind, n: sql<number>`count(*)` })
      .from(reactions)
      .innerJoin(messages, eq(messages.id, reactions.messageId))
      .where(
        and(
          eq(messages.roomId, roomId),
          eq(reactions.personaId, personaId),
          sql`${reactions.createdAt} > ${since}`,
        ),
      )
      .groupBy(reactions.kind)
      .all()
    const counts = { flower: 0, tomato: 0 }
    for (const r of rows) {
      if (r.kind === 'flower') counts.flower = r.n
      else if (r.kind === 'tomato') counts.tomato = r.n
    }
    return counts
  }

  private messageCountsTx(tx: QueryRunner, messageId: string): MessageReactionCounts {
    const rows = tx
      .select({ kind: reactions.kind, n: sql<number>`count(*)` })
      .from(reactions)
      .where(eq(reactions.messageId, messageId))
      .groupBy(reactions.kind)
      .all()
    const counts = { flower: 0, tomato: 0 }
    for (const r of rows) {
      if (r.kind === 'flower') counts.flower = r.n
      else if (r.kind === 'tomato') counts.tomato = r.n
    }
    return counts
  }

  private totalsTx(tx: QueryRunner, personaId: string): { flowers: number; tomatoes: number } {
    const row = tx
      .select()
      .from(personaSignalTotals)
      .where(eq(personaSignalTotals.personaId, personaId))
      .get()
    return { flowers: row?.flowers ?? 0, tomatoes: row?.tomatoes ?? 0 }
  }

  /* -------------------------------- 标签投票 -------------------------------- */

  /**
   * 贴标签或投票：同分身下归一化键命中未撤销标签则投票，否则建标签并投首票。
   * 归一化/攻击性拦截在服务层完成，仓储只接收 tagKey 与展示原文。
   */
  createOrVoteTag(
    personaId: string,
    text: string,
    tagKey: string,
    voterKey: string,
    now: Date = new Date(),
  ): TagWithVotes {
    return this.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(personaTags)
        .where(
          and(
            eq(personaTags.personaId, personaId),
            eq(personaTags.tagKey, tagKey),
            sql`${personaTags.revokedAt} is null`,
          ),
        )
        .get()

      let tagId: string
      if (existing) {
        tagId = existing.id
        try {
          tx.insert(tagVotes)
            .values({ id: randomUUID(), tagId, voterKey, createdAt: now })
            .run()
        } catch (err) {
          if (!isUniqueError(err)) throw err
        }
      } else {
        tagId = randomUUID()
        tx.insert(personaTags)
          .values({
            id: tagId,
            personaId,
            tagText: text,
            tagKey,
            createdBy: voterKey,
            createdAt: now,
          })
          .run()
        tx.insert(tagVotes)
          .values({ id: randomUUID(), tagId, voterKey, createdAt: now })
          .run()
      }
      return this.tagWithVotesTx(tx, tagId, voterKey)!
    })
  }

  /** 撤票；零票标签当场软撤销（历史保留，同名可再建） */
  removeVote(
    personaId: string,
    tagId: string,
    voterKey: string,
    now: Date = new Date(),
  ): TagWithVotes | 'tag_not_found' {
    return this.db.transaction((tx) => {
      const tag = tx
        .select()
        .from(personaTags)
        .where(
          and(eq(personaTags.id, tagId), eq(personaTags.personaId, personaId)),
        )
        .get()
      if (!tag) return 'tag_not_found'

      tx.delete(tagVotes)
        .where(and(eq(tagVotes.tagId, tagId), eq(tagVotes.voterKey, voterKey)))
        .run()
      const remaining = tx
        .select({ n: sql<number>`count(*)` })
        .from(tagVotes)
        .where(eq(tagVotes.tagId, tagId))
        .get()
      if ((remaining?.n ?? 0) === 0 && tag.revokedAt === null) {
        tx.update(personaTags)
          .set({ revokedAt: now, revokedBy: voterKey })
          .where(eq(personaTags.id, tagId))
          .run()
      }
      return this.tagWithVotesTx(tx, tagId, voterKey) ?? 'tag_not_found'
    })
  }

  /** 房主/管理员撤下不当标签（软撤销，投票留痕） */
  revokeTag(personaId: string, tagId: string, by: string, now: Date = new Date()): PersonaTagRow | null {
    const tag = this.db
      .select()
      .from(personaTags)
      .where(and(eq(personaTags.id, tagId), eq(personaTags.personaId, personaId)))
      .get()
    if (!tag || tag.revokedAt !== null) return null
    this.db
      .update(personaTags)
      .set({ revokedAt: now, revokedBy: by })
      .where(eq(personaTags.id, tagId))
      .run()
    return this.db.select().from(personaTags).where(eq(personaTags.id, tagId)).get() ?? null
  }

  /** 分身在册（未撤销）标签，按票数 desc、createdAt asc 返回（Top5 由服务层截取） */
  listActiveTags(personaId: string, voterKey: string): TagWithVotes[] {
    const tags = this.db
      .select()
      .from(personaTags)
      .where(and(eq(personaTags.personaId, personaId), sql`${personaTags.revokedAt} is null`))
      .orderBy(desc(personaTags.createdAt))
      .all()
    return tags.map((tag) => this.tagWithVotes(this.db, tag, voterKey))
  }

  /** 批量取多个分身的在册标签（信号注入区块一次查齐） */
  listActiveTagsForPersonas(
    personaIds: string[],
    voterKey: string,
  ): Map<string, TagWithVotes[]> {
    const out = new Map<string, TagWithVotes[]>()
    if (personaIds.length === 0) return out
    const tags = this.db
      .select()
      .from(personaTags)
      .where(
        and(
          inArray(personaTags.personaId, personaIds),
          sql`${personaTags.revokedAt} is null`,
        ),
      )
      .orderBy(desc(personaTags.createdAt))
      .all()
    const mine = new Set(
      this.db
        .select({ tagId: tagVotes.tagId })
        .from(tagVotes)
        .where(
          and(eq(tagVotes.voterKey, voterKey), inArray(tagVotes.tagId, tags.map((t) => t.id))),
        )
        .all()
        .map((r) => r.tagId),
    )
    const counts = new Map(
      this.db
        .select({ tagId: tagVotes.tagId, n: sql<number>`count(*)` })
        .from(tagVotes)
        .where(inArray(tagVotes.tagId, tags.map((t) => t.id)))
        .groupBy(tagVotes.tagId)
        .all()
        .map((r): [string, number] => [r.tagId, r.n]),
    )
    for (const tag of tags) {
      const list = out.get(tag.personaId) ?? []
      list.push({ tag, votes: counts.get(tag.id) ?? 0, mine: mine.has(tag.id) })
      out.set(tag.personaId, list)
    }
    return out
  }

  private tagWithVotes(tx: QueryRunner, tag: PersonaTagRow, voterKey: string): TagWithVotes {
    const res = this.tagWithVotesTx(tx, tag.id, voterKey, tag)
    // 调用方已提供现存行，tagWithVotesTx 必回结果
    if (!res) throw new Error(`tag vanished mid-query: ${tag.id}`)
    return res
  }

  private tagWithVotesTx(
    tx: QueryRunner,
    tagId: string,
    voterKey: string,
    prefetched?: PersonaTagRow,
  ): TagWithVotes | null {
    const tag =
      prefetched ?? tx.select().from(personaTags).where(eq(personaTags.id, tagId)).get()
    if (!tag) return null
    const votes = tx
      .select({ n: sql<number>`count(*)` })
      .from(tagVotes)
      .where(eq(tagVotes.tagId, tagId))
      .get()?.n ?? 0
    const mine =
      tx
        .select({ id: tagVotes.id })
        .from(tagVotes)
        .where(and(eq(tagVotes.tagId, tagId), eq(tagVotes.voterKey, voterKey)))
        .get() !== undefined
    return { tag, votes, mine }
  }
}
