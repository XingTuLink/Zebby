/**
 * 单文件分发包构建（T-02）：
 *   bun run scripts/build-exe.ts <win|linux>
 * 产物布局（解压即用绿色包）：
 *   release/
 *     zebby-server{.exe}   内嵌 Bun 运行时的单文件服务端
 *     web/dist/...         前端构建产物（--compile 不内嵌静态资源）
 * 首次运行时在同级生成 data/（数据库、迁移备份、master.key、上传头像）。
 */
import { cpSync, existsSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const target = process.argv[2]
if (target !== 'win' && target !== 'linux') {
  console.error('usage: bun run scripts/build-exe.ts <win|linux>')
  process.exit(1)
}

// Bun 下 import.meta.dir 为脚本所在目录（scripts/）
const repoRoot = join(import.meta.dir, '..')
const entry = join(repoRoot, 'apps', 'server', 'src', 'index.ts')
const webDist = join(repoRoot, 'apps', 'web', 'dist')
const drizzleFolder = join(repoRoot, 'packages', 'db', 'drizzle')
const outDir = join(repoRoot, 'release')
const exeName = target === 'win' ? 'zebby-server.exe' : 'zebby-server'
const outFile = join(outDir, exeName)

if (!existsSync(webDist)) {
  console.error('apps/web/dist 不存在，请先 pnpm build')
  process.exit(1)
}

const bunTarget = target === 'win' ? 'bun-windows-x64' : 'bun-linux-x64'
console.log(`[build-exe] compiling ${bunTarget} ...`)
const proc = Bun.spawnSync(
  [
    process.execPath,
    'build',
    entry,
    '--compile',
    '--target',
    bunTarget,
    '--define',
    'process.env.ZEBBY_COMPILED="1"',
    '--outfile',
    outFile,
  ],
  { stdio: ['ignore', 'inherit', 'inherit'] },
)
if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1)

// 前端产物拷到 exe 同级 web/dist
const dstWeb = join(outDir, 'web', 'dist')
rmSync(dstWeb, { recursive: true, force: true })
cpSync(webDist, dstWeb, { recursive: true })

// drizzle 迁移 SQL + journal 拷到 exe 同级 migrations
const dstMigrations = join(outDir, 'migrations')
rmSync(dstMigrations, { recursive: true, force: true })
cpSync(drizzleFolder, dstMigrations, { recursive: true })

// Windows 绿色包：双击前台启动（日志可见、关闭窗口即停服）；浏览器由 exe 自动打开
if (target === 'win') {
  writeFileSync(
    join(outDir, 'start-zebby.cmd'),
    [
      '@echo off',
      'chcp 65001 >nul',
      'cd /d "%~dp0"',
      'title Zebby server - close this window to stop',
      'zebby-server.exe',
      'echo.',
      'pause',
      '',
    ].join('\r\n'),
  )
}

const mb = (statSync(outFile).size / 1024 / 1024).toFixed(1)
console.log(`[build-exe] done: ${outFile} (${mb} MiB)`)
console.log(`[build-exe] web bundle: ${dstWeb}`)
console.log(`[build-exe] 分发时把 release 整个目录打包；首次运行自动生成 data/`)
