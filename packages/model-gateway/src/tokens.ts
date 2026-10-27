import type { ChatMessage } from '@zebby/core'

/** 表意文字区间（扩展 A / 基本区 / 兼容区） */
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g

/**
 * 无 tokenizer 依赖的粗估：每个汉字约 1 token，
 * 其余可见字符按 4 字符 1 token 折算；仅用于厂商不回 usage 时兜底。
 */
export function estimateTokens(text: string): number {
  const hanChars = text.match(HAN)?.length ?? 0
  const otherChars = text.replace(HAN, ' ').replace(/\s+/g, '').length
  return hanChars + Math.ceil(otherChars / 4)
}

/** 单张图片的保守 token 估算（GPT-4o 按分辨率算 300-1500，取中值） */
const TOKENS_PER_IMAGE = 800

/** 估算整组消息的输入 token（含每条消息 4 token 的角色/分隔开销） */
export function estimateInputTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, m) => {
    let contentTokens: number
    if (typeof m.content === 'string') {
      contentTokens = estimateTokens(m.content)
    } else {
      contentTokens = m.content.reduce((s, part) => {
        if (part.type === 'text') return s + estimateTokens(part.text)
        if (part.type === 'image_url') return s + TOKENS_PER_IMAGE
        return s
      }, 0)
    }
    return sum + contentTokens + 4
  }, 0)
}
