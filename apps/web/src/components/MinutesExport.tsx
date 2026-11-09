import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download } from 'lucide-react'
import { api } from '../lib/api.js'
import { downloadUrl } from '../lib/download.js'
import { isTauriRuntime } from '../lib/tauri.js'

/** 纪要 Markdown 下载：单一口径，正文始终附带花/茄趣味统计附录 */
export function MinutesExportLinks({ roomId, compact = false }: { roomId: string; compact?: boolean }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const cls = compact
    ? 'inline-flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:border-accent hover:text-accent'
    : 'inline-flex items-center gap-1.5 rounded-button border border-line px-2.5 py-1 text-xs text-secondary transition-colors hover:border-accent hover:text-accent'

  // 桌面壳：拦掉 <a download>，改走原生「另存为」；浏览器：保持原生的新标签下载
  const handleClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isTauriRuntime()) return
    e.preventDefault()
    setFailed(false)
    try {
      await downloadUrl(api.roomExportUrl(roomId, true))
    } catch (err) {
      console.error('[export] failed', err)
      setFailed(true)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <a href={api.roomExportUrl(roomId, true)} download onClick={handleClick} className={cls}>
        <Download size={compact ? 11 : 13} strokeWidth={1.6} />
        {t('rooms.exportMinutes')}
      </a>
      {failed ? <span className="text-[11px] text-danger">{t('rooms.exportFailed')}</span> : null}
    </div>
  )
}
