import { useTranslation } from 'react-i18next'
import { Download } from 'lucide-react'
import { api } from '../lib/api.js'

/** 纪要 Markdown 下载：单一口径，正文始终附带花/茄趣味统计附录 */
export function MinutesExportLinks({ roomId, compact = false }: { roomId: string; compact?: boolean }) {
  const { t } = useTranslation()
  const cls = compact
    ? 'inline-flex items-center gap-1 rounded-pill border border-line px-2 py-0.5 text-[11px] text-secondary transition-colors hover:border-accent hover:text-accent'
    : 'inline-flex items-center gap-1.5 rounded-button border border-line px-2.5 py-1 text-xs text-secondary transition-colors hover:border-accent hover:text-accent'
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <a href={api.roomExportUrl(roomId, true)} download className={cls}>
        <Download size={compact ? 11 : 13} strokeWidth={1.6} />
        {t('rooms.exportMinutes')}
      </a>
    </div>
  )
}
