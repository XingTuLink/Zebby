import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 本地密钥保管：
 * - 主密钥为 32 字节随机数，存独立文件（master.key），仅本机本用户可读；
 * - 业务密钥（模型 API key）用 AES-256-GCM 加密后落库，
 *   密文格式 `v<版本>.<base64url>`，载荷 = iv(12) || authTag(16) || ciphertext；
 * - 版本前缀支持未来主密钥轮换后的无感重加密。
 */
export const MASTER_KEY_ENC_VERSION = 1
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export class SecretSealError extends Error {
  constructor(
    message: string,
    readonly reason: 'bad_format' | 'bad_version' | 'tampered' | 'bad_key_file',
  ) {
    super(message)
    this.name = 'SecretSealError'
  }
}

export interface SecretCipher {
  /** 当前主密钥版本，写入 model_configs.key_enc_version */
  readonly version: number
  encrypt(plaintext: string): string
  decrypt(sealed: string): string
}

/** 读取主密钥文件；不存在则生成（目录自动创建，权限收紧为仅属主可读写） */
export function loadOrCreateMasterKey(filePath: string): Buffer {
  if (!existsSync(filePath)) {
    mkdirSync(dirname(filePath), { recursive: true })
    const key = randomBytes(KEY_BYTES)
    writeFileSync(filePath, key, { mode: 0o600 })
    // 显式收紧：writeFileSync 的 mode 受进程 umask 影响
    chmodSync(filePath, 0o600)
    return key
  }
  const key = readFileSync(filePath)
  if (key.length !== KEY_BYTES) {
    throw new SecretSealError(
      `主密钥长度非法：期望 ${KEY_BYTES} 字节，实际 ${key.length} 字节`,
      'bad_key_file',
    )
  }
  return key
}

export function createCipher(masterKey: Buffer, version = MASTER_KEY_ENC_VERSION): SecretCipher {
  if (masterKey.length !== KEY_BYTES) {
    throw new SecretSealError(`主密钥长度必须为 ${KEY_BYTES} 字节`, 'bad_key_file')
  }
  return {
    version,
    encrypt(plaintext: string): string {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', masterKey, iv)
      const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      const payload = Buffer.concat([iv, tag, ct])
      return `v${version}.${payload.toString('base64url')}`
    },
    decrypt(sealed: string): string {
      const match = /^v(\d+)\.(.+)$/.exec(sealed)
      if (!match) throw new SecretSealError('密文格式非法', 'bad_format')
      const sealedVersion = Number(match[1])
      if (sealedVersion !== version) {
        throw new SecretSealError(`不支持的密文版本 v${sealedVersion}`, 'bad_version')
      }
      let payload: Buffer
      try {
        payload = Buffer.from(match[2]!, 'base64url')
      } catch {
        throw new SecretSealError('密文格式非法', 'bad_format')
      }
      if (payload.length < IV_BYTES + TAG_BYTES + 1) {
        throw new SecretSealError('密文长度非法', 'bad_format')
      }
      const iv = payload.subarray(0, IV_BYTES)
      const tag = payload.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
      const ct = payload.subarray(IV_BYTES + TAG_BYTES)
      try {
        const decipher = createDecipheriv('aes-256-gcm', masterKey, iv)
        decipher.setAuthTag(tag)
        return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
      } catch {
        // GCM 鉴权失败 = 被篡改或主密钥不匹配；错误内容不得回显密文
        throw new SecretSealError('密文鉴权失败（已损坏或主密钥不匹配）', 'tampered')
      }
    },
  }
}

/** 从文件加载主密钥并构造加解密封装 */
export function loadOrCreateCipher(filePath: string): SecretCipher {
  return createCipher(loadOrCreateMasterKey(filePath))
}

/** 生成请求/调用追踪 id */
export function newTraceId(): string {
  return randomUUID()
}
