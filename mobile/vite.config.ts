import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// 移动端直接复用 client 的 React 渲染层（App.tsx / shared），
// 只额外注入 Android 端的 window.video2 桥接层，界面一套代码两端共用。
export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    // dev 时需要读取工程根目录之外的 client/src 源码。
    fs: { allow: [resolve(__dirname, '..')] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
