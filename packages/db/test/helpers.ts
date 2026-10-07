import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { openDatabase, type OpenedDatabase } from '../src/index.js'

export type TempDatabase = OpenedDatabase & { dbPath: string }

/** 每个测试套件使用独立临时库，迁移全量执行；结束后清理 db/wal/shm */
export function openTempDatabase(): TempDatabase {
  const dbPath = join(tmpdir(), `zebby-test-${randomUUID()}.db`)
  const opened = openDatabase({ path: dbPath })
  const close = () => {
    opened.close()
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true })
      } catch {
        // 临时文件清理失败不影响测试结论
      }
    }
  }
  return { ...opened, dbPath, close }
}
