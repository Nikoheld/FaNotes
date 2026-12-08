// A .famd whose line breaks were rewritten to CRLF (git autocrlf, a Windows editor) must keep its ink payload.
// Before the fix the header regex wanted a bare "\n": the payload read as absent, the note looked unreadable
// to sync, and the next save wrote the note without its ink.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const ts = await server.ssrLoadModule('/src/lib/famd.ts')
  const cjs = require('../electron/famd.cjs')
  const ink = { strokes: [{ points: [{ x: 0, y: 1, t: 5, pressure: 0.5 }] }] }
  for (const [name, codec] of [['renderer', ts], ['electron', cjs]]) {
    const payload = { ...codec.emptyFamdPayload('2026-01-01T00:00:00.000Z'), ink }
    for (const encoding of ['v1', 'v2']) {
      const lf = codec.serializeFamd('Hallo\nWelt', payload, encoding)
      for (const [label, text] of [['crlf', lf.replace(/\n/g, '\r\n')], ['bom+crlf', `﻿${lf.replace(/\n/g, '\r\n')}`]]) {
        const where = `${name} ${encoding} ${label}`
        const parsed = codec.parseFamd(text)
        assert.deepEqual(parsed.payload?.ink, ink, `${where}: ink survives`)
        assert.ok(!parsed.markdown.includes('fanotes-famd'), `${where}: header is not left in the prose`)
        assert.equal(parsed.markdown.replace(/^﻿/u, '').replace(/\r\n/g, '\n'), 'Hallo\nWelt', `${where}: prose`)
      }
    }
  }
  const lf = ts.serializeFamd('x', { ...ts.emptyFamdPayload(), ink }, 'v2')
  const kind = ts.noteSyncKind('a.famd', new TextEncoder().encode(lf.replace(/\n/g, '\r\n')))
  assert.equal(kind, 'present', 'CRLF note is not unreadable for sync')
  console.log('famd line endings: ok')
} finally {
  await server.close()
}
