import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, ne, notInArray, sql, type SQL } from 'drizzle-orm'
import { MESSAGE_CONTEXT_RADIUS, MESSAGE_SEARCH_LIMIT_DEFAULT } from '@zebby/shared'
import type { Db } from '../client.js'
import { messages, messageRefs, modelConfigs, personas } from '../schema/index.js'
import type { MessagePatch, MessageRow, NewMessage } from './types.js'
import { buildFtsMatch, tokenizeForFts } from '../search.js'
import { rethrowConstraintError } from './errors.js'

export interface NewMessageInput extends Omit<NewMessage, 'id' | 'createdAt'> {
  id?: string
  /** 测试/数据导入可显式指定创建时间；缺省取当前时刻 */
  createdAt?: Date
  /** 随消息同事务落库的引用（人言引用/AI 引用） */
  refs?: Array<{ refMessageId: string; excerpt: string }>
  /** 供 FTS 建索引的可检索正文；null/空=该消息不建索引（system/status） */
  searchText?: string | null
}

/** 房间用量总计（看板） */
export interface UsageTotalsRow {
  tokensIn: number
  tokensOut: number
  cost: number
  /** 计入统计的发言条数 */
  messages: number
  estimatedMessages: number
}

/** 用量分组行（按分身/模型配置） */
export interface UsageGroupRow {
  key: string | null
  name: string | null
  tokensIn: number
  tokensOut: number
  cost: number
  messages: number
}

/** 用量按天分组行 */
export interface UsageDayRow {
  /** 本地时区 YYYY-MM-DD */
  date: string
  tokensIn: number
  tokensOut: number
  cost: number
  messages: number
}

/** 最近消息读取面的附加过滤条件；缺省保持时间线原行为 */
export interface LatestMessageFilter {
  /** 排除的消息类型，例如工具记账行 */
  excludeTypes?: readonly MessageRow['type'][]
  /** 排除的消息 ID，例如原生工具交换已回填的助手消息 */
  excludeIds?: readonly string[]
  /** 只保留带正文的消息，过滤空壳续答行 */
  requireText?: boolean
}

/** 可执行参数化 SQL 的最小形状（库连接与事务对象均满足） */
type SqlRunner = { run: (query: SQL) => unknown }

/**
 * 看板用量范围：已落账发言（done/aborted）中实际产生用量的条目；
 * 真人/系统发言用量为 0，不进统计。
 */
function usageScope(roomId: string, sinceMs?: number): SQL | undefined {
  return and(
    eq(messages.roomId, roomId),
    inArray(messages.status, ['done', 'aborted']),
    // OR 必须整体加括号：and() 不会为内层 OR 自动补括号
    sql`((${messages.tokensIn} + ${messages.tokensOut}) > 0 or ${messages.cost} > 0)`,
    sinceMs !== undefined ? sql`${messages.createdAt} >= ${sinceMs}` : undefined,
  )
}

/** FTS 先删后插；调用方必须已处于事务中 */
function syncFts(
  tx: SqlRunner,
  msg: { id: string; roomId: string; text: string | null | undefined },
): void {
  tx.run(sql`DELETE FROM messages_fts WHERE message_id = ${msg.id}`)
  const tokenized = msg.text ? tokenizeForFts(msg.text) : ''
  if (tokenized) {
    tx.run(
      sql`INSERT INTO messages_fts (message_id, room_id, content)
          VALUES (${msg.id}, ${msg.roomId}, ${tokenized})`,
    )
  }
}

export class MessageRepository {
  constructor(private readonly db: Db) {}

  /** 消息写入与 FTS 索引、引用行必须同事务，失败整体回滚 */
  create(input: NewMessageInput): MessageRow {
    const { refs, searchText, ...cols } = input
    const row: NewMessage = {
      id: cols.id ?? randomUUID(),
      createdAt: new Date(),
      ...cols,
    }
    try {
      return this.db.transaction((tx) => {
        const inserted = tx.insert(messages).values(row).returning().get()
        for (const ref of refs ?? []) {
          tx.insert(messageRefs)
            .values({ id: randomUUID(), messageId: inserted.id, ...ref })
            .run()
        }
        syncFts(tx, { id: inserted.id, roomId: inserted.roomId, text: searchText ?? null })
        return inserted
      })
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  get(id: string): MessageRow | null {
    return this.db.select().from(messages).where(eq(messages.id, id)).get() ?? null
  }

  /**
   * 最近一页（内部按插入序倒取 limit 再翻转为正序）。
   * 同毫秒消息可能并发产生，createdAt 无法区分先后；
   * rowid 是 SQLite 单调插入序，作为时间线的权威排序键。
   */
  listLatest(roomId: string, limit: number, filter?: LatestMessageFilter): MessageRow[] {
    const extra = [
      filter?.excludeTypes?.length
        ? notInArray(messages.type, [...filter.excludeTypes])
        : undefined,
      filter?.excludeIds?.length ? notInArray(messages.id, [...filter.excludeIds]) : undefined,
      filter?.requireText
        ? sql`case when json_valid(${messages.payloadJson}) then length(trim(coalesce(json_extract(${messages.payloadJson}, '$.text'), ''))) > 0 else 1 end`
        : undefined,
    ]
    return this.db
      .select()
      .from(messages)
      // type='status' 是接龙静默等场景的纯记账行，不进任何时间线读取面；
      // type='comment' 是议事旁观批注，只在独立面板与上下文注入里出现
      .where(
        and(
          eq(messages.roomId, roomId),
          ne(messages.type, 'status'),
          ne(messages.type, 'comment'),
          ...extra,
        ),
      )
      .orderBy(sql`rowid DESC`)
      .limit(limit)
      .all()
      .reverse()
  }

  /** 诊断用：按房间取指定类型、时间范围内的最近消息（倒序） */
  listRecentByType(
    roomId: string,
    type: MessageRow['type'],
    sinceMs: number,
    limit: number,
  ): MessageRow[] {
    return this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          eq(messages.type, type),
          sql`${messages.createdAt} >= ${sinceMs}`,
        ),
      )
      .orderBy(sql`rowid DESC`)
      .limit(limit)
      .all()
  }

  /** 游标翻页：返回 beforeId 之前（rowid 更小、更旧）的一页，正序 */
  listBefore(roomId: string, beforeId: string, limit: number): MessageRow[] {
    const cursor = this.db
      .select({ rowid: sql<number>`rowid` })
      .from(messages)
      .where(eq(messages.id, beforeId))
      .get()
    if (!cursor) return []
    return this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          ne(messages.type, 'status'),
          ne(messages.type, 'comment'),
          sql`rowid < ${cursor.rowid}`,
        ),
      )
      .orderBy(sql`rowid DESC`)
      .limit(limit)
      .all()
      .reverse()
  }

  /**
   * 房间内全文检索：FTS 按 rank 取命中 id，再取整行并还原相关度顺序。
   * 与时间线读取面一致，status / comment 不进入结果。
   */
  search(roomId: string, query: string, limit = MESSAGE_SEARCH_LIMIT_DEFAULT): MessageRow[] {
    const match = buildFtsMatch(query)
    if (!match) return []
    const ids = this.db.$client
      .query(
        `SELECT message_id AS messageId
         FROM messages_fts
         WHERE messages_fts MATCH ?1 AND room_id = ?2
         ORDER BY rank
         LIMIT ?3`,
      )
      .all(match, roomId, limit) as Array<{ messageId: string }>
    if (ids.length === 0) return []
    const rows = this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          inArray(
            messages.id,
            ids.map((row) => row.messageId),
          ),
          ne(messages.type, 'status'),
          ne(messages.type, 'comment'),
        ),
      )
      .all()
    const byId = new Map(rows.map((row) => [row.id, row]))
    return ids
      .map((row) => byId.get(row.messageId))
      .filter((row): row is MessageRow => row !== undefined)
  }

  /**
   * 单条消息的上下文窗口：旧侧含目标消息共 radius + 1 条，新侧 radius 条，
   * 按插入序正序返回；status / comment 不进入窗口。
   */
  listAround(
    roomId: string,
    messageId: string,
    radius = MESSAGE_CONTEXT_RADIUS,
  ): MessageRow[] {
    const cursor = this.db
      .select({ rowid: sql<number>`rowid` })
      .from(messages)
      .where(eq(messages.id, messageId))
      .get()
    if (!cursor) return []
    const older = this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          ne(messages.type, 'status'),
          ne(messages.type, 'comment'),
          sql`rowid <= ${cursor.rowid}`,
        ),
      )
      .orderBy(sql`rowid DESC`)
      .limit(radius + 1)
      .all()
      .reverse()
    const newer = this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          ne(messages.type, 'status'),
          ne(messages.type, 'comment'),
          sql`rowid > ${cursor.rowid}`,
        ),
      )
      .orderBy(sql`rowid ASC`)
      .limit(radius)
      .all()
    return [...older, ...newer]
  }

  /**
   * 房间已落账发言的 token/费用累计（streaming/failed 不计；真人发言用量为 0）。
   * aborted 计入：预算触顶中止的半截发言已被上游实际计费，硬顶必须把它算进去。
   */
  sumDoneUsage(roomId: string): {
    tokensIn: number
    tokensOut: number
    cachedIn: number
    cost: number
  } {
    const row = this.db
      .select({
        tokensIn: sql<number>`coalesce(sum(${messages.tokensIn}), 0)`,
        tokensOut: sql<number>`coalesce(sum(${messages.tokensOut}), 0)`,
        cachedIn: sql<number>`coalesce(sum(${messages.cachedInTokens}), 0)`,
        cost: sql<number>`coalesce(sum(${messages.cost}), 0)`,
      })
      .from(messages)
      .where(and(eq(messages.roomId, roomId), inArray(messages.status, ['done', 'aborted'])))
      .get()
    return {
      tokensIn: row?.tokensIn ?? 0,
      tokensOut: row?.tokensOut ?? 0,
      cachedIn: row?.cachedIn ?? 0,
      cost: row?.cost ?? 0,
    }
  }

  /** 房间用量总计；sinceMs 缺省=全房累计，传入则只算该时刻之后 */
  usageTotals(roomId: string, sinceMs?: number): UsageTotalsRow {
    const row = this.db
      .select({
        tokensIn: sql<number>`coalesce(sum(${messages.tokensIn}), 0)`,
        tokensOut: sql<number>`coalesce(sum(${messages.tokensOut}), 0)`,
        cost: sql<number>`coalesce(sum(${messages.cost}), 0)`,
        messages: sql<number>`count(*)`,
        estimatedMessages: sql<number>`coalesce(sum(${messages.costEstimated}), 0)`,
      })
      .from(messages)
      .where(usageScope(roomId, sinceMs))
      .get()
    return {
      tokensIn: row?.tokensIn ?? 0,
      tokensOut: row?.tokensOut ?? 0,
      cost: row?.cost ?? 0,
      messages: row?.messages ?? 0,
      estimatedMessages: row?.estimatedMessages ?? 0,
    }
  }

  /** 按分身聚合用量，费用降序；分身已删除时 name 为 null */
  usageByPersona(roomId: string, sinceMs?: number): UsageGroupRow[] {
    return this.db
      .select({
        key: messages.personaId,
        name: personas.name,
        tokensIn: sql<number>`coalesce(sum(${messages.tokensIn}), 0)`,
        tokensOut: sql<number>`coalesce(sum(${messages.tokensOut}), 0)`,
        cost: sql<number>`coalesce(sum(${messages.cost}), 0)`,
        messages: sql<number>`count(*)`,
      })
      .from(messages)
      .leftJoin(personas, eq(messages.personaId, personas.id))
      .where(usageScope(roomId, sinceMs))
      .groupBy(messages.personaId, personas.name)
      .orderBy(
        sql`sum(${messages.cost}) desc, sum(${messages.tokensIn} + ${messages.tokensOut}) desc`,
      )
      .all()
  }

  /** 按模型配置聚合用量，费用降序；配置已删除时 name 为 null */
  usageByModel(roomId: string, sinceMs?: number): UsageGroupRow[] {
    return this.db
      .select({
        key: messages.modelConfigId,
        name: modelConfigs.name,
        tokensIn: sql<number>`coalesce(sum(${messages.tokensIn}), 0)`,
        tokensOut: sql<number>`coalesce(sum(${messages.tokensOut}), 0)`,
        cost: sql<number>`coalesce(sum(${messages.cost}), 0)`,
        messages: sql<number>`count(*)`,
      })
      .from(messages)
      .leftJoin(modelConfigs, eq(messages.modelConfigId, modelConfigs.id))
      .where(usageScope(roomId, sinceMs))
      .groupBy(messages.modelConfigId, modelConfigs.name)
      .orderBy(
        sql`sum(${messages.cost}) desc, sum(${messages.tokensIn} + ${messages.tokensOut}) desc`,
      )
      .all()
  }

  /** 按本地日期聚合用量，日期升序；只返回有计费用的日期 */
  usageByDay(roomId: string, sinceMs?: number): UsageDayRow[] {
    const day = sql<string>`strftime('%Y-%m-%d', ${messages.createdAt} / 1000, 'unixepoch', 'localtime')`
    return this.db
      .select({
        date: day,
        tokensIn: sql<number>`coalesce(sum(${messages.tokensIn}), 0)`,
        tokensOut: sql<number>`coalesce(sum(${messages.tokensOut}), 0)`,
        cost: sql<number>`coalesce(sum(${messages.cost}), 0)`,
        messages: sql<number>`count(*)`,
      })
      .from(messages)
      .where(usageScope(roomId, sinceMs))
      .groupBy(day)
      .orderBy(day)
      .all()
  }

  /** 线程全部回复（按插入序）；上限内一次取齐 */
  listThread(roomId: string, threadRootId: string, limit: number): MessageRow[] {
    return this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          eq(messages.threadRootId, threadRootId),
          ne(messages.type, 'status'),
          ne(messages.type, 'comment'),
        ),
      )
      .orderBy(sql`rowid ASC`)
      .limit(limit)
      .all()
  }

  /**
   * 房间旁观批注：只取 comment 行，按插入序正序返回。
   * until 用于上下文注入时截断到触发时刻，保证并行发言看到同一份基线。
   */
  listComments(roomId: string, limit: number, until?: number): MessageRow[] {
    return this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          eq(messages.type, 'comment'),
          until !== undefined ? sql`${messages.createdAt} <= ${until}` : undefined,
        ),
      )
      .orderBy(sql`rowid DESC`)
      .limit(limit)
      .all()
      .reverse()
  }

  /** 房间内各线程根的回复条数（含不在最近消息窗口内的回复） */
  threadCounts(roomId: string): Record<string, number> {
    const rows = this.db
      .select({ rootId: messages.threadRootId, count: sql<number>`count(*)` })
      .from(messages)
      .where(and(eq(messages.roomId, roomId), sql`${messages.threadRootId} is not null`))
      .groupBy(messages.threadRootId)
      .all()
    const out: Record<string, number> = {}
    for (const r of rows) {
      if (r.rootId) out[r.rootId] = r.count
    }
    return out
  }

  /**
   * 终态规范化：替换载荷与引用关系并重建 FTS（同一事务）。
   * 供 AI 结构化引用在生成结束时落定 quote 载荷；旧 refs 整组替换。
   */
  setPayloadWithRefs(
    id: string,
    payloadJson: string,
    searchText: string,
    refs: Array<{ refMessageId: string; excerpt: string }>,
  ): MessageRow | null {
    const row = this.get(id)
    if (!row) return null
    try {
      return this.db.transaction((tx) => {
        const updated = tx
          .update(messages)
          .set({ payloadJson, type: refs.length > 0 ? 'quote' : 'text' })
          .where(eq(messages.id, id))
          .returning()
          .get()
        tx.delete(messageRefs).where(eq(messageRefs.messageId, id)).run()
        for (const ref of refs) {
          tx.insert(messageRefs)
            .values({ id: randomUUID(), messageId: id, ...ref })
            .run()
        }
        syncFts(tx, { id, roomId: row.roomId, text: searchText })
        return updated
      })
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 流式窗口落盘：正文与 FTS 索引一起推进，断线重连可见半截 */
  persistContent(id: string, payloadJson: string, searchText: string): MessageRow | null {
    const row = this.get(id)
    if (!row) return null
    try {
      return this.db.transaction((tx) => {
        const updated = tx
          .update(messages)
          .set({ payloadJson })
          .where(eq(messages.id, id))
          .returning()
          .get()
        syncFts(tx, { id, roomId: row.roomId, text: searchText })
        return updated
      })
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** done/aborted/failed 终态：状态、用量、费用一次结清 */
  finish(id: string, patch: MessagePatch): MessageRow | null {
    try {
      return this.db.update(messages).set(patch).where(eq(messages.id, id)).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /** 钉住 / 取消钉住（房主操作，权限在路由层校验） */
  setPinned(id: string, pinned: boolean): MessageRow | null {
    try {
      return this.db.update(messages).set({ pinned }).where(eq(messages.id, id)).returning().get()
    } catch (err) {
      rethrowConstraintError(err)
    }
  }

  /**
   * 房间内被钉住的有效发言（done、真人/分身），按钉住集合供 ContextBuilder
   * 逐字注入；上限保护，超出取最新若干条。
   */
  listPinned(roomId: string, limit = 20): MessageRow[] {
    return this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.roomId, roomId),
          eq(messages.pinned, true),
          eq(messages.status, 'done'),
          inArray(messages.senderKind, ['human', 'persona']),
        ),
      )
      .orderBy(asc(messages.createdAt))
      .limit(limit)
      .all()
  }

  /**
   * 进程重启恢复：任何 streaming 消息都不可能还在流，一律复位 aborted。
   * 返回复位消息（id+roomId），供会话层补发终态事件。
   */
  resetStreamingOnBoot(): Array<{ id: string; roomId: string }> {
    const rows = this.db
      .select({ id: messages.id, roomId: messages.roomId })
      .from(messages)
      .where(eq(messages.status, 'streaming'))
      .all()
    if (rows.length > 0) {
      this.db
        .update(messages)
        .set({ status: 'aborted' })
        .where(eq(messages.status, 'streaming'))
        .run()
    }
    return rows
  }
}
