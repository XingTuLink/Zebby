import { afterEach, describe, expect, test } from 'bun:test'
import { clearedSessionCookie, sessionCookie } from '../src/auth/session.js'

const ENV_KEY = 'ZEBBY_COOKIE_SECURE'

afterEach(() => {
  delete process.env[ENV_KEY]
})

describe('会话 cookie 的 Secure 开关', () => {
  test('默认 HTTP 部署不追加 Secure', () => {
    expect(sessionCookie('token')).not.toContain('Secure')
    expect(clearedSessionCookie()).not.toContain('Secure')
  })

  test('ZEBBY_COOKIE_SECURE=1 时登录与登出 cookie 都追加 Secure', () => {
    process.env[ENV_KEY] = '1'
    expect(sessionCookie('token')).toContain('; Secure')
    expect(clearedSessionCookie()).toContain('; Secure')
  })

  test('非 1 的取值不追加 Secure', () => {
    process.env[ENV_KEY] = 'true'
    expect(sessionCookie('token')).not.toContain('Secure')
  })
})
