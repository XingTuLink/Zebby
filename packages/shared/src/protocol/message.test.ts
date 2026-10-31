import { expect, test } from 'bun:test'
import {
  ARTIFACT_REFS_MAX,
  COMMENT_TEXT_MAX,
  commentCreateSchema,
  messagePayloadSchema,
  serverEventSchema,
} from '../index.js'

const ref = {
  name: 'report.md',
  path: 'output/report.md',
  mime: 'text/markdown',
  size: 900,
  kind: 'text' as const,
  source: 'tool' as const,
}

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

test('text/tool 载荷可携带产物，且受上限约束', () => {
  expect(
    messagePayloadSchema.safeParse({ type: 'text', text: '写好了', artifacts: [ref] }).success,
  ).toBe(true)
  expect(
    messagePayloadSchema.safeParse({
      type: 'tool',
      round: 1,
      invokeId: 'i1',
      parentMessageId: 'm1',
      calls: [],
      artifacts: [ref],
    }).success,
  ).toBe(true)

  const tooMany = Array.from({ length: ARTIFACT_REFS_MAX + 1 }, (_, i) => ({
    ...ref,
    name: `r${i}.md`,
    path: `output/r${i}.md`,
  }))
  expect(
    messagePayloadSchema.safeParse({ type: 'text', text: 'x', artifacts: tooMany }).success,
  ).toBe(false)
})

test('artifact 载荷只承载产物卡，可为旧客户端带一句兜底文案', () => {
  expect(messagePayloadSchema.safeParse({ type: 'artifact', artifacts: [ref] }).success).toBe(true)
  expect(
    messagePayloadSchema.safeParse({ type: 'artifact', artifacts: [ref], text: '已生成报告' })
      .success,
  ).toBe(true)
  expect(messagePayloadSchema.safeParse({ type: 'artifact', artifacts: [] }).success).toBe(false)
  expect(
    messagePayloadSchema.safeParse({ type: 'artifact', artifacts: [ref], extra: 1 }).success,
  ).toBe(false)
})

test('未知载荷类型只解析失败，不抛异常（旧客户端容错基础）', () => {
  const parseUnknown = () => messagePayloadSchema.safeParse({ type: 'video', url: 'x' })
  expect(parseUnknown).not.toThrow()
  expect(parseUnknown().success).toBe(false)
})

test('text 载荷支持 summaryOf 与 facilitation 标记，旧载荷仍可解析', () => {
  // 旧客户端只带 text 的载荷不受影响
  expect(messagePayloadSchema.safeParse({ type: 'text', text: '普通发言' }).success).toBe(true)
  // 总结帖：指向原帖，最多 10 条
  expect(
    messagePayloadSchema.safeParse({
      type: 'text',
      text: '总结',
      summaryOf: ['m1', 'm2'],
    }).success,
  ).toBe(true)
  expect(
    messagePayloadSchema.safeParse({
      type: 'text',
      text: '总结',
      summaryOf: Array.from({ length: 11 }, (_, i) => `m${i}`),
    }).success,
  ).toBe(false)
  // 纯调度记录：kind 只接受 facilitation
  expect(
    messagePayloadSchema.safeParse({ type: 'text', text: '甲、乙', kind: 'facilitation' }).success,
  ).toBe(true)
  expect(messagePayloadSchema.safeParse({ type: 'text', text: 'x', kind: 'nope' }).success).toBe(
    false,
  )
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
