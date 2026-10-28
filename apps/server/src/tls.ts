import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto'

/**
 * 生成自签 TLS 证书（纯 JS，不依赖 openssl，也不引入第三方库）。
 *
 * 为什么服务自己会生成证书：
 * 浏览器只在安全上下文（HTTPS 或 localhost）下开放麦克风。桌面端走 127.0.0.1
 * 天然满足；但「手机连同一局域网用 IP 访问」是 http，必须 HTTPS 才行。
 * 让用户自己申请证书、配反向代理，对自托管用户门槛太高，所以这里给一个
 * 一键生成自签证书的能力：首次访问时点一次「继续」，之后长期可用。
 *
 * 注意：自签证书只能消除浏览器警告的信任问题，不能防中间人，仅适合内网。
 */

/* --------------------------------- DER 编码 -------------------------------- */

function derLen(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len])
  const bytes: number[] = []
  let rest = len
  while (rest > 0) {
    bytes.unshift(rest & 0xff)
    rest >>= 8
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes])
}

function tlv(tag: number, body: Uint8Array): Uint8Array {
  const len = derLen(body.length)
  const out = new Uint8Array(1 + len.length + body.length)
  out[0] = tag
  out.set(len, 1)
  out.set(body, 1 + len.length)
  return out
}

const SEQ = 0x30
const SET = 0x31
const INT = 0x02
const BITSTR = 0x03
const OCTSTR = 0x04
const OID = 0x06
const BOOL = 0x01
const UTF8 = 0x0c
const UTCTIME = 0x17

function seq(...parts: Uint8Array[]): Uint8Array {
  return tlv(SEQ, concat(...parts))
}

function set(...parts: Uint8Array[]): Uint8Array {
  return tlv(SET, concat(...parts))
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function uint(bytes: Uint8Array): Uint8Array {
  // INTEGER 必须是有符号正数：最高位为 1 时补 0x00
  return tlv(INT, bytes[0]! & 0x80 ? concat(new Uint8Array([0]), bytes) : bytes)
}

function oid(dotted: string): Uint8Array {
  const parts = dotted.split('.').map((p) => Number.parseInt(p, 10))
  const first = 40 * parts[0]! + parts[1]!
  const bytes: number[] = [first]
  for (const part of parts.slice(2)) {
    const chunk: number[] = []
    let rest = part
    do {
      chunk.unshift(rest & 0x7f)
      rest >>= 7
    } while (rest > 0)
    for (let i = 0; i < chunk.length - 1; i++) chunk[i] = chunk[i]! | 0x80
    bytes.push(...chunk)
  }
  return tlv(OID, new Uint8Array(bytes))
}

function utf8(value: string): Uint8Array {
  return tlv(UTF8, new TextEncoder().encode(value))
}

function utcTime(date: Date): Uint8Array {
  const pad = (n: number) => String(n).padStart(2, '0')
  const text =
    String(date.getUTCFullYear() % 100).padStart(2, '0') +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z'
  return tlv(UTCTIME, new TextEncoder().encode(text))
}

function octetString(bytes: Uint8Array): Uint8Array {
  return tlv(OCTSTR, bytes)
}

function bitString(bytes: Uint8Array, unusedBits = 0): Uint8Array {
  return tlv(BITSTR, concat(new Uint8Array([unusedBits]), bytes))
}

/** 上下文相关标签：[n] 构造 */
function contextTag(n: number, body: Uint8Array): Uint8Array {
  return tlv(0xa0 | n, body)
}

/** RDN：CN / O */
function name(cn: string, org: string): Uint8Array {
  const cnAttr = set(seq(oid('2.5.4.3'), utf8(cn)))
  const orgAttr = set(seq(oid('2.5.4.10'), utf8(org)))
  return seq(cnAttr, orgAttr)
}

/* --------------------------------- 主体逻辑 -------------------------------- */

export interface GeneratedCertificate {
  certPem: string
  keyPem: string
  /** 证书里写进 SAN 的地址，顺带给界面展示 */
  subjectAltNames: string[]
  notBefore: Date
  notAfter: Date
}

export interface GenerateOptions {
  /** 写入 SAN 的 DNS 名（默认 localhost） */
  hostnames?: string[]
  /** 写入 SAN 的 IPv4/IPv6 地址 */
  ipAddresses?: string[]
  /** 主题里展示的组织名 */
  organization?: string
  /** 有效期天数，默认 3650（内网自签没必要频繁更换） */
  days?: number
}

const SHA256_RSA = seq(oid('1.2.840.113549.1.1.11'), tlv(0x05, new Uint8Array(0)))

function ipv4ToBytes(ip: string): Uint8Array | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const octets = parts.map((p) => Number.parseInt(p, 10))
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return new Uint8Array(octets)
}

/** 生成自签证书；调用方负责把结果落盘并重启监听 */
export function generateSelfSignedCertificate(
  options: GenerateOptions = {},
): GeneratedCertificate {
  const hostnames = options.hostnames?.length ? options.hostnames : ['localhost']
  const ipAddresses = options.ipAddresses ?? []
  const organization = options.organization ?? 'Zebby Self-Hosted'
  const days = options.days ?? 3650

  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const spki = new Uint8Array(
    publicKey.export({ type: 'spki', format: 'der' }) as unknown as ArrayBufferLike as ArrayBuffer,
  )

  const notBefore = new Date(Date.now() - 60_000)
  const notAfter = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  const serial = randomBytes(16)
  serial[0] = serial[0]! & 0x7f // 保证正整数

  // SAN：DNS 用 [2] IA5String，IP 用 [7] OCTET STRING
  const generalNames: Uint8Array[] = []
  const written: string[] = []
  for (const host of hostnames) {
    generalNames.push(tlv(0x82, new TextEncoder().encode(host)))
    written.push(host)
  }
  for (const ip of ipAddresses) {
    const bytes = ipv4ToBytes(ip)
    if (!bytes) continue
    generalNames.push(tlv(0x87, bytes))
    written.push(ip)
  }

  const basicConstraints = seq(
    oid('2.5.29.19'),
    tlv(BOOL, new Uint8Array([0xff])), // critical
    octetString(seq(tlv(BOOL, new Uint8Array([0xff])))), // CA:TRUE
  )
  const keyUsage = seq(
    oid('2.5.29.15'),
    tlv(BOOL, new Uint8Array([0xff])),
    // digitalSignature | keyEncipherment | keyCertSign
    octetString(bitString(new Uint8Array([0xa4]), 2)),
  )
  const extKeyUsage = seq(
    oid('2.5.29.37'),
    octetString(seq(oid('1.3.6.1.5.5.7.3.1'))), // serverAuth
  )
  const subjectAltName = seq(
    oid('2.5.29.17'),
    octetString(seq(...generalNames)),
  )

  const tbs = seq(
    contextTag(0, uint(new Uint8Array([2]))), // v3
    uint(serial),
    SHA256_RSA,
    name(organization, organization),
    seq(utcTime(notBefore), utcTime(notAfter)),
    name(organization, organization),
    spki,
    contextTag(3, seq(basicConstraints, keyUsage, extKeyUsage, subjectAltName)),
  )

  const signature = new Uint8Array(sign('sha256', tbs, privateKey))
  const certificate = seq(tbs, SHA256_RSA, bitString(signature))

  return {
    certPem: toPem('CERTIFICATE', certificate),
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    subjectAltNames: written,
    notBefore,
    notAfter,
  }
}

/** 转成 PEM；每行 64 字符 */
export function toPem(label: string, der: Uint8Array): string {
  const base64 = Buffer.from(der).toString('base64')
  const lines = base64.match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

/** 自检：用 Node 自己的解析器验证生成的证书是否合法、SAN 是否生效 */
export function inspectCertificate(certPem: string): {
  subject: string
  validTo: string
  valid: boolean
  san: string[]
} {
  const x509 = new X509Certificate(certPem)
  return {
    subject: x509.subject,
    validTo: x509.validTo,
    valid: x509.checkIssued(x509) && x509.verify(x509.publicKey) !== false,
    san: x509.subjectAltName ? x509.subjectAltName.split(', ').map((s) => s.trim()) : [],
  }
}
