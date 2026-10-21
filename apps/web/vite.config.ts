import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {},
  optimizeDeps: {
    include: ['@zebby/shared'],
  },
  server: {
    // 默认只监听 localhost（本机解析为 ::1），显式监听全部网卡以支持 IPv4 访问
    host: true,
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:5180',
      '/ws': { target: 'ws://127.0.0.1:5180', ws: true },
    },
  },
})
