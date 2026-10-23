import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'
import type { MessageDto } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { EmptyState, Input, Modal, Spinner } from '../../components/ui.js'
import { api } from '../../lib/api.js'

/** 输入停顿多久后才发起检索 */
const SEARCH_DEBOUNCE_MS = 300

export interface SearchPanelProps {
  roomId: string
  open: boolean
  onClose: () => void
  /** 发送者展示信息由房间页按成员/分身档案解析 */
  resolveSender: (message: MessageDto) => { name: string; avatarRef: string | null }
  /** 点击命中：房间页负责滚动/补上下文/高亮 */
  onJump: (message: MessageDto) => void
}

/** 房间内消息全文搜索：防抖检索、相关度排序、点击回时间线 */
export function SearchPanel({ roomId, open, onClose, resolveSender, onJump }: SearchPanelProps) {
  const { t, i18n } = useTranslation()
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [query])

  const searchQuery = useQuery({
    queryKey: ['message-search', roomId, debounced],
    queryFn: () => api.searchMessages(roomId, debounced),
    enabled: open && debounced.length > 0,
    staleTime: 30_000,
  })

  const timeLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }),
    [i18n.language],
  )

  const hits = searchQuery.data?.hits ?? []
  const pending = debounced.length > 0 && searchQuery.isFetching

  return (
    <Modal open={open} title={t('rooms.searchTitle')} onClose={onClose} wide>
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search
            size={15}
            strokeWidth={1.5}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tertiary"
          />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('rooms.searchPlaceholder')}
            className="pl-9"
            aria-label={t('rooms.searchTitle')}
          />
        </div>
        {debounced.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-tertiary">{t('rooms.searchHint')}</p>
        ) : searchQuery.isError ? (
          <p className="py-6 text-center text-[13px] text-danger">{t('rooms.searchFailed')}</p>
        ) : pending ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : hits.length === 0 ? (
          <EmptyState icon={<Search size={26} strokeWidth={1.25} />} text={t('rooms.searchEmpty')} />
        ) : (
          <ul className="flex flex-col gap-1">
            {hits.map(({ message, snippet }) => {
              const sender = resolveSender(message)
              return (
                <li key={message.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onJump(message)
                      onClose()
                    }}
                    className="w-full rounded-card px-2 py-2 text-left transition-colors duration-[180ms] hover:bg-muted"
                  >
                    <span className="flex items-center gap-2">
                      <Avatar avatarRef={sender.avatarRef} size={20} />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-content">
                        {sender.name}
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-tertiary">
                        {timeLabel.format(new Date(message.createdAt))}
                      </span>
                    </span>
                    <span className="mt-1 block break-words text-[13px] leading-snug text-secondary">
                      {snippet}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Modal>
  )
}
