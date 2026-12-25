import { defineConfig } from 'vitest/config'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCommit } from './scripts/build-commit.mjs'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const testing = Boolean(process.env.VITEST)

/**
 * Files pdf.js fetches only when a PDF needs them: the picture decoders in plain JavaScript (the CSP allows no
 * WebAssembly; without them fax scans, JBIG2 and JPEG 2000 pictures stay white) and the character maps without which
 * CJK text is missing. Copied from the installed pdfjs-dist, under its version: an upgrade cannot leave old ones
 * behind, although nginx lets browsers keep /assets/ for a year. PdfViewer.tsx names the same folder.
 */
const pdfjsFiles = (): Plugin => {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  const folder = `assets/pdfjs-${version}/`
  const files = [
    ...['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG'].map((name) => `wasm/${name}`),
    ...readdirSync(join(root, 'cmaps')).map((name) => `cmaps/${name}`),
  ]
  return {
    name: 'kanti-pdfjs-files',
    generateBundle() {
      for (const file of files) this.emitFile({ type: 'asset', fileName: folder + file, source: readFileSync(join(root, file)) })
    },
    configureServer(server) {
      server.middlewares.use(`/${folder}`, (request, response, next) => {
        const file = (request.url ?? '').slice(1).split('?')[0]
        if (!files.includes(file)) return next()
        response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream')
        response.end(readFileSync(join(root, file)))
      })
    },
  }
}

// One source for the school logic (the server's schulnetz-logic.mjs), the brand mark and the font
// (the Android app's), so the browser cannot drift from either.
export default defineConfig({
  plugins: [react(), pdfjsFiles()],
  base: '/',
  // The page's own commit, to notice a newer one (src/lib/update.ts).
  define: { __KANTI_COMMIT__: JSON.stringify(buildCommit()) },
  resolve: {
    alias: {
      '@shared/schulnetz-logic': here('../schulnetz-logic.mjs'),
      // The FaNotes sync client's pure WebCrypto and HTTP modules (also used by the desktop app).
      '@sync': here('../../fanotes/src/lib/sync'),
      // The .fanote reader and writer of the desktop app (pure TypeScript).
      '@fanote': here('../../fanotes/src/lib/fanote'),
      '@brand': here('../../android/companion/docs/brand'),
      '@font': here('../../android/companion/src/main/res/font'),
      // The browser never calls the few server-only helpers (gzip, sha256, IP literals).
      ...(testing ? {} : {
        'node:zlib': here('src/lib/node-stubs.ts'),
        'node:crypto': here('src/lib/node-stubs.ts'),
        'node:net': here('src/lib/node-stubs.ts'),
      }),
    },
  },
  server: {
    fs: { allow: [here('..'), here('../../android/companion'), here('../../fanotes/src/lib/sync'), here('../../fanotes/src/lib/fanote')] },
    // Dev: the page talks to the API on its own origin, like behind nginx.
    proxy: { '/api': { target: process.env.KANTI_WEB_DEV_API || 'http://127.0.0.1:18185', changeOrigin: false } },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    target: 'es2022',
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        // The pdf.js worker is an .mjs file; serve it as .js so every static server sends a JavaScript MIME type.
        assetFileNames: (asset) => (asset.names?.some((name) => name.endsWith('.mjs')) ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}'],
  },
})
