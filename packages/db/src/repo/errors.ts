/** 唯一约束冲突，错误信息中带约束名便于定位是哪个唯一索引 */
export class UniqueViolationError extends Error {
  constructor(public readonly constraint: string, cause?: unknown) {
    super(`唯一约束冲突：${constraint}`)
    this.name = 'UniqueViolationError'
    if (cause instanceof Error) this.cause = cause
  }
}

/** 引用不存在的父行或删除被外键阻止 */
export class ForeignKeyViolationError extends Error {
  constructor(cause?: unknown) {
    super('外键约束冲突')
    this.name = 'ForeignKeyViolationError'
    if (cause instanceof Error) this.cause = cause
  }
}

const UNIQUE_PREFIX = 'UNIQUE constraint failed:'
const FK_PREFIX = 'FOREIGN KEY constraint failed'

/** 把底层 SQLite 错误归一化为仓储错误；非约束错误原样抛出 */
export function rethrowConstraintError(err: unknown): never {
  if (err instanceof Error) {
    if (err.message.includes(UNIQUE_PREFIX)) {
      const constraint = err.message.slice(err.message.indexOf(UNIQUE_PREFIX) + UNIQUE_PREFIX.length).trim()
      throw new UniqueViolationError(constraint, err)
    }
    if (err.message.includes(FK_PREFIX)) {
      throw new ForeignKeyViolationError(err)
    }
  }
  throw err
}
