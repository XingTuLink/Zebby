import { describe, expect, test } from 'bun:test'
import { embedOne, embedTexts, probeEmbedding, type FetchLike } from '../src/index.js'

function respondJson(payload: unknown, status = 200): FetchLike {
  return async () => new Response(JSON.stringify(payload), { status })
}

describe('向量化客户端 · OpenAI 兼容', () => {
  test('请求 /embeddings 并按 index 还原顺序', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: String(input), init })
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0, 1] },
            { index: 0, embedding: [1, 0] },
          ],
        }),
        { status: 200 },
      )
    }
    const result = await embedTexts(
      { protocol: 'openai_compatible', baseUrl: 'http://x/v1/', modelName: 'e5', apiKey: 'k' },
      ['甲', '乙'],
      { fetchImpl },
    )
    expect(result).toEqual({ vectors: [[1, 0], [0, 1]], dims: 2 })
    expect(calls[0]!.url).toBe('http://x/v1/embeddings')
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe('Bearer k')
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ model: 'e5', input: ['甲', '乙'] })
  })

  test('向量数量与入参不符时报 bad_response', async () => {
    await expect(
      embedTexts(
        { protocol: 'openai_compatible', baseUrl: 'http://x', modelName: 'e5' },
        ['甲', '乙'],
        { fetchImpl: respondJson({ data: [{ index: 0, embedding: [1, 0] }] }) },
      ),
    ).rejects.toMatchObject({ errorKey: 'model.bad_response' })
  })

  test('维度不一致时报 bad_response', async () => {
    await expect(
      embedTexts(
        { protocol: 'openai_compatible', baseUrl: 'http://x', modelName: 'e5' },
        ['甲', '乙'],
        {
          fetchImpl: respondJson({
            data: [
              { index: 0, embedding: [1, 0] },
              { index: 1, embedding: [1] },
            ],
          }),
        },
      ),
    ).rejects.toMatchObject({ errorKey: 'model.bad_response' })
  })
})

describe('向量化客户端 · Ollama', () => {
  test('请求 /api/embed 并读取 embeddings', async () => {
    let url = ''
    const fetchImpl: FetchLike = async (input) => {
      url = String(input)
      return new Response(JSON.stringify({ embeddings: [[0.5, 0.5]] }), { status: 200 })
    }
    const vector = await embedOne(
      { protocol: 'ollama', baseUrl: 'http://127.0.0.1:11434', modelName: 'bge-m3' },
      'ping',
      { fetchImpl },
    )
    expect(url).toBe('http://127.0.0.1:11434/api/embed')
    expect(vector).toEqual([0.5, 0.5])
  })

  test('空输入不发起请求', async () => {
    let called = false
    const fetchImpl: FetchLike = async () => {
      called = true
      return new Response('{}', { status: 200 })
    }
    const result = await embedTexts(
      { protocol: 'ollama', baseUrl: 'http://x', modelName: 'm' },
      [],
      { fetchImpl },
    )
    expect(result).toEqual({ vectors: [], dims: 0 })
    expect(called).toBe(false)
  })
})

describe('向量化探测', () => {
  test('成功返回 ok 与真实维度', async () => {
    const result = await probeEmbedding(
      { protocol: 'ollama', baseUrl: 'http://x', modelName: 'm' },
      { fetchImpl: respondJson({ embeddings: [[0, 1, 0]] }) },
    )
    expect(result.ok).toBe(true)
    expect(result.dims).toBe(3)
    expect(result.errorKey).toBeUndefined()
  })

  test('失败收敛成 errorKey，不抛出', async () => {
    const result = await probeEmbedding(
      { protocol: 'openai_compatible', baseUrl: 'http://x', modelName: 'm' },
      { fetchImpl: respondJson({ error: 'boom' }, 401) },
    )
    expect(result.ok).toBe(false)
    expect(result.errorKey).toBe('model.auth_failed')
  })
})
