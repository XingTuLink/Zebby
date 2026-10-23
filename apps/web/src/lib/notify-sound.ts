/**
 * 新消息提示音：预加载音效，首次用户交互时静音试播解锁，
 * 之后由消息事件触发播放；浏览器自动播放策略会拦截尚未交互过的播放。
 */
const SOUND_URL = '/sounds/blip3.wav'
/** 同一批消息（并行回答、连续上墙）只响一次 */
const MIN_INTERVAL_MS = 1200

let audio: HTMLAudioElement | null = null
let unlocked = false
let lastPlayedAt = 0

function getAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio(SOUND_URL)
    audio.preload = 'auto'
  }
  return audio
}

/** 在用户交互后调用：静音试播一次，取得播放许可 */
export function unlockNotificationSound() {
  if (unlocked) return
  unlocked = true
  const el = getAudio()
  el.muted = true
  void el
    .play()
    .then(() => {
      el.pause()
      el.currentTime = 0
    })
    .catch(() => {
      // 仍未获得许可：下次交互可再试
      unlocked = false
    })
    .finally(() => {
      el.muted = false
    })
}

/** 播放新消息提示音；短时间内的连续消息合并为一次 */
export function playNotificationSound() {
  const now = Date.now()
  if (now - lastPlayedAt < MIN_INTERVAL_MS) return
  lastPlayedAt = now
  const el = getAudio()
  el.currentTime = 0
  el.muted = false
  void el.play().catch(() => {
    // 未解锁或被策略拦截：静默忽略，不打断消息处理
  })
}
