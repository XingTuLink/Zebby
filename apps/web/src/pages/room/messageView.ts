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
  personaById: Map<string, { avatarRef: string | null }>,
  humanAvatar: string | null,
): string | null {
  if (m.senderKind === 'human') return humanAvatar
  if (m.personaId) return personaById.get(m.personaId)?.avatarRef ?? null
  return null
}
