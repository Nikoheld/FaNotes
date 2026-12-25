import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { buildCommit } from './scripts/build-commit.mjs'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const testing = Boolean(process.env.VITEST)

// One source for the school logic (the server's schulnetz-logic.mjs), the brand mark and the font
// (the Android app's), so the browser cannot drift from either.
export default defineConfig({
  plugins: [react()],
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
