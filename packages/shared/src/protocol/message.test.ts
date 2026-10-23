import { expect, test } from 'bun:test'
import {
  COMMENT_TEXT_MAX,
  commentCreateSchema,
  messagePayloadSchema,
  serverEventSchema,
} from '../index.js'

test('comment 载荷必须带服务端补齐的作者名', () => {
  const ok = messagePayloadSchema.safeParse({
    type: 'comment',
    text: '这里可以补一句背景',
    authorName: '访客甲',
  })
  expect(ok.success).toBe(true)
  expect(
    messagePayloadSchema.safeParse({ type: 'comment', text: '缺作者名' }).success,
  ).toBe(false)
  expect(
    messagePayloadSchema.safeParse({ type: 'comment', text: 'x', authorName: 'a', extra: 1 })
      .success,
  ).toBe(false)
})

test('commentCreate 只收正文，空串/纯空白与超长均被拒', () => {
  expect(commentCreateSchema.parse({ text: '  旁注  ' }).text).toBe('旁注')
  expect(commentCreateSchema.safeParse({ text: '   ' }).success).toBe(false)
  expect(commentCreateSchema.safeParse({ text: 'x'.repeat(COMMENT_TEXT_MAX + 1) }).success).toBe(
    false,
  )
  expect(commentCreateSchema.safeParse({ text: 'x', authorName: '冒名' }).success).toBe(false)
})

test('comment.created 事件可被判别联合解析', () => {
  const parsed = serverEventSchema.safeParse({
    event: 'comment.created',
    eventId: 7,
    payload: {
      comment: {
        id: 'm1',
        roomId: 'r1',
        senderKind: 'human',
        senderId: 'u1',
        personaId: null,
        type: 'comment',
        payload: { type: 'comment', text: '旁注', authorName: '甲' },
        status: 'done',
        pinned: false,
        threadRootId: null,
        replyToId: null,
        tokensIn: 0,
        tokensOut: 0,
        cost: 0,
        costEstimated: false,
        modelConfigId: null,
        createdAt: 1,
      },
    },
  })
  expect(parsed.success).toBe(true)
})
