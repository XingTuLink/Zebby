import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as schema from './schema/index.js'

export type Db = ReturnType<typeof drizzle<typeof schema>>

export interface OpenedDatabase {
  db: Db
  raw: Database
  close: () => void
}

export interface OpenDatabaseOptions {
  /** SQLite 文件路径；目录不存在会自动创建 */
  path: string
  /** 版本化迁移目录，默认指向包内 drizzle/ */
  migrationsFolder?: string
  /** 迁移前备份输出目录，默认 <库文件目录>/backups */
  backupDir?: string
}

const packageMigrationsFolder = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'drizzle',
)

/**
 * 打开数据库并应用连接惯例：WAL、外键强制、忙等待。
 * 存在待应用迁移时，先做整库文件备份再增量迁移；无待应用迁移时不动数据文件。
 */
export function openDatabase(options: OpenDatabaseOptions): OpenedDatabase {
  const dbPath = options.path
  const migrationsFolder = options.migrationsFolder ?? packageMigrationsFolder
  mkdirSync(dirname(dbPath), { recursive: true })

  const existedBefore = existsSync(dbPath)
  const raw = new Database(dbPath, { create: true })
  raw.exec('PRAGMA journal_mode=WAL')
  raw.exec('PRAGMA foreign_keys=ON')
  raw.exec('PRAGMA busy_timeout=5000')

  const db = drizzle(raw, { schema })

  if (existedBefore && countPendingMigrations(raw, migrationsFolder) > 0) {
    backupDatabaseFile(raw, dbPath, options.backupDir ?? join(dirname(dbPath), 'backups'))
  }
  migrate(db, { migrationsFolder })

  return {
    db,
    raw,
    close: () => raw.close(),
  }
}

/** 待应用迁移数 = 迁移目录中的 SQL 文件数 − __drizzle_migrations 已记录数 */
function countPendingMigrations(raw: Database, migrationsFolder: string): number {
  const sqlFiles = readdirSync(migrationsFolder).filter((f) => f.endsWith('.sql'))
  let applied = 0
  try {
    const row = raw.query('SELECT count(*) AS c FROM __drizzle_migrations').get() as
      | { c: number }
      | undefined
    applied = row?.c ?? 0
  } catch {
    // 迁移记录表尚不存在，视为全部待应用
    applied = 0
  }
  return Math.max(0, sqlFiles.length - applied)
}

/** checkpoint 合并 WAL 后复制整库文件，时间戳命名 */
function backupDatabaseFile(raw: Database, dbPath: string, backupDir: string): void {
  raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  mkdirSync(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const target = join(backupDir, `${basename(dbPath)}.bak.${stamp}`)
  cpSync(dbPath, target)
}
