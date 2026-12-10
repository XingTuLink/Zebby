import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

function resolveBun() {
  const candidates = [
    process.env.BUN_BINARY,
    process.platform === 'win32' && process.env.APPDATA
      ? join(process.env.APPDATA, 'npm', 'node_modules', 'bun', 'bin', 'bun.exe')
      : null,
    process.platform === 'win32' && process.env.USERPROFILE
      ? join(process.env.USERPROFILE, '.bun', 'bin', 'bun.exe')
      : null,
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) ?? 'bun'
}

const bun = resolveBun()

const files = []

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'target') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (entry.name.endsWith('.test.ts')) files.push(path)
  }
}

for (const root of ['apps', 'packages']) walk(root)
files.sort()

const failed = []
const started = Date.now()
for (const file of files) {
  process.stdout.write(`\n▶ ${file}\n`)
  const result = spawnSync(bun, ['test', file, '--timeout', '20000'], { stdio: 'inherit' })
  if (result.status !== 0) failed.push(file)
}

const seconds = ((Date.now() - started) / 1000).toFixed(1)
process.stdout.write(`\n${files.length - failed.length}/${files.length} 个测试文件通过，用时 ${seconds}s\n`)
if (failed.length > 0) {
  process.stdout.write(`失败文件：\n${failed.map((f) => `- ${f}`).join('\n')}\n`)
  process.exit(1)
}
