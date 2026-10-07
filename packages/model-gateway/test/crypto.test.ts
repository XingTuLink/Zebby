import { describe, expect, test, afterEach } from 'bun:test'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MASTER_KEY_ENC_VERSION,
  SecretSealError,
  createCipher,
  loadOrCreateMasterKey,
} from '../src/index.js'

let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'zebby-key-'))
  dirs.push(d)
  return d
}

const SECRET = 'sk-斑马-secret-1234567890'

describe('主密钥文件', () => {
  test('首次加载自动生成 32 字节文件，再次加载得到同一把密钥', () => {
    const keyPath = join(tempDir(), 'config', 'master.key')
    const k1 = loadOrCreateMasterKey(keyPath)
    const k2 = loadOrCreateMasterKey(keyPath)
    expect(k1.length).toBe(32)
    expect(statSync(keyPath).isFile()).toBe(true)
    expect(k1.equals(k2)).toBe(true)
  })

  test('损坏的主密钥文件抛 SecretSealError', () => {
    const keyPath = join(tempDir(), 'master.key')
    writeFileSync(keyPath, new Uint8Array(16))
    expect(() => loadOrCreateMasterKey(keyPath)).toThrow(SecretSealError)
  })
})

describe('AES-256-GCM 信封', () => {
  const cipher = createCipher(Buffer.from('x'.repeat(32)))

  test('加解密往返；密文带版本前缀且不等于明文', () => {
    const sealed = cipher.encrypt(SECRET)
    expect(sealed.startsWith(`v${MASTER_KEY_ENC_VERSION}.`)).toBe(true)
    expect(sealed).not.toContain(SECRET)
    expect(cipher.decrypt(sealed)).toBe(SECRET)
  })

  test('同一明文每次密文不同（随机 IV）', () => {
    expect(cipher.encrypt(SECRET)).not.toBe(cipher.encrypt(SECRET))
  })

  test('篡改密文 GCM 鉴权失败', () => {
    const sealed = cipher.encrypt(SECRET)
    const head = sealed.slice(0, sealed.length - 2)
    const flipped = sealed.endsWith('A') ? head + 'B' : head + 'A'
    expect(() => cipher.decrypt(flipped)).toThrow(SecretSealError)
  })

  test('错误密钥无法解密', () => {
    const sealed = cipher.encrypt(SECRET)
    const other = createCipher(Buffer.from('y'.repeat(32)))
    expect(() => other.decrypt(sealed)).toThrow(SecretSealError)
  })

  test('非法格式/未知版本拒绝', () => {
    expect(() => cipher.decrypt('plain-text')).toThrow(SecretSealError)
    expect(() => cipher.decrypt('v99.abc')).toThrow(SecretSealError)
  })
})
