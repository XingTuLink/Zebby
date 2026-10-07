import { expect, test } from 'bun:test'
import { PROTOCOL_VERSION, clientOpSchema, healthResponseSchema } from '../index.js'

test('health 响应通过 schema 校验', () => {
  const parsed = healthResponseSchema.parse({
    ok: true,
    service: 'zebby-server',
    protocolVersion: PROTOCOL_VERSION,
    ts: 1_760_000_000_000,
  })
  expect(parsed.ok).toBe(true)
})

test('clientOp 判别联合按 op 分发', () => {
  const abort = clientOpSchema.parse({ op: 'abort' })
  expect(abort.op).toBe('abort')
  expect(clientOpSchema.safeParse({ op: 'nope' }).success).toBe(false)
})
