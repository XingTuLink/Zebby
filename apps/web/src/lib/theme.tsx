import { useCallback, useEffect, useState } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'
const STORAGE_KEY = 'zebby.theme'

function readMode(): ThemeMode {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    // 忽略
  }
  return 'system'
}

function resolveDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function apply(mode: ThemeMode) {
  document.documentElement.classList.toggle('dark', resolveDark(mode))
}

export function useThemeMode() {
  const [mode, setMode] = useState<ThemeMode>(readMode)
  /** 当前实际是否暗色（mode=system 时跟随系统） */
  const [isDark, setIsDark] = useState(() => resolveDark(readMode()))

  useEffect(() => {
    apply(mode)
    setIsDark(resolveDark(mode))
    try {
      localStorage.setItem(STORAGE_KEY, mode)
    } catch {
      // 忽略
    }
    if (mode !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      apply('system')
      setIsDark(resolveDark('system'))
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [mode])

  const change = useCallback((next: ThemeMode) => setMode(next), [])
  return { mode, setMode: change, isDark }
}

/**
 * 只读取当前是否暗色，供第三方组件（如 CodeMirror）跟随主题。
 * 通过监听 <html class="dark"> 变化，避免依赖单一主题状态实例。
 */
export function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = useState(
    () => document.documentElement.classList.contains('dark'),
  )

  useEffect(() => {
    const sync = () => setIsDark(document.documentElement.classList.contains('dark'))
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  return isDark
}
