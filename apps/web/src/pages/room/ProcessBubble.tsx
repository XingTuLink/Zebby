import type { MessageDto } from '@zebby/shared'
import { Avatar } from '../../components/Avatar.js'
import { ToolProcessSection } from './MessageBubble.js'

/** 没有可见正文的任务组：整组工具轮收进一张过程卡，避免散落成多个工具气泡 */
export function ProcessBubble({
  roomId,
  displayName,
  avatarRef,
  personaLabel,
  tools,
}: {
  roomId: string
  displayName: string
  avatarRef: string | null
  personaLabel: string
  tools: MessageDto[]
}) {
  return (
    <div className="flex min-w-0 flex-1 gap-2.5">
      <Avatar avatarRef={avatarRef} size={34} className="mt-0.5 shrink-0 self-start" />
      <div className="flex min-w-0 max-w-[92%] flex-col gap-1 sm:max-w-[78%]">
        <div className="flex items-center gap-1.5 text-xs text-tertiary">
          <span className="font-medium text-secondary">{displayName}</span>
          <span className="rounded-tag bg-accent-soft px-1.5 text-[10px] text-accent">
            {personaLabel}
          </span>
        </div>
        <div className="min-w-0 max-w-full">
          <ToolProcessSection roomId={roomId} parts={tools} />
        </div>
      </div>
    </div>
  )
}
