/**
 * 桌面壳 sidecar 构建：
 *   bun run scripts/build-sidecar.ts
 * 把服务端编译成单文件可执行，按 Tauri externalBin 约定命名（带目标三元组后缀），
 * 放到 apps/desktop/src-tauri/binaries/，供壳以 sidecar 方式拉起。
 * 目标三元组默认取 rustc 的 host，可用 --target 显式覆盖。
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** 目标三元组 → Bun 编译目标与可执行后缀 */
const TARGETS = {
  'x86_64-pc-windows-msvc': { bun: 'bun-windows-x64', ext: '.exe' },
  'aarch64-pc-windows-msvc': { bun: 'bun-windows-x64', ext: '.exe' },
  'x86_64-unknown-linux-gnu': { bun: 'bun-linux-x64', ext: '' },
  'aarch64-unknown-linux-gnu': { bun: 'bun-linux-arm64', ext: '' },
  'x86_64-apple-darwin': { bun: 'bun-darwin-x64', ext: '' },
  'aarch64-apple-darwin': { bun: 'bun-darwin-arm64', ext: '' },
}

function detectTriple() {
  const argIdx = process.argv.indexOf('--target')
  if (argIdx >= 0 && process.argv[argIdx + 1]) return process.argv[argIdx + 1]
  const proc = Bun.spawnSync(['rustc', '-vV'])
  const out = new TextDecoder().decode(proc.stdout)
  const line = out.split(/\r?\n/).find((l) => l.startsWith('host:'))
  if (!line) throw new Error('无法从 rustc -vV 解析 host 目标三元组，请用 --target 指定')
  return line.slice('host:'.length).trim()
}

const triple = detectTriple()
const target = TARGETS[triple]
if (!target) {
  console.error(
    `[build-sidecar] 不支持的目标三元组：${triple}\n可选：${Object.keys(TARGETS).join(', ')}`,
  )
  process.exit(1)
}

const repoRoot = join(import.meta.dir, '..')
const entry = join(repoRoot, 'apps', 'server', 'src', 'index.ts')
const webDist = join(repoRoot, 'apps', 'web', 'dist')
const binDir = join(repoRoot, 'apps', 'desktop', 'src-tauri', 'binaries')
const outFile = join(binDir, `zebby-server-${triple}${target.ext}`)

if (!existsSync(webDist)) {
  console.error('apps/web/dist 不存在，请先 pnpm build')
  process.exit(1)
}
mkdirSync(binDir, { recursive: true })

console.log(`[build-sidecar] compiling ${target.bun} → ${outFile}`)
const proc = Bun.spawnSync(
  [
    process.execPath,
    'build',
    entry,
    '--compile',
    '--target',
    target.bun,
    '--define',
    'process.env.ZEBBY_COMPILED="1"',
    '--outfile',
    outFile,
  ],
  { stdio: ['ignore', 'inherit', 'inherit'] },
)
if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1)

console.log(`[build-sidecar] done: ${outFile}`)