// The note export worker (src/lib/noteExport/htmlWorker.ts) must load and render without a DOM. It parses and renders
// a note's HTML off the window's thread; the .fanote conversion asks for one preview per note, and the same work in
// the window froze typing and drawing for 33 s on a big vault (release review, beta.5). A package that resolves to
// its browser build (DOM at load: decode-named-character-reference, hast-util-from-html-isomorphic) kills the worker
// before its first message, and the export silently falls back to the window: vite.config.ts maps those to their
// `worker` builds, and this check loads the built worker in plain Node (no document, window or DOMParser) and renders
// a note with a heading, math, a table, an entity and a picture through it.
//   node scripts/check-note-html-worker.mjs      (needs `vite build`; skips without dist/)
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assets = path.join(root, 'dist', 'assets')
const worker = fs.existsSync(assets) ? fs.readdirSync(assets).find((name) => /^htmlWorker-[\w-]+\.js$/u.test(name)) : null
if (!worker) {
  if (process.env.CI) throw new Error('dist/assets has no htmlWorker chunk: run `vite build` first')
  console.log('note html worker: skipped (no dist/ build)')
  process.exit(77)
}
for (const name of ['document', 'window', 'DOMParser']) assert.equal(typeof globalThis[name], 'undefined', `${name} must not exist here`)

const messages = []
globalThis.self = globalThis
globalThis.postMessage = (message) => { messages.push(message) }
await import(pathToFileURL(path.join(assets, worker)).href)
assert.equal(typeof globalThis.onmessage, 'function', 'the worker installs its message handler')

const markdown = '# Titel\n\nText mit $x^2$ und &amp; Entität.\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n![bild](a.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n'
globalThis.onmessage({ data: { id: 1, type: 'scan', markdown, title: 'Titel' } })
globalThis.onmessage({ data: { id: 2, type: 'body', markdown, images: [['a.png', 'data:image/png;base64,AA==']], language: 'de' } })
const [scan, body] = messages
assert.equal(scan?.error, undefined, `scan failed: ${scan?.error}`)
assert.deepEqual(scan.scan.sources, ['a.png'])
assert.equal(scan.scan.startsWithTitle, true)
assert.equal(body?.error, undefined, `render failed: ${body?.error}`)
assert.ok(body.body.includes('class="katex'), 'math is rendered with KaTeX')
assert.ok(body.body.includes('src="data:image/png;base64,AA=="'), 'the picture is inlined')
assert.ok(body.body.includes('<table>'), 'the table is rendered')
assert.ok(body.body.includes('&amp;'), 'the entity is decoded and escaped again')
console.log(`note html worker: ok (${worker}, ${body.body.length} chars)`)
process.exit(0) // the worker module keeps the event loop alive
