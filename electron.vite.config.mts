import { cpSync, createReadStream, existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const PDFJS = resolve('node_modules/pdfjs-dist')
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm']

/** Serves (dev) and copies (build) pdf.js's font, CMap and wasm files under /pdfjs/. */
function pdfjsAssets(): Plugin {
  let outDir = ''
  return {
    name: 'pdfjs-assets',
    configResolved(c) {
      outDir = c.build.outDir
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '')
        const top = rel.split('/')[0]
        const file = join(PDFJS, rel)
        if (!PDFJS_DIRS.includes(top) || rel.includes('..') || !existsSync(file) || !statSync(file).isFile()) return next()
        createReadStream(file).pipe(res)
      })
    },
    writeBundle() {
      for (const d of PDFJS_DIRS) cpSync(join(PDFJS, d), join(outDir, 'pdfjs', d), { recursive: true })
    }
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [react(), pdfjsAssets()]
  }
})
