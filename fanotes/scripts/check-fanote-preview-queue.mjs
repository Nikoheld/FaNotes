// A throwing preview-result bridge must not stop later previews (the render queue chains on one promise).
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const { installFanotePreviewRenderer } = await server.ssrLoadModule('/src/lib/fanotePreview.ts')
  let listener = null
  const results = []
  let throwNext = true
  globalThis.window = {
    fanotes: {
      onFanotePreviewRequest: (fn) => { listener = fn; return () => {} },
      fanotePreviewResult: (id, bytes) => {
        if (throwNext) { throwNext = false; throw new Error('bridge down') }
        results.push([id, bytes])
        return Promise.resolve(true)
      },
      readAssetBytes: async () => null,
    },
  }
  installFanotePreviewRenderer({ activePath: () => null, renderActive: async () => null })
  const ask = (requestId) => listener({ requestId, kind: 'story', path: 'a.fanote' })
  ask(1)
  ask(2)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.deepEqual(results.map(([id]) => id), [2], 'the second request is answered after the first answer threw')
  console.log('fanote preview queue: ok')
} finally {
  await server.close()
}
