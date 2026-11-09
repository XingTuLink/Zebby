/**
 * 日志脱敏与指纹归一：log.read / log.summary 与前端错误上报共用同一套规则。
 * 所有进入日志文件的不可信文本都必须先过这里，避免另写一套规则导致漏网。
 */

import type { Repositories } from '@zebby/db'
import type { SecretCipher } from '@zebby/model-gateway'
import { REDACTED, redactKnownSecrets, unsealSecrets } from './mcp/secrets.js'

/** PEM 私钥块 */
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g
/** Authorization 头（含 Bearer/Basic/Token 方案） */
const AUTH_HEADER_RE =
  /\b(authorization)\s*[:=]\s*(?:(?:bearer|basic|token)\s+)?[A-Za-z0-9._~+/=-]{4,}/gi
/** 裸 Bearer 令牌 */
const BEARER_RE = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi
/** 键值对：token=xxx、apiKey: "xxx" 等 */
const KV_RE =
  /\b(api[_-]?key|token|secret|password|passwd|cookie|credential|private[_-]?key|access[_-]?key|session[_-]?id)\b(\s*[:=]\s*)("[^"\n]{0,512}"|'[^'\n]{0,512}'|[^\s,;&"']{3,})/gi
/** 常见密钥前缀 */
const KEY_PREFIX_RE =
  /\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g
/** JWT */
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
/** 数据库/消息队列连接串：整段隐藏，避免带出账号口令与内网地址 */
const DSN_RE =
  /\b(postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|sqlserver):\/\/[^\s"'`]+/gi
/** 其他 URL 的 user:pass@ 段 */
const USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi
/** Windows 用户目录，隐去用户名 */
const WIN_USER_RE = /\b[A-Za-z]:\\Users\\[^\\\s"']+/g
/** 上游明细里可能回显的用户正文键 */
const JSON_CONTENT_RE =
  /(["'](?:content|messages|prompt|input|text|body|payload)["']\s*:\s*)"(?:[^"\\]|\\.){0,2000}"/gi

/**
 * 服务端脱敏：密钥、token、Authorization、连接串、私钥、用户目录与上游正文。
 * 规则命中后只留占位符，原始值不进入上下文。
 */
export function redactLogText(text: string, knownSecrets: readonly string[] = []): string {
  const out = text
    .replace(PRIVATE_KEY_RE, '[私钥已隐藏]')
    .replace(AUTH_HEADER_RE, '$1: ***')
    .replace(BEARER_RE, '$1 ***')
    .replace(KV_RE, '$1$2***')
    .replace(KEY_PREFIX_RE, REDACTED)
    .replace(JWT_RE, REDACTED)
    .replace(DSN_RE, '$1://***')
    .replace(USERINFO_RE, '$1***@')
    .replace(WIN_USER_RE, 'C:\\Users\\***')
    .replace(JSON_CONTENT_RE, '$1"***"')
  return redactKnownSecrets(out, knownSecrets)
}

/** 收集本工作区已配置的凭据原文，出现即整段替换 */
export function collectKnownSecrets(
  repos: Repositories,
  cipher: SecretCipher | undefined,
  workspaceId: string,
): string[] {
  if (!cipher) return []
  const found: string[] = []
  try {
    for (const server of repos.mcpServers.listByWorkspace(workspaceId, { includeArchived: true })) {
      for (const sealed of [server.envEncrypted, server.headersEncrypted]) {
        if (!sealed) continue
        try {
          for (const value of Object.values(unsealSecrets(cipher, sealed))) found.push(value)
        } catch {
          // 单条密文损坏不影响其他凭据收集
        }
      }
    }
    for (const safe of repos.modelConfigs.listByWorkspace(workspaceId, { includeArchived: true })) {
      const row = repos.modelConfigs.get(safe.id)
      if (!row?.apiKeyEncrypted) continue
      try {
        found.push(cipher.decrypt(row.apiKeyEncrypted))
      } catch {
        // 解密失败按未配置处理
      }
    }
    for (const safe of repos.embeddingConfigs.listByWorkspace(workspaceId)) {
      const row = repos.embeddingConfigs.get(safe.id)
      if (!row?.apiKeyEncrypted) continue
      try {
        found.push(cipher.decrypt(row.apiKeyEncrypted))
      } catch {
        // 同上
      }
    }
  } catch {
    // 凭据收集失败不阻断诊断本身
  }
  return [...new Set(found.filter((value) => value.length >= 4))]
}

/**
 * 错误指纹：抹掉 id、哈希、时间与数字，只留稳定的错误形状。
 * 用于高频错误统计与上报侧的同错误合并计数。
 */
export function fingerprintLogText(text: string): string {
  return text
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b[0-9a-f]{12,}\b/gi, '<hex>')
    .replace(/\b\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<time>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
}
