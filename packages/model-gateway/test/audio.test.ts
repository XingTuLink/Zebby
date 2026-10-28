import { afterEach, describe, expect, test } from 'bun:test'
import { GatewayError, synthesize, transcribe } from '../src/index.js'

/** 每个用例起一个真实 HTTP 服务，验证 multipart 与二进制往返，而不是 mock fetch */
let server: ReturnType<typeof Bun.serve> | null = null

afterEach(() => {
  server?.stop(true)
  server = null
})

function serve(handler: (req: Request) => Response | Promise<Response>) {
  server = Bun.serve({ port: 0, fetch: handler })
  return `http://127.0.0.1:${server.port}`
}

const AUDIO = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02])

describe('transcribe：OpenAI 兼容 /audio/transcriptions', () => {
  test('multipart 携带 model 与文件，返回去空白的文本', async () => {
    let seenPath = ''
    let seenModel = ''
    let seenBytes = 0
    let seenAuth = ''
    const base = serve(async (req) => {
      seenPath = new URL(req.url).pathname
      seenAuth = req.headers.get('authorization') ?? ''
      const form = await req.formData()
      seenModel = String(form.get('model'))
      const file = form.get('file')
      if (file instanceof File) seenBytes = (await file.arrayBuffer()).byteLength
      return Response.json({ text: '  你好，我是泽比  ' })
    })

    const out = await transcribe(
      { baseUrl: base, modelName: 'whisper-1', apiKey: 'sk-test' },
      { bytes: AUDIO, filename: 'voice.webm', mime: 'audio/webm' },
    )
    expect(out.text).toBe('你好，我是泽比')
    expect(seenPath).toBe('/audio/transcriptions')
    expect(seenModel).toBe('whisper-1')
    expect(seenBytes).toBe(AUDIO.byteLength)
    expect(seenAuth).toBe('Bearer sk-test')
  })

  test('无密钥时不发送鉴权头', async () => {
    let auth: string | null = 'sentinel'
    const base = serve((req) => {
      auth = req.headers.get('authorization')
      return Response.json({ text: 'ok' })
    })
    await transcribe({ baseUrl: base, modelName: 'm' }, { bytes: AUDIO, filename: 'a.webm', mime: 'audio/webm' })
    expect(auth).toBeNull()
  })

  test('静音录音返回空文本属于合法结果', async () => {
    const base = serve(() => Response.json({ text: '' }))
    const out = await transcribe(
      { baseUrl: base, modelName: 'm' },
      { bytes: AUDIO, filename: 'a.webm', mime: 'audio/webm' },
    )
    expect(out.text).toBe('')
  })

  test('响应缺少 text 字段按坏响应处理', async () => {
    const base = serve(() => Response.json({ okay: true }))
    await expect(
      transcribe({ baseUrl: base, modelName: 'm' }, { bytes: AUDIO, filename: 'a.webm', mime: 'audio/webm' }),
    ).rejects.toBeInstanceOf(GatewayError)
  })

  test('401 归一化为 auth_failed，且不吞掉状态码', async () => {
    const base = serve(() => new Response('bad key', { status: 401 }))
    try {
      await transcribe({ baseUrl: base, modelName: 'm' }, { bytes: AUDIO, filename: 'a.webm', mime: 'audio/webm' })
      throw new Error('should throw')
    } catch (err) {
      expect(err).toBeInstanceOf(GatewayError)
      expect((err as GatewayError).errorKey).toBe('model.auth_failed')
      expect((err as GatewayError).status).toBe(401)
    }
  })

  test('超时归一化为 model.timeout', async () => {
    const base = serve(async () => {
      await new Promise((r) => setTimeout(r, 300))
      return Response.json({ text: 'late' })
    })
    await expect(
      transcribe(
        { baseUrl: base, modelName: 'm' },
        { bytes: AUDIO, filename: 'a.webm', mime: 'audio/webm' },
        { timeoutMs: 30 },
      ),
    ).rejects.toThrow(/timed out/)
  })
})

describe('synthesize：OpenAI 兼容 /audio/speech', () => {
  test('发送 model/input/voice/format，按格式返回 mime 与字节', async () => {
    let body: any = null
    const base = serve(async (req) => {
      body = await req.json()
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: { 'content-type': 'audio/mpeg' },
      })
    })

    const out = await synthesize(
      { baseUrl: base, modelName: 'tts-1', apiKey: 'k' },
      { text: '你好', voice: 'alloy', format: 'wav' },
    )
    expect(out.mime).toBe('audio/wav')
    expect(out.bytes.byteLength).toBe(4)
    expect(body).toMatchObject({ model: 'tts-1', input: '你好', voice: 'alloy', response_format: 'wav' })
  })

  test('空音频按坏响应处理', async () => {
    const base = serve(() => new Response(new Uint8Array(0)))
    await expect(
      synthesize({ baseUrl: base, modelName: 'm' }, { text: 'x', voice: 'alloy' }),
    ).rejects.toBeInstanceOf(GatewayError)
  })

  test('5xx 归一化为 upstream_error', async () => {
    const base = serve(() => new Response('boom', { status: 502 }))
    try {
      await synthesize({ baseUrl: base, modelName: 'm' }, { text: 'x', voice: 'alloy' })
      throw new Error('should throw')
    } catch (err) {
      expect((err as GatewayError).errorKey).toBe('model.upstream_error')
    }
  })
})
