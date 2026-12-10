import { describe, expect, test } from 'bun:test'
import { listModels } from '../src/index.js'

function stubFetch(body: unknown, status = 200, captured?: { url?: string; auth?: string }) {
  return (async (input: Request | string, init?: RequestInit) => {
    if (captured) {
      captured.url = typeof input === 'string' ? input : input.url
      const headers = new Headers(init?.headers)
      captured.auth = headers.get('authorization') ?? undefined
    }
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
}

describe('拉取模型清单', () => {
  test('OpenAI 兼容：解析 data[].id 并按名称去重排序', async () => {
    const captured: { url?: string; auth?: string } = {}
    const result = await listModels(
      {
        protocol: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1/',
        apiKey: 'sk-test',
      },
      {
        fetchImpl: stubFetch(
          { data: [{ id: 'b-model' }, { id: 'a-model' }, { id: 'a-model' }] },
          200,
          captured,
        ),
      },
    )
    expect(captured.url).toBe('https://api.example.com/v1/models')
    expect(captured.auth).toBe('Bearer sk-test')
    expect(result).toEqual({ ok: true, models: ['a-model', 'b-model'] })
  })

  test('Ollama：解析 models[].name', async () => {
    const result = await listModels(
      { protocol: 'ollama', baseUrl: 'http://localhost:11434' },
      { fetchImpl: stubFetch({ models: [{ name: 'qwen3' }, { name: 'llama3' }] }) },
    )
    expect(result.ok).toBe(true)
    expect(result.models).toEqual(['llama3', 'qwen3'])
  })

  test('不支持自动拉取的协议返回明确错误 key', async () => {
    const result = await listModels(
      { protocol: 'dashscope_ws', baseUrl: 'wss://example.com' },
      { fetchImpl: stubFetch({}) },
    )
    expect(result.ok).toBe(false)
    expect(result.errorKey).toBe('model.models_unsupported')
  })

  test('鉴权失败映射为 model.auth_failed', async () => {
    const result = await listModels(
      { protocol: 'openai_compatible', baseUrl: 'https://api.example.com/v1' },
      { fetchImpl: stubFetch({ error: 'unauthorized' }, 401) },
    )
    expect(result.ok).toBe(false)
    expect(result.errorKey).toBe('model.auth_failed')
  })
})
