import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { configProposals } from '../schema/index.js'
import type { ConfigProposalStatus } from '@zebby/shared'

export type ConfigProposalRow = typeof configProposals.$inferSelect

export type NewConfigProposal = {
  roomId: string
  messageId: string
  personaId: string
  action: string
  inputJson: string
  /** 提案附带的密钥密文；inputJson 里只保留 *** 占位 */
  secretsEncrypted?: string | null
  beforeJson: string
  changesJson: string
}

/** 全局配置提案仓储：状态机只允许 pending → confirmed/cancelled/failed */
export class ConfigProposalRepository {
  constructor(private readonly db: Db) {}

  create(input: NewConfigProposal): ConfigProposalRow {
    return this.db
      .insert(configProposals)
      .values({
        id: randomUUID(),
        roomId: input.roomId,
        messageId: input.messageId,
        personaId: input.personaId,
        action: input.action,
        inputJson: input.inputJson,
        secretsEncrypted: input.secretsEncrypted ?? null,
        beforeJson: input.beforeJson,
        changesJson: input.changesJson,
        status: 'pending',
        createdAt: new Date(),
      })
      .returning()
      .get()
  }

  get(id: string): ConfigProposalRow | null {
    return this.db.select().from(configProposals).where(eq(configProposals.id, id)).get() ?? null
  }

  findPendingByMessage(roomId: string, messageId: string): ConfigProposalRow | null {
    return (
      this.db
        .select()
        .from(configProposals)
        .where(
          and(
            eq(configProposals.roomId, roomId),
            eq(configProposals.messageId, messageId),
            eq(configProposals.status, 'pending'),
          ),
        )
        .orderBy(asc(configProposals.createdAt))
        .get() ?? null
    )
  }

  /**
   * 同房间、同动作、同参数的待审批提案：多个分身对同一变更重复提议时只保留第一张卡，
   * 避免同一种改动连着弹好几张审批卡。
   */
  findPendingBySignature(
    roomId: string,
    action: string,
    inputJson: string,
  ): ConfigProposalRow | null {
    return (
      this.db
        .select()
        .from(configProposals)
        .where(
          and(
            eq(configProposals.roomId, roomId),
            eq(configProposals.action, action),
            eq(configProposals.inputJson, inputJson),
            eq(configProposals.status, 'pending'),
          ),
        )
        .orderBy(asc(configProposals.createdAt))
        .get() ?? null
    )
  }

  listPendingByRoom(roomId: string): ConfigProposalRow[] {
    return this.db
      .select()
      .from(configProposals)
      .where(and(eq(configProposals.roomId, roomId), eq(configProposals.status, 'pending')))
      .orderBy(asc(configProposals.createdAt))
      .all()
  }

  resolve(
    id: string,
    input: {
      status: Exclude<ConfigProposalStatus, 'pending'>
      afterJson?: string | null
      errorKey?: string | null
      resolvedBy: string
    },
  ): ConfigProposalRow | null {
    return (
      this.db
        .update(configProposals)
        .set({
          status: input.status,
          afterJson: input.afterJson ?? null,
          errorKey: input.errorKey ?? null,
          resolvedAt: new Date(),
          resolvedBy: input.resolvedBy,
        })
        .where(and(eq(configProposals.id, id), eq(configProposals.status, 'pending')))
        .returning()
        .get() ?? null
    )
  }
}
