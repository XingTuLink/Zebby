import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Button, Field, Input, Select, TextArea, Toggle } from './ui.js'

/**
 * 声明式模板编辑器。
 *
 * 直接让用户写 JSON 门槛太高，也看不出哪些字段是必需的。这里把
 * 「路径 / 鉴权 / 请求体模式 / 响应取值 / 转码 / 空结果状态码」做成表单，
 * 同时保留「高级 · 完整 JSON」折叠区：模板本身仍然是一段 JSON，
 * 表单只是它的一层可视化外壳，两边始终同步。
 */

type Json = Record<string, unknown>
type Section = Record<string, unknown>

export interface TemplateEditorProps {
  /** 模板 JSON 文本（capability.template 的序列化结果） */
  value: string
  onChange: (json: string) => void
  /** 当前配置的能力类型：决定编辑 tts 段还是 asr 段 */
  kind: 'tts' | 'asr'
}

/** 常见厂商的起步模板：选中后仍可继续改 */
function presets(kind: 'tts' | 'asr'): Array<{ id: string; label: string; spec: Json }> {
  const openaiTts: Json = {
    tts: {
      path: '/audio/speech',
      headers: { authorization: 'Bearer $apiKey' },
      body: { model: '$model', input: '$text', voice: '$voice' },
      response: { kind: 'binary' },
    },
  }
  const openaiAsr: Json = {
    asr: {
      path: '/audio/transcriptions',
      headers: { authorization: 'Bearer $apiKey' },
      fields: { model: '$model' },
      response: { kind: 'json', path: 'text' },
    },
  }
  const qwenAsr: Json = {
    asr: {
      path: '/api/v1/services/aigc/multimodal-generation/generation',
      headers: { authorization: 'Bearer $apiKey', 'X-DashScope-SSE': 'disable' },
      transcode: { format: 'mp3', sampleRate: 16000, channels: 1 },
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
        parameters: { format: 'mp3', sample_rate: '16000' },
      },
      emptyIfStatus: [400],
      response: { kind: 'json', path: 'sentence.text' },
    },
  }
  return kind === 'tts'
    ? [
        { id: 'openai-tts', label: 'OpenAI 兼容 TTS（二进制）', spec: openaiTts },
        { id: 'empty', label: '空白模板', spec: {} },
      ]
    : [
        { id: 'openai-asr', label: 'OpenAI 兼容 ASR（multipart）', spec: openaiAsr },
        { id: 'qwen-asr', label: '千问 ASR（内联 base64）', spec: qwenAsr },
        { id: 'empty', label: '空白模板', spec: {} },
      ]
}

export function TemplateEditor({ value, onChange, kind }: TemplateEditorProps) {
  const { t } = useTranslation()
  const [advanced, setAdvanced] = useState(false)

  const parsed = useMemo<
    { ok: true; spec: Json } | { ok: false; error: string }
  >(() => {
    if (!value.trim()) return { ok: true, spec: {} }
    try {
      const parsedValue = JSON.parse(value) as unknown
      if (!parsedValue || typeof parsedValue !== 'object' || Array.isArray(parsedValue)) {
        return { ok: false, error: t('tpl.errorNotObject') }
      }
      return { ok: true, spec: parsedValue as Json }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : t('tpl.errorInvalid') }
    }
  }, [value, t])

  const section: Section =
    parsed.ok && parsed.spec[kind] && typeof parsed.spec[kind] === 'object'
      ? (parsed.spec[kind] as Section)
      : {}

  /** 改一个字段：深拷贝后写回，保证 JSON 文本始终是唯一数据源 */
  function patch(mutate: (next: Section) => void) {
    if (!parsed.ok) return
    const next = JSON.parse(JSON.stringify(parsed.spec)) as Json
    if (!next[kind] || typeof next[kind] !== 'object') next[kind] = {}
    const target = next[kind] as Section
    mutate(target)
    onChange(JSON.stringify(next, null, 2))
  }

  function readString(key: string, fallback = ''): string {
    const v = section[key]
    return typeof v === 'string' ? v : fallback
  }

  const headers = (section.headers ?? {}) as Record<string, string>
  const authHeader = headers.authorization ?? ''
  const authMode = authHeader === 'Bearer $apiKey' ? 'bearer' : authHeader ? 'custom' : 'none'
  const transcode = section.transcode as
    | { format?: string; sampleRate?: number; channels?: number }
    | undefined
  const responseSpec = (section.response ?? {}) as {
    kind?: string
    path?: string
    then?: string
  }
  const emptyIfStatus = Array.isArray(section.emptyIfStatus)
    ? (section.emptyIfStatus as number[]).join(', ')
    : ''
  const requestMode = section.body ? 'json' : 'multipart'

  return (
    <div className="flex flex-col gap-3 rounded-card border border-line bg-muted/40 p-3">
      <div className="text-[12px] leading-relaxed text-secondary">{t('tpl.intro')}</div>

      <Field label={t('tpl.preset')} hint={t('tpl.presetHint')}>
        <Select
          value=""
          onChange={(e) => {
            const preset = presets(kind).find((p) => p.id === e.target.value)
            if (preset) onChange(JSON.stringify(preset.spec, null, 2))
          }}
        >
          <option value="">{t('tpl.presetPlaceholder')}</option>
          {presets(kind).map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
      </Field>

      {!parsed.ok ? (
        <div className="rounded-button bg-danger-soft px-3 py-2 text-[12px] text-danger">
          {t('tpl.errorPrefix')}
          {parsed.error}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('tpl.path')} htmlFor="tpl-path">
          <Input
            id="tpl-path"
            value={readString('path')}
            placeholder="/v1/audio/speech"
            onChange={(e) => patch((n) => (n.path = e.target.value))}
          />
        </Field>
        <Field label={t('tpl.method')} htmlFor="tpl-method">
          <Select
            id="tpl-method"
            value={readString('method', 'POST')}
            onChange={(e) => patch((n) => (n.method = e.target.value))}
          >
            <option value="POST">POST</option>
            <option value="GET">GET</option>
          </Select>
        </Field>
      </div>

      <Field label={t('tpl.auth')} hint={t('tpl.authHint')} htmlFor="tpl-auth">
        <Select
          id="tpl-auth"
          value={authMode}
          onChange={(e) =>
            patch((n) => {
              const next = { ...((n.headers as Record<string, string>) ?? {}) }
              if (e.target.value === 'bearer') next.authorization = 'Bearer $apiKey'
              else delete next.authorization
              if (Object.keys(next).length > 0) n.headers = next
              else delete n.headers
            })
          }
        >
          <option value="none">{t('tpl.authNone')}</option>
          <option value="bearer">{t('tpl.authBearer')}</option>
        </Select>
      </Field>

      {kind === 'asr' ? (
        <>
          <Field label={t('tpl.requestMode')} hint={t('tpl.requestModeHint')} htmlFor="tpl-mode">
            <Select
              id="tpl-mode"
              value={requestMode}
              onChange={(e) =>
                patch((n) => {
                  if (e.target.value === 'json') {
                    n.body = n.body ?? { model: '$model', audio: '$audioDataUri' }
                    delete n.fields
                  } else {
                    n.fields = n.fields ?? { model: '$model' }
                    delete n.body
                  }
                })
              }
            >
              <option value="multipart">{t('tpl.modeMultipart')}</option>
              <option value="json">{t('tpl.modeJson')}</option>
            </Select>
          </Field>

          <div className="flex items-center justify-between gap-3">
            <div className="text-[13px] text-content">{t('tpl.transcode')}</div>
            <Toggle
              checked={Boolean(transcode)}
              onChange={(on) =>
                patch((n) => {
                  if (on) n.transcode = { format: 'mp3', sampleRate: 16000, channels: 1 }
                  else delete n.transcode
                })
              }
              label={t('tpl.transcode')}
            />
          </div>
          {transcode ? (
            <div className="grid grid-cols-3 gap-3">
              <Field label={t('tpl.transcodeFormat')} htmlFor="tpl-fmt">
                <Select
                  id="tpl-fmt"
                  value={transcode.format ?? 'mp3'}
                  onChange={(e) =>
                    patch((n) => {
                      n.transcode = { ...(n.transcode as object), format: e.target.value }
                    })
                  }
                >
                  <option value="mp3">mp3</option>
                  <option value="wav">wav</option>
                </Select>
              </Field>
              <Field label={t('tpl.sampleRate')} htmlFor="tpl-rate">
                <Input
                  id="tpl-rate"
                  value={String(transcode.sampleRate ?? 16000)}
                  onChange={(e) =>
                    patch((n) => {
                      const rate = Number(e.target.value) || 16000
                      n.transcode = { ...(n.transcode as object), sampleRate: rate }
                    })
                  }
                />
              </Field>
              <Field label={t('tpl.channels')} htmlFor="tpl-ch">
                <Input
                  id="tpl-ch"
                  value={String(transcode.channels ?? 1)}
                  onChange={(e) =>
                    patch((n) => {
                      const ch = Number(e.target.value) || 1
                      n.transcode = { ...(n.transcode as object), channels: ch }
                    })
                  }
                />
              </Field>
            </div>
          ) : null}

          <Field label={t('tpl.emptyStatus')} hint={t('tpl.emptyStatusHint')} htmlFor="tpl-empty">
            <Input
              id="tpl-empty"
              value={emptyIfStatus}
              placeholder="400"
              onChange={(e) =>
                patch((n) => {
                  const nums = e.target.value
                    .split(',')
                    .map((s) => Number(s.trim()))
                    .filter((v) => Number.isInteger(v) && v >= 100 && v <= 599)
                  if (nums.length > 0) n.emptyIfStatus = nums
                  else delete n.emptyIfStatus
                })
              }
            />
          </Field>
        </>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('tpl.responseKind')} htmlFor="tpl-resp">
          <Select
            id="tpl-resp"
            value={responseSpec.kind ?? (kind === 'tts' ? 'binary' : 'json')}
            onChange={(e) =>
              patch((n) => {
                const next = { ...((n.response as object) ?? {}) } as Record<string, unknown>
                next.kind = e.target.value
                if (e.target.value === 'json' && typeof next.path !== 'string') {
                  next.path = kind === 'tts' ? 'output.audio.url' : 'text'
                }
                n.response = next
              })
            }
          >
            <option value="binary">{t('tpl.respBinary')}</option>
            <option value="json">{t('tpl.respJson')}</option>
          </Select>
        </Field>
        {responseSpec.kind !== 'binary' ? (
          <Field label={t('tpl.responsePath')} hint={t('tpl.responsePathHint')} htmlFor="tpl-rpath">
            <Input
              id="tpl-rpath"
              value={responseSpec.path ?? ''}
              placeholder={kind === 'tts' ? 'output.audio.url' : 'text'}
              onChange={(e) =>
                patch((n) => {
                  const next = { ...((n.response as object) ?? {}) } as Record<string, unknown>
                  next.kind = 'json'
                  next.path = e.target.value
                  n.response = next
                })
              }
            />
          </Field>
        ) : null}
      </div>

      <div>
        <button
          type="button"
          onClick={() => setAdvanced((v) => !v)}
          className="flex items-center gap-1 text-[12px] text-secondary transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {advanced ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {t('tpl.advanced')}
        </button>
        {advanced ? (
          <div className="mt-2">
            <TextArea
              rows={12}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              className="font-mono text-[12px]"
              aria-label={t('tpl.advanced')}
            />
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="text-[11px] text-tertiary">{t('tpl.advancedHint')}</span>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  try {
                    onChange(JSON.stringify(JSON.parse(value) as unknown, null, 2))
                  } catch {
                    // 语法错误时保持原样，用户继续修
                  }
                }}
              >
                {t('tpl.format')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
