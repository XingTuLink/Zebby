import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { zhCN } from './zh-CN.js'
import { enUS } from './en-US.js'

export const LANGS = ['zh-CN', 'en-US'] as const
export type Lang = (typeof LANGS)[number]
/** 语言选择器使用各自母语自称 */
export const LANG_LABELS: Record<Lang, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
}
const STORAGE_KEY = 'zebby.lang'

function detectLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'zh-CN' || saved === 'en-US') return saved
  } catch {
    // localStorage 不可用时回退到浏览器语言
  }
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}

void i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: zhCN },
    'en-US': { translation: enUS },
  },
  lng: detectLang(),
  fallbackLng: 'zh-CN',
  interpolation: { escapeValue: false },
})

i18n.on('languageChanged', (lng) => {
  document.documentElement.lang = lng
  try {
    localStorage.setItem(STORAGE_KEY, lng)
  } catch {
    // 忽略持久化失败
  }
})

document.documentElement.lang = i18n.language

export { i18n }
