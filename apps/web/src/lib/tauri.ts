/** 是否运行在 Tauri 桌面壳内（浏览器访问同一套前端时为 false） */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}
