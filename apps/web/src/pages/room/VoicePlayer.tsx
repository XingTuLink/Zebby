import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Loader2, Pause, Play } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/**
 * 语音消息播放器。
 *
 * 不用原生 <audio controls>：它带着浏览器自己的白底控件、三连点菜单和
 * 系统级样式，在深色气泡里像一块贴错位置的补丁，也无法和设计 token 对齐。
 * 这里换成「播放钮 + 波形 + 时长」三段式，波形高度由地址哈希决定，
 * 同一条消息每次渲染形状一致，看起来才像真的音频。
 */

export interface VoicePlayerProps {
  src: string
  /** 有服务端时长时可直接给（毫秒），否则由音频元数据补齐 */
  durationMs?: number
}

const BAR_COUNT = 26

/** 用地址生成稳定的伪随机波形，避免每次渲染抖动 */
function waveformOf(seed: string): number[] {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const bars: number[] = []
  for (let i = 0; i < BAR_COUNT; i++) {
    hash ^= hash << 13
    hash ^= hash >>> 17
    hash ^= hash << 5
    const v = Math.abs(hash % 1000) / 1000
    // 高度落在 28%–100%，中间略高，读起来更像语音包络
    const envelope = 0.55 + 0.45 * Math.sin((Math.PI * (i + 0.5)) / BAR_COUNT)
    bars.push(0.28 + v * 0.42 + envelope * 0.3)
  }
  return bars
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00'
  const total = Math.round(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function VoicePlayer({ src, durationMs }: VoicePlayerProps) {
  const { t } = useTranslation()
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [starting, setStarting] = useState(false)
  const [duration, setDuration] = useState(durationMs ? durationMs / 1000 : 0)
  const [current, setCurrent] = useState(0)
  const [failed, setFailed] = useState(false)

  const bars = useMemo(() => waveformOf(src), [src])

  useEffect(() => {
    const audio = new Audio()
    audio.preload = 'metadata'
    audio.src = src
    audioRef.current = audio

    const onMeta = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration)
    }
    const onTime = () => setCurrent(audio.currentTime)
    const onEnd = () => {
      setPlaying(false)
      setCurrent(0)
    }
    const onError = () => {
      setFailed(true)
      setPlaying(false)
      setStarting(false)
    }
    audio.addEventListener('loadedmetadata', onMeta)
    audio.addEventListener('durationchange', onMeta)
    audio.addEventListener('timeupdate', onTime)
    audio.addEventListener('ended', onEnd)
    audio.addEventListener('error', onError)

    return () => {
      audio.pause()
      audio.removeEventListener('loadedmetadata', onMeta)
      audio.removeEventListener('durationchange', onMeta)
      audio.removeEventListener('timeupdate', onTime)
      audio.removeEventListener('ended', onEnd)
      audio.removeEventListener('error', onError)
      audioRef.current = null
    }
  }, [src])

  const progress = duration > 0 ? Math.min(1, current / duration) : 0

  async function toggle() {
    const audio = audioRef.current
    if (!audio || failed) return
    if (playing) {
      audio.pause()
      setPlaying(false)
      return
    }
    setStarting(true)
    try {
      // 已经播完时从头再播
      if (duration > 0 && current >= duration - 0.05) audio.currentTime = 0
      await audio.play()
      setPlaying(true)
    } catch {
      // 浏览器拦截自动播放或解码失败：保持暂停态，不做误导性提示
      setPlaying(false)
    } finally {
      setStarting(false)
    }
  }

  function seek(e: MouseEvent<HTMLDivElement>) {
    const audio = audioRef.current
    if (!audio || duration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    audio.currentTime = ratio * duration
    setCurrent(ratio * duration)
  }

  const active = playing || starting

  return (
    <div className="mt-2 flex max-w-[300px] items-center gap-2.5 rounded-pill border border-line bg-surface px-2 py-1.5">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={failed}
        aria-label={playing ? t('rooms.voicePause') : t('rooms.voicePlay')}
        className={
          'grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
          (failed
            ? 'bg-muted text-tertiary'
            : active
              ? 'bg-accent-hover text-on-accent'
              : 'bg-accent text-on-accent hover:bg-accent-hover')
        }
      >
        {starting ? (
          <Loader2 size={14} className="animate-spin" />
        ) : playing ? (
          <Pause size={14} strokeWidth={2.2} />
        ) : (
          <Play size={14} strokeWidth={2.2} className="translate-x-[1px]" />
        )}
      </button>

      <div
        onClick={seek}
        role="presentation"
        className="flex h-7 flex-1 cursor-pointer items-center gap-[3px]"
        title={t('rooms.voiceSeek')}
      >
        {bars.map((h, i) => {
          const filled = (i + 0.5) / BAR_COUNT <= progress
          return (
            <span
              key={i}
              className={
                'w-[2px] shrink-0 rounded-full transition-colors ' +
                (filled ? 'bg-accent' : 'bg-tertiary/40')
              }
              style={{ height: `${Math.round(h * 100)}%` }}
            />
          )
        })}
      </div>

      <span className="shrink-0 text-[11px] tabular-nums text-tertiary">
        {failed ? t('rooms.voiceUnplayable') : formatTime(playing ? current : duration)}
      </span>
    </div>
  )
}
