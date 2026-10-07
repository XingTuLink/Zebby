import { describe, expect, test, afterEach } from 'bun:test'
import {
  createProvider,
  estimateTokens,
  probeConnection,
} from '../src/index.js'
import {
  JSON_HEADERS,
  SSE_HEADERS,
  startFixture,
  type FixtureServer,
} from './fixtures.js'

let servers: FixtureServer[] = []
afterEach(() => {
  for (const s of servers) s.stop()
  servers = []
})

describe('token 粗估', () => {
  test('汉字按字、拉丁文按约 4 字符', () => {
    expect(estimateTokens('斑马')).toBe(2)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('Zebby 部署')).toBe(2 + Math.ceil(5 / 4))
    expect(estimateTokens('')).toBe(0)
  })
})

describe('工厂', () => {
  test('按协议产出对应 provider', () => {
    expect(createProvider({ protocol: 'ollama', baseUrl: 'http://x', modelName: 'm' }).id).toBe(
      'ollama',
    )
    expect(
      createProvider({ protocol: 'openai_compatible', baseUrl: 'http://x', modelName: 'm' }).id,
    ).toBe('openai-compatible')
  })
})

describe('连通性探测', () => {
  test('成功：1 token 试呼返回 ok 与延迟、usage', async () => {
    const fx = startFixture(() => {
      const body =
        `data: ${JSON.stringify({ choices: [{ delta: { content: '好' } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 1 } })}\n\n` +
        'data: [DONE]\n\n'
      return new Response(body, { headers: SSE_HEADERS })
    })
    servers.push(fx)

    const result = await probeConnection({
      protocol: 'openai_compatible',
      baseUrl: fx.url,
      modelName: 'm',
    })
    expect(result.ok).toBe(true)
    expect(result.latencyMs).toBeGreaterThanOrEqual(0)
    expect(result.tokensIn).toBe(4)
    expect(result.tokensOut).toBe(1)
    expect(result.estimated).toBe(false)
    expect(result.errorKey).toBeUndefined()
  })

  test('失败：401 返回 ok=false 与 errorKey，不抛异常', async () => {
    const fx = startFixture(
      () => new Response(JSON.stringify({ error: { message: 'bad key' } }), {
        status: 401,
        headers: JSON_HEADERS,
      }),
    )
    servers.push(fx)

    const result = await probeConnection({
      protocol: 'openai_compatible',
      baseUrl: fx.url,
      modelName: 'm',
      apiKey: 'sk-wrong',
    })
    expect(result.ok).toBe(false)
    expect(result.errorKey).toBe('model.auth_failed')
    expect(JSON.stringify(result)).not.toContain('sk-wrong')
  })
})
