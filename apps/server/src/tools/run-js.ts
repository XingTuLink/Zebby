import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { XLSX_MIME } from '@zebby/shared'
import type { Repositories, RoomDocRow, RoomRow } from '@zebby/db'
import { persistArtifact, resolveArtifactTarget } from '../domain/ai-write.js'
import { extractXlsxText, readXlsx } from '../domain/xlsx.js'
import {
  ARTIFACT_DIR,
  builtinError,
  type BuiltinToolContext,
  type BuiltinToolResult,
} from './common.js'

const DEFAULT_TIMEOUT_MS = 3000
const MAX_TIMEOUT_MS = 10_000
/** 代码与输入文件上限：避免把超大内容塞进沙箱 */
const CODE_MAX = 50_000
const INPUT_CHARS_MAX = 2 * 1024 * 1024
/** 单次最多写出的文件数、单个产物上限 */
const OUTPUT_MAX = 5
const OUTPUT_CHARS_MAX = 1024 * 1024
const LOG_CHARS_MAX = 4000

/** 脚本可写出的文本产物扩展名；表格必须走 sheet.write */
const OUTPUT_NAME_RE = /\.(?:txt|csv|json|md|html)$/i

interface WorkerOutput {
  name: string
  content: string
}

type WorkerReply =
  | { ok: true; logs: string[]; outputs: WorkerOutput[]; value: string | null }
  | { ok: false; error: 'runtime' | 'timeout'; message: string; logs?: string[] }

/**
 * 沙箱代码：独立 Worker 内用 node:vm 建上下文，只暴露 console 与三个文件 API。
 * 没有 fetch/process/require；字符串代码生成被禁用；同步死循环由 vm timeout 中止，
 * 整体不返回时由父线程强制 terminate。
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const vm = require('node:vm')
const data = workerData || {}
const files = data.files || {}
const logs = []
const outputs = []
function show(value) {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch (err) {
    return String(value)
  }
}
const limitedConsole = {}
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  limitedConsole[level] = function (...args) {
    if (logs.length < 200) logs.push(args.map(show).join(' '))
  }
}
const sandbox = {
  console: limitedConsole,
  listFiles: function () {
    return Object.keys(files)
  },
  readFile: function (name) {
    if (typeof name !== 'string' || !(name in files)) {
      throw new Error('文件未提供：' + String(name))
    }
    return files[name]
  },
  writeFile: function (name, content) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('文件名必须是非空字符串')
    if (outputs.length >= ${OUTPUT_MAX}) throw new Error('最多只能写出 ${OUTPUT_MAX} 个文件')
    outputs.push({ name: name, content: typeof content === 'string' ? content : show(content) })
  },
}
let value = null
try {
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  })
  // 包一层函数，允许脚本用 return 交出结果，同时避免顶层声明污染沙箱全局
  const source = '(function () {"use strict";\\n' + String(data.code) + '\\n})()'
  const out = vm.runInContext(source, context, {
    timeout: data.timeoutMs,
    filename: 'run.js',
  })
  if (out !== undefined) value = show(out)
  parentPort.postMessage({ ok: true, logs: logs, outputs: outputs, value: value })
} catch (err) {
  parentPort.postMessage({
    ok: false,
    error: 'runtime',
    message: String((err && err.message) || err),
    logs: logs,
  })
}
`

/** 在独立 Worker 中执行；超时由父线程强杀，避免不可中断的异步代码拖住进程 */
function executeInWorker(
  code: string,
  files: Record<string, string>,
  timeoutMs: number,
): Promise<WorkerReply> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (reply: WorkerReply): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(reply)
    }
    let worker: Worker
    try {
      worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { code, files, timeoutMs } })
    } catch (err) {
      finish({
        ok: false,
        error: 'runtime',
        message: err instanceof Error ? err.message : String(err),
      })
      return
    }
    timer = setTimeout(() => {
      void worker.terminate()
      finish({ ok: false, error: 'timeout', message: `执行超过 ${timeoutMs}ms，已终止` })
    }, timeoutMs + 500)
    worker.on('message', (reply: WorkerReply) => {
      finish(reply)
      void worker.terminate()
    })
    worker.on('error', (err) => {
      finish({ ok: false, error: 'runtime', message: err instanceof Error ? err.message : String(err) })
      void worker.terminate()
    })
    worker.on('exit', () => {
      finish({ ok: false, error: 'runtime', message: '执行进程提前退出' })
    })
  })
}

/** 工具读文件：xlsx 现抽取文本，其余用入库正文 */
async function fileText(repos: Repositories, doc: RoomDocRow): Promise<string> {
  if (doc.mime === XLSX_MIME) {
    const asset = doc.assetId ? repos.fileAssets.get(doc.assetId) : null
    if (!asset?.path) return doc.text
    return extractXlsxText(await readXlsx(readFileSync(asset.path)))
  }
  return doc.text
}

function findDoc(repos: Repositories, roomId: string, file: string): RoomDocRow | null {
  const docs = repos.roomDocs.listByRoom(roomId)
  const target = file.trim().toLowerCase()
  return (
    docs.find((doc) => doc.title.toLowerCase() === target) ??
    docs.find((doc) => doc.id === file) ??
    null
  )
}

/** 受限 JS 执行；写出的文本文件登记为工作区产物 */
export async function runJs(
  repos: Repositories,
  filesDir: string,
  context: BuiltinToolContext,
  args: Record<string, unknown>,
  onArtifact: () => void,
): Promise<BuiltinToolResult> {
  const code = typeof args.code === 'string' ? args.code : ''
  if (code.trim().length === 0) return builtinError('缺少参数 code（要执行的 JavaScript）')
  if (code.length > CODE_MAX) return builtinError(`代码超过 ${CODE_MAX} 字符上限`)

  const rawTimeout = args.timeoutMs
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout)
      ? Math.min(MAX_TIMEOUT_MS, Math.max(100, Math.trunc(rawTimeout)))
      : DEFAULT_TIMEOUT_MS

  // 只加载显式声明的文件，沙箱里没有任意文件系统入口
  const files: Record<string, string> = {}
  const requested = Array.isArray(args.files) ? args.files : []
  let totalChars = 0
  for (const entry of requested) {
    if (typeof entry !== 'string') continue
    const doc = findDoc(repos, context.room.id, entry)
    if (!doc) return builtinError(`找不到工作区文件「${entry}」`)
    const text = await fileText(repos, doc)
    totalChars += text.length
    if (totalChars > INPUT_CHARS_MAX) return builtinError('提供的文件总内容超过上限')
    files[doc.title] = text
  }

  const reply = await executeInWorker(code, files, timeoutMs)
  if (!reply.ok) {
    const logs = reply.logs && reply.logs.length > 0 ? `\n【console】\n${capLogs(reply.logs)}` : ''
    return { text: `（脚本执行失败：${reply.message}）${logs}`, isError: true }
  }

  const parts: string[] = [`执行完成（超时上限 ${timeoutMs}ms）。`]
  parts.push(reply.logs.length > 0 ? `【console】\n${capLogs(reply.logs)}` : '【console】（无输出）')
  if (reply.value !== null) parts.push(`【返回值】\n${reply.value.slice(0, 2000)}`)

  const written: string[] = []
  const rejected: string[] = []
  for (const output of reply.outputs) {
    const name = output.name.trim()
    if (!OUTPUT_NAME_RE.test(name) || !name || name.length > 80) {
      rejected.push(`${name || '(空文件名)'}：只允许写 txt/csv/json/md/html`)
      continue
    }
    if (output.content.length > OUTPUT_CHARS_MAX) {
      rejected.push(`${name}：内容超过 ${OUTPUT_CHARS_MAX} 字符上限`)
      continue
    }
    const bytes = Buffer.from(output.content, 'utf8')
    // 同名且内容一致视为重复写同一份产物；内容不同则自动加序号，不覆盖既有文件
    const target = resolveArtifactTarget(filesDir, context.room.id, ARTIFACT_DIR, name, bytes)
    if (!target.ok) {
      rejected.push(
        `${name}：${target.error === 'name_exhausted' ? '同名文件过多，请换一个文件名' : '文件名不合法'}`,
      )
      continue
    }
    const result = persistArtifact(repos, filesDir, context.room, {
      dir: ARTIFACT_DIR,
      file: target.file,
      text: output.content,
      uploaderId: context.personaId,
    })
    if (!result.ok) {
      rejected.push(`${name}：写入失败（${result.error}）`)
      continue
    }
    onArtifact()
    const suffix =
      target.reused
        ? '（内容未变，沿用已有文件）'
        : target.file !== name
          ? `（同名文件已存在，另存为 ${target.file}）`
          : ''
    written.push(`${target.file}（${bytes.length} 字节）${suffix}`)
  }

  if (written.length > 0) parts.push(`【写出文件】\n${written.map((item) => `- ${item}`).join('\n')}`)
  if (rejected.length > 0) parts.push(`【未写出】\n${rejected.map((item) => `- ${item}`).join('\n')}`)
  if (written.length === 0 && rejected.length === 0) parts.push('【写出文件】（无）')

  return { text: parts.join('\n'), isError: false }
}

function capLogs(logs: string[]): string {
  const joined = logs.join('\n')
  return joined.length > LOG_CHARS_MAX ? `${joined.slice(0, LOG_CHARS_MAX)}\n…（日志已截断）` : joined
}
