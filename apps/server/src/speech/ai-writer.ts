import type { ChatMessage } from '@zebby/core'
import type { ModelConfigRow, PersonaRow, Repositories, RoomRow } from '@zebby/db'
import { createProvider, type FetchLike, type SecretCipher } from '@zebby/model-gateway'
import { buildPersonaContext } from './context.js'
import { extractTrailingFunctionBlocks } from './function-blocks.js'
import type { EmbeddingService } from '../domain/embedding.js'

/** 写作席位优先级：起草人 > 书记 > 主持人 */
const WRITER_ROLES = ['draftsperson', 'clerk', 'facilitator'] as const
export type WriterRole = (typeof WRITER_ROLES)[number]

/** 单次写作的上游等待上限，超时按失败返回，不阻塞请求 */
const WRITE_TIMEOUT_MS = 120_000

/** 正文长度上限与协议 AI_WRITE_CONTENT_MAX 对齐，超出直接截断 */
const CONTENT_MAX_CHARS = 100_000

export interface AiWriterPick {
  persona: PersonaRow
  config: ModelConfigRow
  seatRole: WriterRole
}

export interface AiWriteDraft {
  content: string
  title: string
}

/** 写作指令：只产出文档正文，不许回显职能围栏或复述要求 */
function writeDirective(instruction: string, title?: string): string {
  return [
    title ? `文档标题：${title}` : '',
    `本轮任务：${instruction}`,
    '请直接输出最终的 Markdown 文档正文。',
    '不要复述任务要求，不要输出职能围栏块，不要声称文件已经保存。',
    '若缺少信息就基于现有讨论合理组织，不要编造不存在的事实与数据。',
    '正文第一行使用一级标题概括文档主题。',
  ]
    .filter((line) => line.length > 0)
    .join('\n')
}

/** 从正文里提取标题：显式标题 > 首个一级标题 > 首个非空行 */
function deriveTitle(content: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim()
  const heading = /^#\s+(.+)$/m.exec(content)
  if (heading) return heading[1]!.trim()
  const firstLine = content
    .split('\n')
    .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
    .find((line) => line.length > 0)
  return firstLine ? firstLine.slice(0, 60) : '未命名文档'
}

/** 真人指令写作：挑选写作席位模型，按分身上下文生成 Markdown 正文 */
export class AiWriteService {
  constructor(
    private readonly repos: Repositories,
    private readonly cipher: SecretCipher,
    private readonly fetchImpl?: FetchLike,
    /** 向量检索：写作前预计算查询向量；未配置时为空，检索退回关键词 */
    private readonly embedding?: EmbeddingService,
    /** 房间文档落盘根目录：提供时写作上下文会物化技能包 */
    private readonly filesDir?: string,
  ) {}

  /** 按优先级找在席且配置可用的写作分身；三位职能都不在席时不可写作 */
  pick(room: RoomRow): AiWriterPick | null {
    const seats = this.repos.roomMembers.listByRoom(room.id)
    for (const role of WRITER_ROLES) {
      const seat = seats.find(
        (m) => m.memberKind === 'persona' && m.personaId !== null && m.seatRole === role,
      )
      if (!seat || !seat.personaId) continue
      const persona = this.repos.personas.get(seat.personaId)
      if (!persona || persona.archivedAt) continue
      if (!persona.modelConfigId) continue
      const config = this.repos.modelConfigs.get(persona.modelConfigId)
      if (!config || !config.enabled) continue
      return { persona, config, seatRole: role }
    }
    return null
  }

  /** 生成正文；上游失败、超时或空正文都返回 null，由路由统一报 503 */
  async generate(room: RoomRow, instruction: string, title?: string): Promise<AiWriteDraft | null> {
    const picked = this.pick(room)
    if (!picked) return null
    const { persona, config } = picked

    let apiKey: string | null = null
    if (config.apiKeyEncrypted) {
      try {
        apiKey = this.cipher.decrypt(config.apiKeyEncrypted)
      } catch {
        return null
      }
    }

    const provider = createProvider(
      {
        protocol: config.protocol,
        baseUrl: config.baseUrl,
        modelName: config.modelName,
        numCtx: config.numCtx,
        ...(apiKey ? { apiKey } : {}),
      },
      this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    )

    const triggerTs = Date.now()
    const retrievalVector = (await this.embedding?.queryForRoom(room, triggerTs)) ?? null
    const context: ChatMessage[] = buildPersonaContext(this.repos, room, persona, triggerTs, {
      retrievalVector,
      filesDir: this.filesDir,
    })
    const messages: ChatMessage[] = [
      ...context,
      { role: 'user', content: writeDirective(instruction, title) },
    ]

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS)
    let raw = ''
    try {
      for await (const ev of provider.streamChat(
        { model: config.modelName, messages },
        controller.signal,
      )) {
        if (ev.type === 'chunk') {
          raw += ev.text
          if (raw.length > CONTENT_MAX_CHARS) break
        } else if (ev.type === 'error') {
          return null
        }
      }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }

    // 模型可能误带职能围栏：写作场景只保留正文，不执行任何块
    const { text } = extractTrailingFunctionBlocks(raw)
    const content = text.trim()
    if (!content) return null
    return { content, title: deriveTitle(content, title) }
  }
}
