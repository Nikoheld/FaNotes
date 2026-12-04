import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { pdfjsAssetsPlugin } from './scripts/pdfjs-assets-plugin.mjs'

export default defineConfig({
  base: './',
  plugins: [react(), pdfjsAssetsPlugin()],
  resolve: {
    alias: [{
      // Transformers.js imports the all-provider ONNX entry by default. FaNotes
      // intentionally uses CPU/WASM only, so bind that exact bare import to the
      // matching WASM-only runtime and avoid shipping/initializing WebGPU JSEP.
      find: /^onnxruntime-web$/,
      replacement: path.resolve(
        __dirname,
        'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort.wasm.min.mjs',
      ),
    }],
  },
  server: {
    port: 5174,
    strictPort: true,
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
    // Web-mode add-on store: same-origin proxies to GitHub, mirroring the
    // production nginx config (fanotes-site/deploy). FANOTES_ADDONS_REGISTRY
    // points the raw-file proxy at a local static server for testing.
    proxy: {
      '/addons-registry': {
        target: process.env.FANOTES_ADDONS_REGISTRY ?? 'https://raw.githubusercontent.com',
        changeOrigin: true,
        rewrite: (requestPath) => requestPath.replace(/^\/addons-registry/u, ''),
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            proxyRes.headers['content-type'] = 'text/plain; charset=utf-8'
            proxyRes.headers['x-content-type-options'] = 'nosniff'
            proxyRes.headers['content-security-policy'] = "default-src 'none'; sandbox; frame-ancestors 'none'"
          })
        },
      },
      '/addons-api': {
        target: process.env.FANOTES_ADDONS_API ?? 'https://api.github.com',
        changeOrigin: true,
        rewrite: (requestPath) => requestPath.replace(/^\/addons-api/u, ''),
        headers: { 'User-Agent': 'FaNotes-AddonStore' },
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            proxyRes.headers['content-type'] = 'text/plain; charset=utf-8'
            proxyRes.headers['x-content-type-options'] = 'nosniff'
            proxyRes.headers['content-security-policy'] = "default-src 'none'; sandbox; frame-ancestors 'none'"
          })
        },
      },
      // Sync in web mode is same-origin (nginx proxies /api/v1/sync in
      // production). FANOTES_SYNC_API points it at a local test server.
      '/api/v1/sync': {
        target: process.env.FANOTES_SYNC_API ?? 'https://fanotes.fasrv.ch',
        changeOrigin: true,
      },
    },
  },
  worker: {
    // Workers have no DOM. Vite resolves the `browser` export condition for them too, which gives packages' DOM builds
    // (decode-named-character-reference decodes entities with `document.createElement`,
    // and hast-util-from-html-isomorphic calls `new DOMParser`, both at load): the note export worker
    // (src/lib/noteExport/htmlWorker.ts) would die before its first message. Use their `worker` builds instead.
    // scripts/check-note-html-worker.mjs loads the built worker without a DOM.
    plugins: () => [{
      name: 'fanotes-worker-dom-free',
      enforce: 'pre' as const,
      resolveId(source: string) {
        const workerBuild: Record<string, string> = {
          'decode-named-character-reference': 'node_modules/decode-named-character-reference/index.js',
          'hast-util-from-html-isomorphic': 'node_modules/hast-util-from-html-isomorphic/index.js',
        }
        return workerBuild[source] ? path.resolve(__dirname, workerBuild[source]) : null
      },
    }],
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        // Hidden desktop window that reads text lines for background document indexing.
        ocrHost: path.resolve(__dirname, 'ocr-host.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/pdfjs-dist')) return 'pdfjs'
          if (id.includes('node_modules/@codemirror') || id.includes('node_modules/@lezer')) return 'codemirror'
          if (id.includes('node_modules/katex')) return 'katex'
          if (id.includes('node_modules/react-dom') || id.includes('/node_modules/react/')) return 'react'
          return undefined
        },
      },
    },
  },
})
