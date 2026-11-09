import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * 手机端录音要求安全上下文（HTTPS 或 localhost）：
 * 局域网 http://192.168.x.x 下浏览器不开放 getUserMedia。
 * 需要真机测试时用 ZEBBY_HTTPS=1 启动，并在手机浏览器里接受自签证书告警。
 */
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const appVersion = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version
const certDir = join(repoRoot, 'data', 'certs')
const certFile = join(certDir, 'cert.pem')
const keyFile = join(certDir, 'key.pem')
const httpsEnabled =
  process.env.ZEBBY_HTTPS === '1' && existsSync(certFile) && existsSync(keyFile)

export default defineConfig({
  plugins: [react(), tailwindcss()],
  /** 前端错误日志里记录应用版本，便于区分是哪个构建出的问题 */
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  resolve: {},
  server: {
    // 默认只监听 localhost（本机解析为 ::1），显式监听全部网卡以支持 IPv4 访问
    host: true,
    port: Number(process.env.ZEBBY_WEB_PORT ?? 5173),
    ...(httpsEnabled
      ? { https: { cert: readFileSync(certFile), key: readFileSync(keyFile) } }
      : {}),
    proxy: {
      '/api': `http://127.0.0.1:${process.env.ZEBBY_PORT ?? '45321'}`,
      '/ws': { target: `ws://127.0.0.1:${process.env.ZEBBY_PORT ?? '45321'}`, ws: true },
    },
  },
})
