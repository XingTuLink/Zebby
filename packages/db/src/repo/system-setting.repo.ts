import { eq } from 'drizzle-orm'
import type { Db } from '../client.js'
import { systemSettings } from '../schema/index.js'
import type { SystemSettingKey, SystemSettingValue } from '@zebby/shared'
import {
  SYSTEM_SETTING_DEFAULTS,
  systemSettingKeySchema,
  systemSettingValueSchemas,
} from '@zebby/shared'
import type { SystemSettingRow } from './types.js'

/** 系统配置口袋：读写单个键；缺键或值损坏时回落默认值，不写入库 */
export class SystemSettingRepository {
  constructor(private readonly db: Db) {}

  row(key: SystemSettingKey): SystemSettingRow | null {
    return this.db.select().from(systemSettings).where(eq(systemSettings.key, key)).get() ?? null
  }

  list(): SystemSettingRow[] {
    return this.db.select().from(systemSettings).all()
  }

  /** 取生效值：库中无该键或值不合法时返回缺省 |
   * 单键解析失败不阻断其他配置 */
  get<K extends SystemSettingKey>(key: K): SystemSettingValue<K> {
    const current = this.row(key)
    if (current) {
      const parsed = systemSettingValueSchemas[key].safeParse(parseJson(current.valueJson))
      if (parsed.success) return parsed.data as SystemSettingValue<K>
    }
    return SYSTEM_SETTING_DEFAULTS[key] as SystemSettingValue<K>
  }

  /** 全量生效配置（含未落库项的默认值） */
  snapshot(): { [K in SystemSettingKey]: SystemSettingValue<K> } {
    return Object.fromEntries(
      systemSettingKeySchema.options.map((key) => [key, this.get(key)]),
    ) as { [K in SystemSettingKey]: SystemSettingValue<K> }
  }

  /** 写入单个键；值不合该键的 schema 时返回 null，不落库 */
  set<K extends SystemSettingKey>(key: K, value: unknown): SystemSettingRow | null {
    const parsed = systemSettingValueSchemas[key].safeParse(value)
    if (!parsed.success) return null
    const row = { key, valueJson: JSON.stringify(parsed.data), updatedAt: new Date() }
    return this.db
      .insert(systemSettings)
      .values(row)
      .onConflictDoUpdate({ target: systemSettings.key, set: row })
      .returning()
      .get()
  }

  /** 删除该键，之后回落默认值 */
  remove(key: SystemSettingKey): boolean {
    return (
      this.db.delete(systemSettings).where(eq(systemSettings.key, key)).returning().get() !==
      undefined
    )
  }
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}
