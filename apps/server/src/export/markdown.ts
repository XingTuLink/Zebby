import type { DecisionRow, Repositories, RoomRow } from '@zebby/db'

/**
 * 会议纪要 Markdown 生成器（软件稿 7.10 / 业务稿纪要版式）。
 *
 * 硬规则：
 * - 不变量 5：只有已签字（signed）决议可进入"最终决议"区；
 *   draft/partial_consensus/consensus 一律呈现为草案，不得冠以最终结论。
 * - 趣味信号（花/茄）只能出现在显式请求的附录里，且带娱乐化声明，
 *   绝不进入正式结论区。
 */

export interface ExportOptions {
  /** 是否附带花/茄趣味统计附录（默认 false） */
  includeSignals?: boolean
  /** 导出时刻，测试可注入 */
  now?: Date
}

const STATUS_LABEL: Record<DecisionRow['status'], string> = {
  draft: '草案',
  partial_consensus: '部分共识（尚有异议）',
  consensus: '共识待签字',
  signed: '已签字',
}

function fmtTime(d: Date | null | undefined): string {
  if (!d) return '—'
  // 本地时区可读时间，分钟粒度
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function raiserName(
  repos: Repositories,
  roomId: string,
  kind: 'human' | 'persona',
  id: string,
): string {
  if (kind === 'persona') return repos.personas.get(id)?.name ?? id
  return repos.roomMembers.listByRoom(roomId).find((m) => m.userId === id)?.displayName ?? id
}

function renderDecision(
  repos: Repositories,
  roomId: string,
  d: DecisionRow,
  index: number,
): string {
  const lines: string[] = []
  lines.push(`### ${index}. ${STATUS_LABEL[d.status]}`)
  lines.push('')
  lines.push(d.body.trim())
  lines.push('')
  lines.push(`- 创建时间：${fmtTime(d.createdAt)}`)
  if (d.status === 'signed') {
    const signer = d.signedBy
      ? (repos.roomMembers.listByRoom(roomId).find((m) => m.userId === d.signedBy)?.displayName ??
        repos.personas.get(d.signedBy)?.name ??
        d.signedBy)
      : '—'
    lines.push(`- 签字人：${signer}`)
    lines.push(`- 签字时间：${fmtTime(d.signedAt)}`)
  }
  const objections = repos.decisions.listObjections(d.id)
  if (objections.length > 0) {
    lines.push('')
    lines.push('异议原文（逐条保留）：')
    for (const o of objections) {
      lines.push(
        `> ${raiserName(repos, roomId, o.raiserKind, o.raiserId)}（${fmtTime(o.createdAt)}）：${o.content.trim()}`,
      )
    }
  }
  lines.push('')
  return lines.join('\n')
}

/** 生成房间纪要 Markdown；不触碰任何密钥字段（DTO/行数据本身不含密钥） */
export function renderRoomMinutesMarkdown(
  repos: Repositories,
  room: RoomRow,
  opts: ExportOptions = {},
): string {
  const now = opts.now ?? new Date()
  // 仓储按创建倒序返回；纪要按时间正序呈现
  const decisions = [...repos.decisions.listByRoom(room.id)].reverse()
  const signed = decisions.filter((d) => d.status === 'signed' && !d.archived)
  const drafts = decisions.filter((d) => d.status !== 'signed' && !d.archived)

  const out: string[] = []
  out.push(`# ${room.title} · 会议纪要`)
  out.push('')
  out.push(`- 议题：${room.title}`)
  out.push(`- 会议模式：${room.mode === 'meeting' ? '会议模式' : '自由模式'}`)
  out.push(`- 导出时间：${fmtTime(now)}`)
  out.push('')

  out.push('## 一、最终决议（已签字）')
  out.push('')
  if (signed.length === 0) {
    out.push('（本房间尚无已签字决议。以下草案均不构成最终结论。）')
    out.push('')
  } else {
    signed.forEach((d, i) => out.push(renderDecision(repos, room.id, d, i + 1)))
  }

  out.push('## 二、草案与讨论中事项（未签字，不构成最终结论）')
  out.push('')
  if (drafts.length === 0) {
    out.push('（无）')
    out.push('')
  } else {
    out.push(
      '以下内容处于草案/异议窗口期，**未履行签字程序，不得作为最终决议引用或执行**。',
    )
    out.push('')
    drafts.forEach((d, i) => out.push(renderDecision(repos, room.id, d, i + 1)))
  }

  if (opts.includeSignals) {
    out.push('---')
    out.push('')
    out.push('## 附录：趣味信号统计（娱乐性质，与任何观点的正确性、可信度无关，不得因人废言）')
    out.push('')
    const personaIds = repos.roomMembers
      .listByRoom(room.id)
      .map((m) => m.personaId)
      .filter((id): id is string => Boolean(id))
    const totals = repos.signals.totalsForPersonas(personaIds)
    const ranked = personaIds
      .map((id) => ({
        name: repos.personas.get(id)?.name ?? id,
        t: totals[id] ?? { flowers: 0, tomatoes: 0 },
      }))
      .sort((a, b) => b.t.flowers + b.t.tomatoes - (a.t.flowers + a.t.tomatoes))
    if (ranked.length === 0 || ranked.every((r) => r.t.flowers === 0 && r.t.tomatoes === 0)) {
      out.push('（暂无花/番茄记录）')
    } else {
      for (const r of ranked) {
        out.push(`- ${r.name}：🌸 撒花 ${r.t.flowers} ｜ 🍅 番茄 ${r.t.tomatoes}`)
      }
    }
    out.push('')
  }

  return out.join('\n')
}
