import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelConfigRow, Repositories } from '@zebby/db'
import type { SecretCipher } from '@zebby/model-gateway'
import { generateImage, generateVideo, GatewayError } from '@zebby/model-gateway'
import type { ArtifactRef } from '@zebby/shared'
import { builtinError, type BuiltinToolContext, type BuiltinToolResult } from './common.js'
import { ensureWorkspaceDirs, resolveRoomWorkspace, toDisplayPath } from './workspace.js'
import { sanitizeAiWriteSegment } from '../domain/ai-write.js'

/** 单次生成的媒体文件上限：视频通常几十 MB，给到 200 MB 兜底 */
const MEDIA_MAX_BYTES = 200 * 1024 * 1024
const PROMPT_MAX = 4_000
const NAME_MAX = 60

const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

const VIDEO_EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
}

export type MediaKind = 'image' | 'video'

interface MediaToolArgs {
  prompt: string
  size?: string
  seconds?: number
  name?: string
}

function parseArgs(raw: Record<string, unknown>): MediaToolArgs | string {
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
  if (!prompt) return '必须给出提示词 prompt'
  if (prompt.length > PROMPT_MAX) return `prompt 过长（上限 ${PROMPT_MAX} 字）`
  const size = typeof raw.size === 'string' && raw.size.trim() ? raw.size.trim() : undefined
  const seconds =
    typeof raw.seconds === 'number' && Number.isFinite(raw.seconds) && raw.seconds > 0
      ? Math.trunc(raw.seconds)
      : undefined
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined
  return { prompt, size, seconds, name }
}

/** 取该能力当前默认且启用的配置；没有时给出可执行的下一步 */
function requireDefaultConfig(
  repos: Repositories,
  roomId: string,
  workspaceId: string,
  kind: MediaKind,
  configAccess: boolean,
): ModelConfigRow | string {
  const row = repos.modelConfigs.getDefault(workspaceId, kind)
  if (row) return row
  const label = kind === 'image' ? '生图' : '生视频'
  const action = kind === 'image' ? 'image' : 'video'
  const tail = configAccess
    ? `可以让管理员在「模型配置」新建 ${action} 能力并设为默认，或调用 config.requestApproval（action=model.create）提议一条。`
    : '请让管理员在「模型配置」里新建该能力并设为默认。'
  return `未配置默认${label}模型（房间 ${roomId}）。${tail}`
}

function mediaFileName(parsed: MediaToolArgs, ext: string, fallback: string): string {
  const stem = parsed.name
    ? sanitizeAiWriteSegment(parsed.name, NAME_MAX)
    : sanitizeAiWriteSegment(parsed.prompt.split(/[。！？\n]/)[0] ?? '', NAME_MAX)
  const base = stem || fallback
  const stamp = Date.now().toString(36)
  return `${base}-${stamp}.${ext}`
}

/** 生图 / 生视频：调用默认模型，把结果落到房间工作区并挂产物卡 */
export async function mediaGenerate(
  repos: Repositories,
  filesDir: string,
  cipher: SecretCipher | undefined,
  context: BuiltinToolContext,
  kind: MediaKind,
  raw: Record<string, unknown>,
  onArtifact?: () => void,
): Promise<BuiltinToolResult> {
  const parsed = parseArgs(raw)
  if (typeof parsed === 'string') return builtinError(parsed)

  const config = requireDefaultConfig(
    repos,
    context.room.id,
    context.room.workspaceId,
    kind,
    context.configAccess === true,
  )
  if (typeof config === 'string') return builtinError(config)
  if (config.protocol === 'ollama') {
    return builtinError(`默认${kind === 'image' ? '生图' : '生视频'}模型是 Ollama，不支持该接口`)
  }
  let apiKey: string | null = null
  if (config.apiKeyEncrypted) {
    if (!cipher) return builtinError('服务端缺少密钥解密能力，无法调用该模型')
    try {
      apiKey = cipher.decrypt(config.apiKeyEncrypted)
    } catch {
      return builtinError('模型密钥无法解密，请管理员重新填写 API Key')
    }
  }

  const workspace = resolveRoomWorkspace(filesDir, context.room)
  if (!workspace.ok) return builtinError(workspace.error)
  if (workspace.workspace.policy === 'read-only') {
    return builtinError('房间工作区是只读模式，无法落盘生成的媒体')
  }

  try {
    const generated =
      kind === 'image'
        ? await generateImage(
            {
              protocol: config.protocol,
              baseUrl: config.baseUrl,
              modelName: config.modelName,
              apiKey,
            },
            { prompt: parsed.prompt, size: parsed.size },
            { signal: context.signal },
          )
        : await generateVideo(
            {
              protocol: config.protocol,
              baseUrl: config.baseUrl,
              modelName: config.modelName,
              apiKey,
            },
            {
              prompt: parsed.prompt,
              size: parsed.size,
              seconds: parsed.seconds,
              onProgress: (status) => context.onOutput?.('stdout', `视频任务：${status}\n`),
            },
            { signal: context.signal },
          )

    if (generated.bytes.length === 0) return builtinError('上游返回了空文件')
    if (generated.bytes.length > MEDIA_MAX_BYTES) {
      return builtinError(`生成结果过大（${Math.round(generated.bytes.length / 1024 / 1024)} MB）`)
    }

    const extMap = kind === 'image' ? IMAGE_EXT : VIDEO_EXT
    const ext = extMap[generated.mime] ?? (kind === 'image' ? 'png' : 'mp4')
    const file = mediaFileName(parsed, ext, kind === 'image' ? 'image' : 'video')
    ensureWorkspaceDirs(workspace.workspace)
    mkdirSync(workspace.workspace.artifactDir, { recursive: true })
    const abs = join(workspace.workspace.artifactDir, file)
    writeFileSync(abs, generated.bytes)
    onArtifact?.()

    const displayPath = toDisplayPath(workspace.workspace.root, abs)
    const artifact: ArtifactRef = {
      name: file,
      path: displayPath,
      mime: generated.mime,
      size: generated.bytes.length,
      kind: kind === 'image' ? 'image' : 'other',
      source: 'tool',
    }
    const label = kind === 'image' ? '图片' : '视频'
    return {
      text: `已生成${label}并保存到工作区：${displayPath}（模型 ${config.name} / ${config.modelName}）。产物卡已挂到本条消息。`,
      isError: false,
      artifacts: [artifact],
    }
  } catch (err) {
    if (err instanceof GatewayError) {
      // 有上游片段就带上；没有（网络/超时类）就带可读文案，别只给一个 errorKey
      const detail = err.upstreamDetail ? `：${err.upstreamDetail}` : `：${err.message}`
      return builtinError(`${kind === 'image' ? '生图' : '生视频'}失败（${err.errorKey}）${detail}`)
    }
    return builtinError(err instanceof Error ? err.message : String(err))
  }
}
