import { afterEach, describe, expect, test } from 'bun:test'
import {
  GatewayError,
  listSpeechAdapters,
  resolveDashscopeWsUrl,
  resolveSpeechAdapter,
  speak,
  transcribeAudio,
} from '../src/index.js'
import type { SpeechConnection } from '../src/index.js'

let server: ReturnType<typeof Bun.serve> | null = null

afterEach(() => {
  server?.stop(true)
  server = null
})

describe('注册表：协议 → 适配器', () => {
  test('内置三个适配器，覆盖语音的合成与识别', () => {
    const adapters = listSpeechAdapters()
    expect(adapters.map((a) => a.id).sort()).toEqual([
      'custom_http',
      'dashscope_ws',
      'openai_compatible',
    ])
    expect(adapters.find((a) => a.id === 'dashscope_ws')?.supports).toEqual(['tts'])
  })

  test('未知协议返回 null，调用时给出可读错误', () => {
    expect(resolveSpeechAdapter('nope')).toBeNull()
    const conn: SpeechConnection = {
      protocol: 'nope',
      baseUrl: 'http://127.0.0.1:1',
      modelName: 'x',
    }
    return expect(speak(conn, { text: 'a', voice: 'v' })).rejects.toThrow(/没有语音适配器/)
  })

  test('用不支持的能力调用会被拦住', async () => {
    const conn: SpeechConnection = {
      protocol: 'dashscope_ws',
      baseUrl: 'ws://127.0.0.1:1/api-ws/v1/inference',
      modelName: 'x',
    }
    await expect(
      transcribeAudio(conn, { bytes: new Uint8Array([1]), filename: 'a.wav', mime: 'audio/wav' }),
    ).rejects.toThrow(/不支持/)
  })
})

describe('千问 WS 地址规范化', () => {
  test('只给 https 主机时自动补成 wss 协议路径', () => {
    expect(resolveDashscopeWsUrl('https://token-plan.example.com')).toBe(
      'wss://token-plan.example.com/api-ws/v1/inference',
    )
  })

  test('完整 wss 地址原样保留', () => {
    const url = 'wss://token-plan.example.com/api-ws/v1/inference'
    expect(resolveDashscopeWsUrl(url)).toBe(url)
  })

  test('给了 http 且带路径时不重复拼接', () => {
    expect(resolveDashscopeWsUrl('https://h/api-ws/v1/inference')).toBe(
      'wss://h/api-ws/v1/inference',
    )
  })
})

describe('声明式模板：任意 HTTP 厂商无需改代码', () => {
  function serve(handler: (req: Request) => Response | Promise<Response>) {
    server = Bun.serve({ port: 0, fetch: handler })
    return `http://127.0.0.1:${server.port}`
  }

  const connWith = (baseUrl: string, template: unknown): SpeechConnection => ({
    protocol: 'custom_http',
    baseUrl,
    modelName: 'my-model',
    apiKey: 'sk-x',
    options: { template },
  })

  test('POST JSON → 二进制音频（$变量被替换、鉴权头带上）', async () => {
    let seenAuth = ''
    let seenBody: any = null
    const base = serve(async (req) => {
      seenAuth = req.headers.get('authorization') ?? ''
      seenBody = await req.json()
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } })
    })

    const out = await speak(
      connWith(base, {
        tts: {
          path: '/v1/audio/speech',
          headers: { authorization: 'Bearer $apiKey' },
          body: { model: '$model', input: '$text', voice: '$voice', format: '$format' },
          response: { kind: 'binary' },
        },
      }),
      { text: '你好', voice: 'alloy', format: 'wav' },
    )
    expect(out.bytes.byteLength).toBe(3)
    expect(out.mime).toBe('audio/wav')
    expect(seenAuth).toBe('Bearer sk-x')
    expect(seenBody).toMatchObject({ model: 'my-model', input: '你好', voice: 'alloy', format: 'wav' })
  })

  test('返回 URL 的厂商：自动再下载一次', async () => {
    const base = serve((req) => {
      const path = new URL(req.url).pathname
      if (path === '/gen') {
        return Response.json({ output: { audio: { url: `http://127.0.0.1:${server!.port}/file` } } })
      }
      return new Response(new Uint8Array([9, 8, 7, 6]), { headers: { 'content-type': 'audio/wav' } })
    })

    const out = await speak(
      connWith(base, {
        tts: {
          path: '/gen',
          body: { text: '$text' },
          response: { kind: 'json', path: 'output.audio.url', then: 'download' },
        },
      }),
      { text: 'hi', voice: 'v' },
    )
    expect(out.bytes.byteLength).toBe(4)
    expect(out.mime).toBe('audio/wav')
  })

  test('multipart 识别：字段与文件都能映射', async () => {
    let modelField = ''
    let fileSize = 0
    const base = serve(async (req) => {
      const form = await req.formData()
      modelField = String(form.get('model'))
      const file = form.get('audio')
      if (file instanceof File) fileSize = file.size
      return Response.json({ result: { text: '  转写完成  ' } })
    })

    const out = await transcribeAudio(
      connWith(base, {
        asr: {
          path: '/v1/audio/transcriptions',
          fileField: 'audio',
          fields: { model: '$model' },
          response: { kind: 'json', path: 'result.text' },
        },
      }),
      { bytes: new Uint8Array([1, 2, 3, 4, 5]), filename: 'v.webm', mime: 'audio/webm' },
    )
    expect(out.text).toBe('转写完成')
    expect(modelField).toBe('my-model')
    expect(fileSize).toBe(5)
  })

  test('缺少模板时报配置错误而不是崩溃', async () => {
    const conn: SpeechConnection = {
      protocol: 'custom_http',
      baseUrl: 'http://127.0.0.1:1',
      modelName: 'm',
      options: {},
    }
    await expect(speak(conn, { text: 'a', voice: 'v' })).rejects.toBeInstanceOf(GatewayError)
    await expect(speak(conn, { text: 'a', voice: 'v' })).rejects.toThrow(/template/)
  })

  test('响应路径写错时报坏响应并指出路径', async () => {
    const base = serve(() => Response.json({ ok: true }))
    await expect(
      speak(
        connWith(base, {
          tts: { path: '/gen', body: {}, response: { kind: 'json', path: 'audio.url' } },
        }),
        { text: 'a', voice: 'v' },
      ),
    ).rejects.toThrow(/audio\.url/)
  })
})

describe('千问 WebSocket 适配器', () => {
  test('按 run-task → 音频帧 → task-finished 协议拼出完整音频', async () => {
    const frames = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]
    let taskId = ''
    let voiceParam = ''

    server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req, { data: null })) return undefined as unknown as Response
        return new Response('no ws', { status: 400 })
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as {
            header: { action: string; task_id: string }
            payload?: { parameters?: { voice?: string } }
          }
          if (msg.header.action === 'run-task') {
            taskId = msg.header.task_id
            voiceParam = msg.payload?.parameters?.voice ?? ''
            ws.send(JSON.stringify({ header: { task_id: taskId, event: 'task-started' } }))
            return
          }
          if (msg.header.action === 'continue-task') {
            for (const frame of frames) ws.send(frame)
            return
          }
          if (msg.header.action === 'finish-task') {
            ws.send(
              JSON.stringify({
                header: { task_id: taskId, event: 'task-finished' },
                payload: { usage: { characters: 7 } },
              }),
            )
          }
        },
      },
    })

    const out = await speak(
      {
        protocol: 'dashscope_ws',
        baseUrl: `ws://127.0.0.1:${server.port}/api-ws/v1/inference`,
        modelName: 'qwen-audio-3.0-tts-plus',
        apiKey: 'sk-x',
        options: {},
      },
      { text: '你好', voice: 'longanlingxin', format: 'mp3' },
    )
    expect(Array.from(out.bytes)).toEqual([1, 2, 3, 4, 5])
    expect(out.mime).toBe('audio/mpeg')
    expect(out.usage?.characters).toBe(7)
    expect(voiceParam).toBe('longanlingxin')
  })

  test('服务端 task-failed 时抛出上游错误', async () => {
    server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req, { data: null })) return undefined as unknown as Response
        return new Response('no ws', { status: 400 })
      },
      websocket: {
        message(ws) {
          ws.send(
            JSON.stringify({
              header: { event: 'task-failed', error_message: 'quota exceeded' },
            }),
          )
        },
      },
    })

    await expect(
      speak(
        {
          protocol: 'dashscope_ws',
          baseUrl: `ws://127.0.0.1:${server.port}/api-ws/v1/inference`,
          modelName: 'm',
          apiKey: 'k',
        },
        { text: 'a', voice: 'v' },
      ),
    ).rejects.toThrow(/quota exceeded/)
  })
})

describe('模板进阶：JSON 体内联音频与 ffmpeg 转码', () => {
  function serve(handler: (req: Request) => Response | Promise<Response>) {
    server = Bun.serve({ port: 0, fetch: handler })
    return `http://127.0.0.1:${server.port}`
  }
  const connWith = (baseUrl: string, template: unknown): SpeechConnection => ({
    protocol: 'custom_http',
    baseUrl,
    modelName: 'my-model',
    apiKey: 'sk-x',
    options: { template },
  })

  test('JSON 模式：音频以 data URI 内联，文本从深层路径取出', async () => {
    let body: any = null
    const base = serve(async (req) => {
      body = await req.json()
      return Response.json({ sentence: { text: '  转写结果  ' } })
    })

    const out = await transcribeAudio(
      connWith(base, {
        asr: {
          path: '/gen',
          body: {
            model: '$model',
            input: {
              messages: [
                {
                  role: 'user',
                  content: [{ type: 'input_audio', input_audio: { data: '$audioDataUri' } }],
                },
              ],
            },
          },
          response: { kind: 'json', path: 'sentence.text' },
        },
      }),
      { bytes: new Uint8Array([1, 2, 3]), filename: 'v.webm', mime: 'audio/webm' },
    )

    expect(out.text).toBe('转写结果')
    expect(body.model).toBe('my-model')
    const data: string = body.input.messages[0].content[0].input_audio.data
    expect(data.startsWith('data:audio/webm;base64,')).toBe(true)
    expect(Array.from(Buffer.from(data.split(',')[1]!, 'base64'))).toEqual([1, 2, 3])
  })

  const hasFfmpeg = (() => {
    try {
      return Bun.spawnSync(['ffmpeg', '-version']).exitCode === 0
    } catch {
      return false
    }
  })()

  test.skipIf(!hasFfmpeg)('转码：wav 输入被转成 mp3 再内联，mime 与字节同步变化', async () => {
    let body: any = null
    const base = serve(async (req) => {
      body = await req.json()
      return Response.json({ text: 'ok' })
    })

    const { silentWav } = await import('../src/index.js')
    const out = await transcribeAudio(
      connWith(base, {
        asr: {
          path: '/gen',
          transcode: { format: 'mp3', sampleRate: 16000, channels: 1 },
          body: { model: '$model', audio: '$audioDataUri' },
          response: { kind: 'json', path: 'text' },
        },
      }),
      { bytes: silentWav(0.3), filename: 'v.wav', mime: 'audio/wav' },
    )

    expect(out.text).toBe('ok')
    const uri: string = body.audio
    expect(uri.startsWith('data:audio/mpeg;base64,')).toBe(true)
    const decoded = Buffer.from(uri.split(',')[1]!, 'base64')
    // mp3 帧同步或 ID3 标签
    expect(decoded[0] === 0xff || (decoded[0] === 0x49 && decoded[1] === 0x44)).toBe(true)
  })
})
describe('静音与真错误的区分', () => {
  function serve(handler: (req: Request) => Response | Promise<Response>) {
    server = Bun.serve({ port: 0, fetch: handler })
    return `http://127.0.0.1:${server.port}`
  }
  const connWith = (baseUrl: string, template: unknown): SpeechConnection => ({
    protocol: 'custom_http',
    baseUrl,
    modelName: 'm',
    apiKey: 'k',
    options: { template },
  })
  const req = { bytes: new Uint8Array([1, 2, 3]), filename: 'v.webm', mime: 'audio/webm' }

  test('emptyIfStatus 命中且响应体为空对象 → 按空文本返回，不报错', async () => {
    const base = serve(() => new Response('{}', { status: 400 }))
    const out = await transcribeAudio(
      connWith(base, {
        asr: {
          path: '/gen',
          body: { model: '$model' },
          emptyIfStatus: [400],
          response: { kind: 'json', path: 'sentence.text' },
        },
      }),
      req,
    )
    expect(out.text).toBe('')
  })

  test('同一状态码但带错误体时仍然抛出，不吞掉真故障', async () => {
    const base = serve(
      () => new Response('{"code":"InvalidParameter","message":"bad model"}', { status: 400 }),
    )
    await expect(
      transcribeAudio(
        connWith(base, {
          asr: {
            path: '/gen',
            body: { model: '$model' },
            emptyIfStatus: [400],
            response: { kind: 'json', path: 'sentence.text' },
          },
        }),
        req,
      ),
    ).rejects.toThrow(/HTTP 400/)
  })

  test('未配置 emptyIfStatus 时，4xx 依然报错', async () => {
    const base = serve(() => new Response('{}', { status: 400 }))
    await expect(
      transcribeAudio(
        connWith(base, {
          asr: { path: '/gen', body: { model: '$model' }, response: { kind: 'json', path: 'text' } },
        }),
        req,
      ),
    ).rejects.toThrow(/HTTP 400/)
  })
})