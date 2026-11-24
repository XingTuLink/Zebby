import { expect, test } from 'bun:test'
import {
  clientOpSchema,
  invokeRequestSchema,
  messageCreateSchema,
  messageDtoSchema,
  roomCreateSchema,
  roomPatchSchema,
  roomSettingsSchema,
  serverEventSchema,
  type MessageDto,
} from '../index.js'

test('roomCreate 补默认值且拒绝多余字段', () => {
  const room = roomCreateSchema.parse({ title: '  方案评审  ' })
  expect(room.mode).toBe('free')
  expect(room.personaIds).toEqual([])
  expect(room.title).toBe('方案评审')
  expect(roomCreateSchema.safeParse({ title: 'x', nope: 1 }).success).toBe(false)
  // 房间名可留空：缺省或空串都合法，进房后按首轮对话自动起名
  expect(roomCreateSchema.safeParse({ title: '' }).success).toBe(true)
  expect(roomCreateSchema.parse({}).title).toBe('')
})

test('roomCreate 会议房接受 seatRoles，未知席位/空 id 被拒', () => {
  const ok = roomCreateSchema.parse({
    title: '会议',
    mode: 'meeting',
    personaIds: ['p1', 'p2'],
    seatRoles: { facilitator: 'p1', clerk: 'p2', draftsperson: null },
  })
  expect(ok.seatRoles).toEqual({ facilitator: 'p1', clerk: 'p2', draftsperson: null })
  expect(
    roomCreateSchema.safeParse({
      title: 'x',
      mode: 'meeting',
      seatRoles: { kingmaker: 'p1' },
    }).success,
  ).toBe(false)
  expect(
    roomCreateSchema.safeParse({
      title: 'x',
      mode: 'meeting',
      seatRoles: { facilitator: '' },
    }).success,
  ).toBe(false)
})

test('roomPatch 只允许 open→closed，不接受 archived', () => {
  expect(roomPatchSchema.parse({ status: 'closed' }).status).toBe('closed')
  expect(roomPatchSchema.safeParse({ status: 'open' }).success).toBe(false)
  expect(roomPatchSchema.safeParse({ status: 'archived' }).success).toBe(false)
})

test('房间设置协作四字段：范围校验、未知枚举与旧设置兼容', () => {
  const ok = roomSettingsSchema.parse({
    parallelMax: 3,
    summaryPersonaId: 'p1',
    meetingStrategy: 'split',
    maxParallelCallOns: 4,
  })
  expect(ok).toMatchObject({
    parallelMax: 3,
    summaryPersonaId: 'p1',
    meetingStrategy: 'split',
    maxParallelCallOns: 4,
  })
  // 清空总结分身 = 关闭汇总
  expect(roomSettingsSchema.safeParse({ summaryPersonaId: null }).success).toBe(true)
  // 旧设置（不含新字段）照常解析
  expect(roomSettingsSchema.parse({ autoReply: 'parallel' }).autoReply).toBe('parallel')

  expect(roomSettingsSchema.safeParse({ parallelMax: 0 }).success).toBe(false)
  expect(roomSettingsSchema.safeParse({ parallelMax: 11 }).success).toBe(false)
  expect(roomSettingsSchema.safeParse({ meetingStrategy: 'nope' }).success).toBe(false)
  expect(roomSettingsSchema.safeParse({ maxParallelCallOns: 6 }).success).toBe(false)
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
    pinned: false,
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

test('引用双 kind：旧形状（无 kind）按人言引用兼容', () => {
  const legacy = messageDtoSchema.parse({
    ...fullMessage(),
    payload: { type: 'quote', text: '结论', refs: [{ messageId: 'm0', excerpt: '旧摘录' }] },
  })
  const ref = legacy.payload.type === 'quote' ? legacy.payload.refs[0] : undefined
  expect(ref).toMatchObject({ kind: 'human', messageId: 'm0', excerpt: '旧摘录' })
})

test('引用双 kind：资料引用形状可解析，未知 kind 被拒', () => {
  const kb = messageDtoSchema.parse({
    ...fullMessage(),
    payload: {
      type: 'quote',
      text: '见资料',
      refs: [{ kind: 'kb', fileId: 'f1', fileName: '架构说明.md', section: '第 2 节' }],
    },
  })
  const ref = kb.payload.type === 'quote' ? kb.payload.refs[0] : undefined
  expect(ref).toMatchObject({ kind: 'kb', fileName: '架构说明.md' })

  expect(
    messageDtoSchema.safeParse({
      ...fullMessage(),
      payload: { type: 'quote', text: 'x', refs: [{ kind: 'wat', id: 'z' }] },
    }).success,
  ).toBe(false)
})

test('真人入站引用只收 messageId 与 docId，excerpt/kind 一律拒绝', () => {
  expect(messageCreateSchema.safeParse({ text: 'x', refs: [{ messageId: 'm0' }] }).success).toBe(
    true,
  )
  expect(messageCreateSchema.safeParse({ text: 'x', refs: [{ docId: 'd1' }] }).success).toBe(true)
  expect(
    messageCreateSchema.safeParse({ text: 'x', refs: [{ kind: 'human', messageId: 'm0' }] })
      .success,
  ).toBe(false)
  expect(
    messageCreateSchema.safeParse({
      text: 'x',
      refs: [{ kind: 'kb', fileId: 'f1', fileName: 'f.md' }],
    }).success,
  ).toBe(false)
})
