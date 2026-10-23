import type { MessageDto, RoomMemberDto } from '@zebby/shared'

/** 消息发送者显示名：真人取成员名，分身优先席位名后取分身名 */
export function resolveName(
  m: MessageDto,
  members: RoomMemberDto[],
  personaById: Map<string, { name: string }>,
): string {
  if (m.senderKind === 'human') {
    // 账号发言记 userId，临时访客发言记席位 id，二者都要能解析出显示名
    return members.find((x) => x.userId === m.senderId || x.id === m.senderId)?.displayName ?? ''
  }
  if (m.personaId) {
    return (
      members.find((x) => x.personaId === m.personaId)?.displayName ??
      personaById.get(m.personaId)?.name ??
      ''
    )
  }
  return ''
}

export function resolveAvatar(
  m: MessageDto,
  members: RoomMemberDto[],
  personaById: Map<string, { avatarRef: string | null }>,
  humanAvatar: string | null,
): string | null {
  if (m.senderKind === 'human') return humanAvatar
  if (m.personaId) {
    // 优先完整分身档案（账号会话能拉到），拿不到就从 snapshot members 里取席位头像（访客会话兜底）
    return (
      personaById.get(m.personaId)?.avatarRef ??
      members.find((x) => x.personaId === m.personaId)?.avatarRef ??
      null
    )
  }
  return null
}

/**
 * 消息是否为当前会话本人所发：账号会话比 user id，访客会话比在席席位 id；
 * 分身与其他真人的消息一律为否（他人消息靠左、本人消息靠右）。
 */
export function isOwnMessage(
  m: MessageDto,
  self: { userId?: string | null; memberId?: string | null },
): boolean {
  if (m.senderKind !== 'human') return false
  return m.senderId === self.userId || m.senderId === self.memberId
}
