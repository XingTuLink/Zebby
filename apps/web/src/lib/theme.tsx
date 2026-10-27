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
