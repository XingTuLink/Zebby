import { expect, test } from 'bun:test'
import {
  clientOpSchema,
  invokeRequestSchema,
  messageCreateSchema,
  messageDtoSchema,
  roomCreateSchema,
  roomPatchSchema,
  serverEventSchema,
  type MessageDto,
} from '../index.js'

test('roomCreate 补默认值且拒绝多余字段', () => {
  const room = roomCreateSchema.parse({ title: '  方案评审  ' })
  expect(room.mode).toBe('free')
  expect(room.personaIds).toEqual([])
  expect(room.title).toBe('方案评审')
  expect(roomCreateSchema.safeParse({ title: 'x', nope: 1 }).success).toBe(false)
  expect(roomCreateSchema.safeParse({ title: '' }).success).toBe(false)
})

test('roomPatch 只允许 open→closed，不接受 archived', () => {
  expect(roomPatchSchema.parse({ status: 'closed' }).status).toBe('closed')
  expect(roomPatchSchema.safeParse({ status: 'open' }).success).toBe(false)
  expect(roomPatchSchema.safeParse({ status: 'archived' }).success).toBe(false)
})

test('invoke 请求按 target 三态判别', () => {
  expect(invokeRequestSchema.parse({ target: 'all' }).target).toBe('all')
  const named = invokeRequestSchema.parse({ target: 'personas', personaIds: ['p1'] })
  expect(named.target).toBe('personas')
  expect(invokeRequestSchema.parse({ target: 'keyword', keyword: '@点点' }).target).toBe(
    'keyword',
  )
  expect(invokeRequestSchema.safeParse({ target: 'personas', personaIds: [] }).success).toBe(false)
  expect(invokeRequestSchema.safeParse({ target: 'who' }).success).toBe(false)
})

test('messageCreate 裁剪空白、限制长度与引用数量', () => {
  const m = messageCreateSchema.parse({ text: '  你好  ', mentionPersonaIds: ['p1'] })
  expect(m.text).toBe('你好')
  expect(messageCreateSchema.safeParse({ text: '   ' }).success).toBe(false)
  expect(messageCreateSchema.safeParse({ text: 'x'.repeat(20_001) }).success).toBe(false)
  expect(
    messageCreateSchema.safeParse({ text: 'x', refs: Array(21).fill({ messageId: 'm' }) })
      .success,
  ).toBe(false)
})

const fullMessage = (): MessageDto =>
  messageDtoSchema.parse({
    id: 'm1',
    roomId: 'r1',
    senderKind: 'persona',
    senderId: null,
    personaId: 'p1',
    type: 'quote',
    payload: { type: 'quote', text: '结论', refs: [{ messageId: 'm0', excerpt: '原文片段' }] },
    status: 'done',
    threadRootId: null,
    replyToId: null,
    tokensIn: 100,
    tokensOut: 20,
    cost: 0.01,
    costEstimated: false,
    modelConfigId: 'c1',
    createdAt: 1_760_000_000_000,
  })

test('messageDto 全字段通过、载荷判别生效', () => {
  const m = fullMessage()
  expect(m.type).toBe('quote')
  // 载荷判别联合为 strict：错配字段名必须被拒
  expect(messageDtoSchema.safeParse({ ...m, payload: { type: 'text', body: 'x' } }).success).toBe(
    false,
  )
  // quote 载荷缺 refs 必须被拒
  expect(
    messageDtoSchema.safeParse({ ...m, payload: { type: 'quote', text: 'x' } }).success,
  ).toBe(false)
})

test('WS 下行事件带单调 eventId，未知事件被拒', () => {
  const created = serverEventSchema.parse({
    eventId: 1,
    event: 'message.created',
    payload: { message: { ...fullMessage(), type: 'text', payload: { type: 'text', text: 'x' } } },
  })
  expect(created.event).toBe('message.created')

  const delta = serverEventSchema.parse({
    eventId: 2,
    event: 'message.delta',
    payload: { messageId: 'm1', textDelta: '好的' },
  })
  expect(delta.event).toBe('message.delta')

  expect(
    serverEventSchema.safeParse({ eventId: 3, event: 'nope', payload: {} }).success,
  ).toBe(false)
})

test('hello 可携带 lastEventId 用于断点续传', () => {
  const h = clientOpSchema.parse({ op: 'hello', clientTs: 1, lastEventId: 41 })
  expect(h.op === 'hello' && h.lastEventId).toBe(41)
  const h0 = clientOpSchema.parse({ op: 'hello', clientTs: 1 })
  expect(h0.op === 'hello' && h0.lastEventId).toBeUndefined()
})
