import type { IconType } from 'react-icons'
import {
  SiAlibabacloud,
  SiBaidu,
  SiBytedance,
  SiDeepseek,
  SiGooglegemini,
  SiHuggingface,
  SiMinimax,
  SiMistralai,
  SiMoonshotai,
  SiNvidia,
  SiOllama,
  SiOpenrouter,
} from 'react-icons/si'
import { RiGrokAiFill, RiOpenaiFill, RiZhipuAiFill } from 'react-icons/ri'
import { cn } from './ui.js'

/** 有官方品牌图形的供应商：真实 logo + 品牌底色 */
const BRANDS: Record<string, { Icon: IconType; bg: string; fg?: string }> = {
  openai: { Icon: RiOpenaiFill, bg: '#0d0d0d' },
  deepseek: { Icon: SiDeepseek, bg: '#4d6bfe' },
  dashscope: { Icon: SiAlibabacloud, bg: '#ff6a00' },
  moonshot: { Icon: SiMoonshotai, bg: '#111111' },
  zhipu: { Icon: RiZhipuAiFill, bg: '#3859ff' },
  volcengine: { Icon: SiBytedance, bg: '#1664ff' },
  ollama: { Icon: SiOllama, bg: '#111111' },
  gemini: { Icon: SiGooglegemini, bg: '#1a73e8' },
  openrouter: { Icon: SiOpenrouter, bg: '#111111' },
  mistral: { Icon: SiMistralai, bg: '#ff7000' },
  xai: { Icon: RiGrokAiFill, bg: '#111111' },
  nvidia: { Icon: SiNvidia, bg: '#76b900', fg: '#111111' },
  minimax: { Icon: SiMinimax, bg: '#e2162a' },
  baidu: { Icon: SiBaidu, bg: '#2932e1' },
  huggingface: { Icon: SiHuggingface, bg: '#ffd21e', fg: '#111111' },
}

const DEFAULT_MONO = { bg: '#6b7280', text: '+' }

/** 没有可用品牌图形的供应商：品牌色 + 短标识兜底 */
const MONOGRAMS: Record<string, { bg: string; text: string }> = {
  siliconflow: { bg: '#7c3aed', text: '硅' },
  groq: { bg: '#f55036', text: 'G' },
  together: { bg: '#0f6bff', text: 'T' },
  tencent: { bg: '#0052d9', text: 'T' },
  iflytek: { bg: '#0a6cff', text: '讯' },
  stepfun: { bg: '#1a1a1a', text: 'S' },
  lingyiwanwu: { bg: '#111827', text: '零' },
  baichuan: { bg: '#0f6cbd', text: '百' },
  custom: DEFAULT_MONO,
}

export function ProviderIcon({
  presetId,
  size = 18,
  className,
}: {
  presetId?: string | null
  size?: number
  className?: string
}) {
  const brand = presetId ? BRANDS[presetId] : undefined
  const mono = (presetId ? MONOGRAMS[presetId] : undefined) ?? DEFAULT_MONO
  const box = cn(
    'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[6px]',
    className,
  )

  if (brand) {
    const Icon = brand.Icon
    return (
      <span
        aria-hidden="true"
        className={box}
        style={{ width: size, height: size, background: brand.bg, color: brand.fg ?? '#ffffff' }}
      >
        <Icon size={Math.round(size * 0.62)} />
      </span>
    )
  }

  return (
    <span
      aria-hidden="true"
      className={cn(box, 'font-semibold leading-none')}
      style={{
        width: size,
        height: size,
        background: mono.bg,
        color: '#ffffff',
        fontSize: Math.max(8, Math.round(size * 0.42)),
      }}
    >
      {mono.text}
    </span>
  )
}
