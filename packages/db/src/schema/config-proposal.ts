import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'
import { rooms } from './room.js'

/**
 * 全局配置变更提案：分身按管理员触发的回合提议，只登记不写入；
 * 管理员确认后由服务端执行并把前后值留档，用于审批卡与审计。
 */
export const configProposals = sqliteTable(
  'config_proposals',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    /** 触发提议的工具消息 */
    messageId: text('message_id').notNull(),
    personaId: text('persona_id').notNull(),
    /** 动作 id，如 model.setDefault / department.create */
    action: text('action').notNull(),
    /** 动作参数（已通过 zod 校验，绝不含密钥/口令；密钥一律显示为 ***） */
    inputJson: text('input_json').notNull(),
    /**
     * 提案里附带的密钥密文（如分身替用户配置模型时收到的 apiKey）。
     * 与 inputJson 分开存放：审批卡只展示 ***，确认执行时才解密并入参数。
     */
    secretsEncrypted: text('secrets_encrypted'),
    /** 提议时的字段快照（JSON 对象） */
    beforeJson: text('before_json').notNull(),
    /** 确认执行后的字段快照（JSON 对象）；未确认为空 */
    afterJson: text('after_json'),
    /** 审批卡展示的逐字段变更（JSON 数组） */
    changesJson: text('changes_json').notNull(),
    status: text('status', { enum: ['pending', 'confirmed', 'cancelled', 'failed'] })
      .notNull()
      .default('pending'),
    /** 执行失败时的归一化错误 key */
    errorKey: text('error_key'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    resolvedAt: integer('resolved_at', { mode: 'timestamp_ms' }),
    /** 执行确认/取消的管理员账号 id */
    resolvedBy: text('resolved_by'),
  },
  (t) => [
    index('config_proposals_room_idx').on(t.roomId),
    index('config_proposals_status_idx').on(t.roomId, t.status),
  ],
)
