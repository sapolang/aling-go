import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

// pdf.js 的中文 CMap 与标准字体数据不会被模块引用，只能整目录拷进 dist。
// 手机端 PWA 由局域网服务从 embed 的 dist 提供，缺这两个目录中文 PDF 会画成乱码。
function pdfjsDataFiles(): Plugin {
  const dirs = ['cmaps', 'standard_fonts']
  return {
    name: 'pdfjs-data-files',
    apply: 'build',
    closeBundle() {
      for (const dir of dirs) {
        const from = path.resolve(rootDir, 'node_modules/pdfjs-dist', dir)
        const to = path.resolve(rootDir, 'dist/pdfjs', dir)
        if (!fs.existsSync(from)) {
          this.warn(`缺少 ${from}，手机端中文 PDF 可能乱码`)
          continue
        }
        fs.cpSync(from, to, { recursive: true })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), pdfjsDataFiles()],
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(rootDir, 'index.html'),
        mobile: path.resolve(rootDir, 'mobile.html'),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 9245,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(rootDir, './src'),
    },
  },
})
