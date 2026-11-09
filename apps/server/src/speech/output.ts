import { CHAIN_SILENCE_VARIANTS } from '@zebby/prompts'
import type { ToolBlockExtraction } from '../mcp/tool-block.js'

/** 去掉模型常裹的代码围栏与首尾空白，得到待判定的裸输出 */
function unwrapFence(text: string): string {
  return text
    .trim()
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/\s*```$/, '')
    .trim()
}

/**
 * 判断模型输出是否为本轮静默标记。仅接受整段输出（去首尾空白与 ``` 包裹）
 * 与标记严格相等（大小写不敏感，兼容中文括号/中文词变体），正文中偶然出现不算。
 */
export function isChainSilence(text: string): boolean {
  const stripped = unwrapFence(text).toLowerCase()
  return CHAIN_SILENCE_VARIANTS.some((v) => v.toLowerCase() === stripped)
}

/**
 * 模型侧控制标记族：出现即从正文截断。
 * 只枚举已知通道名、闭口控制记号、XML 调用标签与方括号调用标记，
 * 避免用一条泛化的尖括号正则误伤正常文本。
 */
const CONTROL_MARKER_RE =
  /<\/?\|(?:DSML|channel|im_start|im_end|tool_call|tool|function|assistant|user|system)|<\/?\|[A-Za-z][A-Za-z0-9_.:-]{0,32}\|>|<\/?(?:function_call|tool_call)\s*>|\[\s*tool[ _-]?call\s*\]/i

/** 流式阶段可能只拼到一半的控制标记，先扣住不推 */
const PARTIAL_ANGLE_MARKER_RE = /^<\/?\|?[A-Za-z0-9_.:|-]{0,32}$/
const PARTIAL_BRACKET_MARKER_RE =
  /^\[\s*t(?:o(?:o(?:l)?)?)?(?:[ _-]?c(?:a(?:l(?:l)?)?)?)?\s*\]?$/i

/** 截掉正文里的控制标记；末尾未拼完的标记也一并截掉 */
export function cutControlMarkers(text: string): string {
  const idx = text.search(CONTROL_MARKER_RE)
  if (idx >= 0) return text.slice(0, idx)
  return text
}

/** 流式安全前缀：扣住末尾还没拼完的控制标记，避免先上墙再回退 */
export function trimPartialControlMarker(text: string): string {
  const lt = text.lastIndexOf('<')
  const br = text.lastIndexOf('[')
  const at = Math.max(lt, br)
  if (at < 0) return text
  const tail = text.slice(at)
  if (tail.length > 40) return text
  if (lt > br && PARTIAL_ANGLE_MARKER_RE.test(tail)) return text.slice(0, at)
  if (br > lt && PARTIAL_BRACKET_MARKER_RE.test(tail)) return text.slice(0, at)
  return text
}

/** 正文问句里「A（独立对标）」这类带标签的备选写法：标签 + 括号/冒号包裹的短释义 */
const LABELED_OPTION_RE =
  /([A-Da-d]|甲|乙|丙|丁|①|②|③|④)\s*[（(：:]\s*([^）)：:，,。；;！!？?\n]{2,40})\s*[）)】\]]?/g

/** 抽出一行里成对出现的带标签备项；不足两个或标签重复时视为主持人没给选项 */
function extractLabeledOptions(line: string): string[] {
  const found = new Map<string, string>()
  for (const m of line.matchAll(LABELED_OPTION_RE)) {
    const label = m[1]!.toUpperCase()
    const body = m[2]!.trim()
    if (body.length === 0 || found.has(label)) continue
    found.set(label, `${label} ${body}`)
  }
  return found.size >= 2 ? [...found.values()] : []
}

export interface HumanQuestion {
  /** 决策题正文：正文里最后一处面向真人或征求决定的问句 */
  question: string
  /** 问句里能识别出的带标签备项；识别不到时为空，前端只给自由输入框 */
  options: string[]
}

/**
 * 从主持人正文里提取面向真人的决策问句与备项。
 * 模型有时把决策题写在正文里而漏掉 ask_user 块，前端就收不到决策卡；
 * 讨论循环识别这种问句后按这里抽出的备项补发决策卡。
 */
export function extractHumanQuestion(text: string): HumanQuestion | null {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  // 只看最后一两句：问句通常收尾出现，前面的叙述不当作决策题
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i -= 1) {
    const line = lines[i]!
    if (!/[?？]/.test(line)) continue
    // 必须是在问真人（第二人称/称呼）或明确征求决定，避免把自问自答当决策题
    const addressesHuman = /你|您|各位|大家|房主|host/i.test(line)
    const asksDecision = /决定|选择|确认|批准|要不要|是否|怎么办|拍板|倾向/.test(line)
    if (!addressesHuman && !asksDecision) continue
    return { question: line.slice(0, 300), options: extractLabeledOptions(line) }
  }
  return null
}

/** 弱模型把整段 prompt/对话模板回显时的标志性英文串，出现即截断其后内容 */
const PROMPT_ECHO_RE =
  /we have conversation|chatgpt\s*\(|\bthe instruction\s*:|\buser\s*:|\bassistant\s*:/i

/** 是否含任何有意义的字符（文字/数字/emoji）；纯标点、括号、空白不算发言 */
const SUBSTANCE_RE = /[\p{L}\p{N}\p{Extended_Pictographic}]/u

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface SanitizePersonaOptions {
  /** 当前分身自己的名字（历史复读前缀一定包含它） */
  personaName: string
  /** 房间内全部可能出现在历史行里的说话人名字（真人席位 + 在席分身） */
  speakerNames: readonly string[]
}

export interface SanitizePersonaResult {
  text: string
  /** 出现过内部记号或剥掉过说话人前缀：疑似模型在抄写/续写聊天记录 */
  tainted: boolean
}

/**
 * 自由模式发言终态清洗。弱模型会把喂入的「名字：正文」历史当脚本续写，
 * 输出真人原话、给其他分身安排台词、夹带 [silence] 等内部记号，甚至泄漏
 * 厂商的 <|channel|> 分隔符或整段 prompt 模板。统一兜底：
 * 1. 控制标记族（<|channel|>、<|DSML|...、<function_call>、[TOOL_CALL] 等）出现即截断；
 * 2. prompt 回显标志串（We have conversation / user: / assistant: 等）出现即截断；
 * 3. 静默标记（任意变体）出现在正文中即截断（标记只能整段单独输出）；
 * 4. 循环剥离开头的 [id] 与任意房间成员「名字：」前缀；
 * 5. 正文中间再次出现「其他成员名字：」视为脚本续写，截断其后内容。
 * 命中上述情形置 tainted。
 */
export function sanitizePersonaOutput(
  raw: string,
  options: SanitizePersonaOptions,
): SanitizePersonaResult {
  let out = raw
  let tainted = false

  const cutAt = (re: RegExp): void => {
    const idx = out.search(re)
    if (idx >= 0) {
      out = out.slice(0, idx)
      tainted = true
    }
  }
  cutAt(CONTROL_MARKER_RE)
  cutAt(PROMPT_ECHO_RE)

  const variants = CHAIN_SILENCE_VARIANTS.map(escapeRegExp)
  const markerRe = new RegExp(variants.join('|'))
  const markerHit = markerRe.exec(out)
  if (markerHit && markerHit.index > 0) {
    out = out.slice(0, markerHit.index)
    tainted = true
  }

  const names = [options.personaName, ...options.speakerNames]
    .map((n) => n.trim())
    .filter((n) => n.length > 0)
    .filter((n, i, arr) => arr.indexOf(n) === i)
  const nameUnion = names.length > 0 ? names.map(escapeRegExp).join('|') : null
  // 句中说话人标签：前导空白 + 成员名 + 中英冒号（如「先别。 默默：好」）
  const inlineSpeakerRe = nameUnion
    ? new RegExp(`\\s+(?:${nameUnion})\\s*[：:]`, 'u')
    : null

  // 先剥尽开头的 [id] 与「名字：」前缀（可能多层），再判定句中是否还续着脚本
  for (let i = 0; i < 6; i++) {
    const before = out
    out = out.replace(/^\s*\[[\w-]{1,64}\]\s*/u, () => {
      tainted = true
      return ''
    })
    if (nameUnion) {
      out = out.replace(new RegExp(`^\\s*(?:${nameUnion})\\s*[：:]\\s*`, 'u'), () => {
        tainted = true
        return ''
      })
    }
    if (out === before) break
  }
  // 剥完后整段只剩某个在席成员名（含只写了它的前几个字就停笔）：模型在抄
  // 说话人标签、没有台词，不算发言
  const bare = out.trim()
  if (bare.length > 0 && names.some((n) => n.startsWith(bare))) {
    out = ''
    tainted = true
  }
  if (inlineSpeakerRe) {
    const hit = inlineSpeakerRe.exec(out)
    if (hit && hit.index > 0) {
      out = out.slice(0, hit.index)
      tainted = true
    }
  }

  return { text: out.trim(), tainted }
}

/** 清洗后的文本是否具备上墙的实质内容（至少一个文字/数字/emoji，纯标点不算） */
export function hasSpokenSubstance(text: string): boolean {
  return SUBSTANCE_RE.test(text)
}

/**
 * 截掉正文里的工具围栏（含正在逐字拼出的围栏开头）。
 * 流式阶段若把工具块原文推上墙，终审剥离后正文会变短，违反"只增不减"。
 */
export function cutToolFence(text: string): string {
  const full = /```[ \t]*zebby[-\u2010-\u2015\u2212\uFF0D]?tool/i
  const at = text.search(full)
  if (at >= 0) return text.slice(0, at)
  const partial =
    /```[ \t]*z?(?:e(?:b(?:b(?:y(?:[-\u2010-\u2015\u2212\uFF0D]?(?:t(?:o(?:o(?:l)?)?)?)?)?)?)?)?)?$/i
  const match = partial.exec(text)
  return match ? text.slice(0, match.index) : text
}

/**
 * 剥除模型复读的发言前缀：历史行形如「[消息ID] 名字：正文」（会议轨）或
 * 「名字：正文」（自由轨），弱模型常把同一前缀抄进自己的输出。
 * - 方括号内限字母/数字/下划线/短横的短 token，避免误删「[需求】…」这类正文；
 * - 名字前缀只匹配该分身自己的名字（正则转义），不替别人的引文动刀；
 * - 两类前缀各只剥离开头一处。
 */
export function stripRepeatedSpeakerPrefix(raw: string, personaName: string): string {
  let out = raw.replace(/^\s*\[[\w-]{1,64}\]\s*/u, '')
  const trimmedName = personaName.trim()
  if (trimmedName) {
    const escaped = trimmedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`^\\s*${escaped}\\s*[：:]\\s*`, 'u'), '')
  }
  return out
}

/** 一个都没执行的工具块 → 一句可见说明；没有失败原因时返回 null 保持静默 */
export function describeUnexecutedToolBlocks(ext: ToolBlockExtraction): string | null {
  const reasons: string[] = []
  if (ext.invalid > 0) reasons.push(`${ext.invalid} 个请求的参数或 JSON 不合规`)
  if (ext.stray > 0) reasons.push(`${ext.stray} 个请求块没有放在正文结尾`)
  if (ext.dropped > 0) reasons.push(`${ext.dropped} 个请求超过单轮上限`)
  if (ext.truncated > 0) reasons.push('1 个请求被单次输出上限截断')
  if (reasons.length === 0) return null
  return `（这次的工具调用没有被受理：${reasons.join('，')}，所以没有执行。请让我拆成更小的步骤重试。）`
}
