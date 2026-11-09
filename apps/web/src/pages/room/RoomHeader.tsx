import { Link } from 'react-router-dom'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  Building2,
  CircleStop,
  Download,
  FolderOpen,
  Hand,
  Lock,
  MoreHorizontal,
  Search,
  Users,
} from 'lucide-react'
import type { Persona, RoomMemberDto } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { api } from '../../lib/api.js'
import { downloadUrl } from '../../lib/download.js'
import { Badge, Button } from '../../components/ui.js'
import { cn } from '../../components/ui.js'
import type { PresenceMap, SeatRole } from './types.js'

export interface BudgetView {
  usedTokens: number
  limitTokens: number | null
  /** WS 触顶事件标记（比轮询更及时） */
  hit: boolean
  reason: 'tokens' | 'cost' | null
}

const SEAT_LABEL_KEY: Record<SeatRole, 'rooms.seatFacilitator' | 'rooms.seatClerk' | 'rooms.seatDraftsperson'> = {
  facilitator: 'rooms.seatFacilitator',
  clerk: 'rooms.seatClerk',
  draftsperson: 'rooms.seatDraftsperson',
}

export interface RoomHeaderProps {
  roomId: string
  title: string
  /** 归属部门名；全组织房间为固定文案；访客等无部门信息时为 null 不展示 */
  departmentLabel: string | null
  isClosed: boolean
  connected: boolean
  personaMembers: RoomMemberDto[]
  personaById: Map<string, Persona>
  presence: PresenceMap
  streamingCount: number
  budget?: BudgetView | null
  /** 访客身份：不可点名、不可导出、不可关房、不可管理邀请 */
  isGuest: boolean
  /** 房主身份：可关房 */
  isHost: boolean
  /** 房主或持 room.invite 权限点的账号可管理邀请链接 */
  canInvite: boolean
  /** 房主或持 room.export 权限点的账号可导出纪要（访客恒为 false） */
  canExport: boolean
  /** 房间是否已设入口口令；房主据此显示「设置/更换」文案 */
  passwordSet: boolean
  /** 右侧侧边栏是否已展开：true=合并进⋯菜单；false=平铺在顶栏 */
  rightRailOpen: boolean
  onManageInvite: () => void
  onInvokePersona: (personaId: string) => void
  onAbort: () => void
  onClose: () => void
  onManagePassword: () => void
  /** 打开房间内消息搜索 */
  onSearch: () => void
  /** 手机端⋯菜单里的「工作区」入口 */
  onOpenWorkspace: () => void
  /** 手机端⋯菜单里的「成员」入口 */
  onOpenMembers: () => void
  /** 工作区未读/文档数角标 */
  workspaceBadge?: number
  /** 导出失败等页面级错误交给房间统一提示 */
  onExportError?: (key: string) => void
}

/** 导出纪要：桌面壳走原生「另存为」，浏览器走 <a download>；失败交给页面提示 */
async function triggerExport(
  url: string,
  filename?: string,
  onError?: (key: string) => void,
) {
  try {
    await downloadUrl(url, filename)
  } catch (err) {
    console.error('[export] failed', err)
    onError?.('rooms.exportFailed')
  }
}

export function RoomHeader({
  roomId,
  title,
  departmentLabel,
  isClosed,
  connected,
  personaMembers,
  personaById,
  presence,
  streamingCount,
  budget,
  isGuest,
  isHost,
  canInvite,
  canExport,
  passwordSet,
  rightRailOpen,
  onManageInvite,
  onInvokePersona,
  onAbort,
  onClose,
  onManagePassword,
  onSearch,
  onOpenWorkspace,
  onOpenMembers,
  workspaceBadge,
  onExportError,
}: RoomHeaderProps) {
  const { t } = useTranslation()

  return (
    <header className="border-b border-line px-3 py-2.5 sm:px-6 sm:py-3.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 sm:flex-nowrap sm:gap-3">
        {/* 访客没有返回目标（房间列表对他不可见），不给一个点了没用的箭头 */}
        {isGuest ? null : (
          <Link
            to="/"
            className="shrink-0 rounded-button p-1.5 text-secondary transition-colors hover:bg-muted hover:text-content"
            aria-label={t('rooms.backToList')}
          >
            <ArrowLeft size={18} strokeWidth={1.5} />
          </Link>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[15px] sm:text-[16px]">{title}</h1>
            <span className="flex shrink-0 items-center gap-1.5">
              {isClosed ? (
                <Badge>{t('rooms.statusClosed')}</Badge>
              ) : (
                <Badge tone="success">{t('rooms.statusOpen')}</Badge>
              )}
              {departmentLabel ? (
                <Badge>
                  <span className="flex items-center gap-1">
                    <Building2 size={11} strokeWidth={1.5} />
                    {departmentLabel}
                  </span>
                </Badge>
              ) : null}
              {!connected ? <Badge tone="danger">{t('rooms.reconnecting')}</Badge> : null}
            </span>
          </div>
          {/* 顶部分身摘要：分身随时可被点名，一律算在线 */}
          {(() => {
            const totalPersonas = personaMembers.length
            return (
              <div className="mt-1 hidden items-center gap-1.5 text-[11px] text-tertiary lg:flex">
                <Users size={13} strokeWidth={1.5} />
                <span>
                  {totalPersonas}/{totalPersonas}{' '}
                  {t('rooms.personasOnline')}
                </span>
              </div>
            )
          })()}
          {budget && budget.limitTokens !== null ? (
            <BudgetBar used={budget.usedTokens} limit={budget.limitTokens} hit={budget.hit} reason={budget.reason} />
          ) : null}
        </div>
        {/* 手机端：只留 ⋯。搜索/导出/邀请/密码都属于桌面场景，顶栏只保留返回与房间状态 */}
        <div className="flex shrink-0 items-center justify-end gap-1.5 pb-0.5 lg:hidden">
          <MoreMenu
            roomId={roomId}
            title={title}
            mobile
            workspaceBadge={workspaceBadge}
            onOpenWorkspace={onOpenWorkspace}
            onOpenMembers={onOpenMembers}
            canExport={canExport}
            canInvite={canInvite}
            isHost={isHost}
            passwordSet={passwordSet}
            onSearch={onSearch}
            onManageInvite={onManageInvite}
            onManagePassword={onManagePassword}
            onExportError={onExportError}
          />
          {streamingCount > 0 ? (
            <Button variant="danger" onClick={onAbort} className="shrink-0">
              <CircleStop size={15} strokeWidth={1.5} />
              {t('rooms.abortAll')}
            </Button>
          ) : null}
        </div>
        {/* 桌面端：右栏收起时平铺，展开时收进 ⋯ */}
        <div className="hidden w-auto items-center gap-1.5 overflow-visible lg:flex">
          {rightRailOpen ? (
            <MoreMenu
              roomId={roomId}
              title={title}
              canExport={canExport}
              canInvite={canInvite}
              isHost={isHost}
              passwordSet={passwordSet}
              onSearch={onSearch}
              onManageInvite={onManageInvite}
              onManagePassword={onManagePassword}
              onExportError={onExportError}
            />
          ) : (
            <>
              <Button variant="ghost" onClick={onSearch} className="shrink-0">
                <Search size={15} strokeWidth={1.5} />
                {t('rooms.searchOpen')}
              </Button>
              {canExport ? (
                <Button
                  variant="ghost"
                  onClick={() => triggerExport(api.roomExportUrl(roomId, true), `${title || 'room'}-minutes.md`, onExportError)}
                  className="shrink-0"
                >
                  <Download size={15} strokeWidth={1.5} />
                  {t('rooms.exportMinutes')}
                </Button>
              ) : null}
              {canInvite ? (
                <Button variant="ghost" onClick={onManageInvite} className="shrink-0">
                  <Users size={15} strokeWidth={1.5} />
                  {t('invite.title')}
                </Button>
              ) : null}
              {isHost ? (
                <Button variant="ghost" onClick={onManagePassword} className="shrink-0">
                  <Lock size={15} strokeWidth={1.5} />
                  {passwordSet ? t('rooms.passwordChange') : t('rooms.passwordSet')}
                </Button>
              ) : null}
            </>
          )}
          {streamingCount > 0 ? (
            <Button variant="danger" onClick={onAbort} className="shrink-0">
              <CircleStop size={15} strokeWidth={1.5} />
              {t('rooms.abortAll')}
            </Button>
          ) : null}
          {!isClosed && isHost ? (
            <Button variant="ghost" onClick={onClose} className="shrink-0">
              {t('rooms.closeRoom')}
            </Button>
          ) : null}
        </div>
      </div>
    </header>
  )
}

/** ⋯ 更多菜单：搜索/导出/邀请/密码藏进下拉，不挤顶栏 */
function MoreMenu({
  roomId,
  title,
  mobile = false,
  workspaceBadge,
  onOpenWorkspace,
  onOpenMembers,
  canExport,
  canInvite,
  isHost,
  passwordSet,
  onSearch,
  onManageInvite,
  onManagePassword,
  onExportError,
}: {
  roomId: string
  title: string
  /** 手机端：把「工作区 / 成员」也放进来，底部不再占一整行 */
  mobile?: boolean
  workspaceBadge?: number
  onOpenWorkspace?: () => void
  onOpenMembers?: () => void
  canExport: boolean
  canInvite: boolean
  isHost: boolean
  passwordSet: boolean
  onSearch: () => void
  onManageInvite: () => void
  onManagePassword: () => void
  onExportError?: (key: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  const Item = ({
    icon: Icon,
    label,
    onClick,
    show,
    children,
  }: {
    icon: typeof Search
    label: string
    onClick?: () => void
    show?: boolean
    children?: React.ReactNode
  }) => {
    if (show === false) return null
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            onClick?.()
            setOpen(false)
          }}
          className="flex flex-1 items-center gap-2 rounded-button px-3 py-1.5 text-left text-xs text-secondary transition-colors hover:bg-muted hover:text-content"
        >
          <Icon size={14} strokeWidth={1.5} className="text-tertiary" />
          {label}
        </button>
        {children}
      </div>
    )
  }

  return (
    <div ref={ref} className="relative shrink-0">
      <Button
        variant="ghost"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <MoreHorizontal size={15} strokeWidth={1.5} />
      </Button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-1 flex w-44 flex-col gap-0.5 rounded-card border border-line bg-surface p-1 shadow-card"
        >
          {mobile ? (
            <>
              <Item
                icon={FolderOpen}
                label={
                  workspaceBadge && workspaceBadge > 0
                    ? `${t('rooms.workspace')} · ${workspaceBadge}`
                    : t('rooms.workspace')
                }
                onClick={onOpenWorkspace}
              />
              <Item icon={Users} label={t('rooms.members')} onClick={onOpenMembers} />
              <div className="my-0.5 border-t border-line" />
            </>
          ) : null}
          <Item icon={Search} label={t('rooms.searchOpen')} onClick={onSearch} />
          {canExport ? (
            <Item
              icon={Download}
              label={t('rooms.exportMinutes')}
              onClick={async () => {
                setOpen(false)
                await triggerExport(
                  api.roomExportUrl(roomId, true),
                  `${title || 'room'}-minutes.md`,
                  onExportError,
                )
              }}
            />
          ) : null}
          <Item
            icon={Users}
            label={t('invite.title')}
            onClick={onManageInvite}
            show={canInvite}
          />
          <Item
            icon={Lock}
            label={passwordSet ? t('rooms.passwordChange') : t('rooms.passwordSet')}
            onClick={onManagePassword}
            show={isHost}
          />
        </div>
      ) : null}
    </div>
  )
}

/** 预算用量细条：超限变红；限额为空时不渲染 */
function BudgetBar({
  used,
  limit,
  hit,
  reason,
}: {
  used: number
  limit: number
  hit: boolean
  reason: 'tokens' | 'cost' | null
}) {
  const { t } = useTranslation()
  const ratio = Math.min(1, used / limit)
  return (
    <div className="mt-1.5 flex max-w-md items-center gap-2 text-[10px]" title={t('rooms.budgetTitle')}>
      <div className="h-1 flex-1 overflow-hidden rounded-pill bg-muted">
        <div
          className={cn('h-full rounded-pill transition-all', hit ? 'bg-danger' : 'bg-accent')}
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
      </div>
      <span className={cn('shrink-0 tabular-nums', hit ? 'text-danger' : 'text-tertiary')}>
        {hit ? t('rooms.budgetHit', { reason: reason ? t(`rooms.budgetReason_${reason}`) : '' }) : t('rooms.budgetUsed', { used, limit })}
      </span>
    </div>
  )
}

/**
 * 串行接龙的"下一位正在输入"行：只代表当前这一位分身，
 * 正文气泡上墙后由时间线替换，链结束时服务端发 personaId=null 撤掉。
 */
export function ChainTypingRow({ name, avatarRef }: { name: string; avatarRef: string | null }) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center gap-2" aria-label={t('rooms.chainTyping', { name })}>
      <Avatar avatarRef={avatarRef} size={28} className="shrink-0 rounded-full" />
      <div className="flex items-center gap-1 rounded-card bg-bubble px-3 py-2.5">
        {[0, 150, 300].map((delay) => (
          <span
            key={delay}
            className="h-1.5 w-1.5 animate-bounce rounded-full bg-tertiary"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </div>
    </div>
  )
}

/** 发言/举手队列条：顺序对全员可见 */
export function QueueBar({
  speakNames,
  handEntries,
}: {
  speakNames: string[]
  handEntries: Array<{ id: string; name: string }>
}) {
  const { t } = useTranslation()
  if (speakNames.length === 0 && handEntries.length === 0) return null

  return (
    <div className="border-b border-line bg-muted/40 px-3 py-1.5 sm:px-6">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {speakNames.length > 0 ? (
          <span className="flex items-center gap-1.5 text-secondary">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            {t('rooms.speakingNow')}
            <span className="font-medium">{speakNames.join(t('common.nameSeparator'))}</span>
          </span>
        ) : null}
        {handEntries.length > 0 ? (
          <span className="flex items-center gap-1.5 text-tertiary">
            <Hand size={12} strokeWidth={1.6} />
            {t('rooms.handsRaised')}
            <span className="font-medium">
              {handEntries.map((h) => h.name).join(t('common.nameSeparator'))}
            </span>
          </span>
        ) : null}
      </div>
    </div>
  )
}
