import { describe, expect, test } from 'bun:test'
import { GatewayError, generateImage, type FetchLike } from '../src/index.js'

/** 1x1 PNG：足够验证字节与 mime 嗅探 */
const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

const CONN = {
  protocol: 'openai_compatible',
  baseUrl: 'https://relay.example/compatible-mode/v1',
  modelName: 'qwen-image-3.0-pro',
  apiKey: 'test-key',
}

function imageResponse(): Response {
  return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
}

describe('生图：OpenAI 形状', () => {
  test('b64_json 直接返回字节', async () => {
    const b64 = Buffer.from(PNG_BYTES).toString('base64')
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ data: [{ b64_json: b64 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    const out = await generateImage(CONN, { prompt: '一只猫' }, { fetchImpl })
    expect(out.mime).toBe('image/png')
    expect(out.bytes.length).toBe(PNG_BYTES.length)
  })

  test('url 返回后再下载一次', async () => {
    const requested: string[] = []
    const fetchImpl: FetchLike = (input) => {
      const url = String(input)
      requested.push(url)
      if (url.includes('/images/generations')) {
        return Promise.resolve(
          new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/a.png' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }
      return Promise.resolve(imageResponse())
    }
    const out = await generateImage(CONN, { prompt: '一只猫' }, { fetchImpl })
    expect(requested).toEqual([
      'https://relay.example/compatible-mode/v1/images/generations',
      'https://cdn.example/a.png',
    ])
    expect(out.mime).toBe('image/png')
  })
})

describe('生图：DashScope 原生兜底', () => {
  test('兼容模式路径 400 url error 时改走原生生图端点', async () => {
    const requested: string[] = []
    let body = ''
    const fetchImpl: FetchLike = (input, init) => {
      const url = String(input)
      requested.push(url)
      if (url.includes('/images/generations')) {
        body = String(init?.body ?? '')
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { message: 'url error, please check url！', code: 'invalid_parameter_error' },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
        )
      }
      if (url.includes('/multimodal-generation/generation')) {
        body = String(init?.body ?? '')
        return Promise.resolve(
          new Response(
            JSON.stringify({
              output: {
                choices: [{ message: { content: [{ type: 'image', image: 'https://cdn.example/a.png' }] } }],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        )
      }
      return Promise.resolve(imageResponse())
    }

    const out = await generateImage(CONN, { prompt: '一只猫', size: '1024x1024' }, { fetchImpl })
    expect(out.mime).toBe('image/png')
    expect(out.bytes.length).toBe(PNG_BYTES.length)
    // 地址折回服务根，size 换成 DashScope 的 1024*1024
    expect(requested).toEqual([
      'https://relay.example/compatible-mode/v1/images/generations',
      'https://relay.example/api/v1/services/aigc/multimodal-generation/generation',
      'https://cdn.example/a.png',
    ])
    const nativeBody = JSON.parse(body) as {
      model: string
      input: { messages: Array<{ content: Array<{ text: string }> }> }
      parameters: { size: string }
    }
    expect(nativeBody.model).toBe('qwen-image-3.0-pro')
    expect(nativeBody.input.messages[0]?.content[0]?.text).toBe('一只猫')
    expect(nativeBody.parameters.size).toBe('1024*1024')
  })

  test('原生地址直接配 api/v1 时也能折回并出图', async () => {
    const requested: string[] = []
    const fetchImpl: FetchLike = (input) => {
      const url = String(input)
      requested.push(url)
      if (url.includes('/images/generations')) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: 'url error, please check url！' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }
      if (url.includes('/multimodal-generation/generation')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ output: { choices: [{ message: { content: [{ image: 'https://cdn.example/a.png' }] } }] } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        )
      }
      return Promise.resolve(imageResponse())
    }
    const out = await generateImage(
      { ...CONN, baseUrl: 'https://relay.example/api/v1' },
      { prompt: '一只猫' },
      { fetchImpl },
    )
    expect(out.mime).toBe('image/png')
    expect(requested[1]).toBe(
      'https://relay.example/api/v1/services/aigc/multimodal-generation/generation',
    )
  })

  test('原生端点也失败时抛回原生错误', async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { message: 'url error' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      )
    const err = await generateImage(CONN, { prompt: '一只猫' }, { fetchImpl }).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(GatewayError)
    expect((err as GatewayError).status).toBe(400)
  })
})

test('Ollama 配置不支持生图', async () => {
  const err = await generateImage({ ...CONN, protocol: 'ollama' }, { prompt: '一只猫' }).catch(
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(GatewayError)
  expect((err as GatewayError).errorKey).toBe('model.config_invalid')
})
