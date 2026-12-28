// An add-on's ink.write(append) on the web build: window.fanotes.readFamdInk was a stub that always answered null, so
// every append started from an empty document and the strokes were saved as an orphaned record. Drives the real browser
// vault (IndexedDB) in chromium with the host's own write path (readFamdInk -> inkDocumentWithStrokes -> saveDrawing).
// Synthetic data only.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core')
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const port = Number(process.env.FANOTES_ADDON_INK_PORT || 5381)
const server = await createServer({ root, logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { port, host: '127.0.0.1', hmr: false, strictPort: false } })
await server.listen()
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await (await browser.newContext()).newPage()
  page.on('pageerror', (error) => console.log('pageerror', error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__none__`).catch(() => {})
  await page.setContent('<p>x</p>')
  const result = await page.evaluate(async () => {
    const { createBrowserApi } = await import('/src/lib/browserApi.ts')
    const { inkDocumentWithStrokes, sanitizeAddonStrokes } = await import('/src/lib/addonInk.ts')
    const api = createBrowserApi()
    // The host's addon write path (App.tsx writeInk), verbatim.
    const writeInk = async (notePath, strokes, mode) => {
      const clean = sanitizeAddonStrokes(strokes)
      if (!clean) return false
      const current = await api.readFamdInk(notePath)
      const drawingJson = inkDocumentWithStrokes(current?.drawingJson ?? null, clean, mode)
      await api.saveDrawing({ id: current?.id, title: current?.title || 'Handschrift', drawingJson, noteRelativePath: notePath })
      return true
    }
    const stroke = (x) => ({ color: '#112233', points: [{ x, y: 0.1 }, { x: x + 0.1, y: 0.2 }] })
    const readStrokes = async (notePath) => JSON.parse((await api.readFamdInk(notePath)).drawingJson).strokes.length
    const note = await api.createNote('', 'Addon')
    const fresh = await api.readFamdInk(note.relativePath)
    await writeInk(note.relativePath, [stroke(0.1)], 'append')
    const afterFirst = await readStrokes(note.relativePath)
    await writeInk(note.relativePath, [stroke(0.3)], 'append')
    await writeInk(note.relativePath, [stroke(0.5), stroke(0.7)], 'append')
    const afterAppends = await readStrokes(note.relativePath)
    const records = (await api.listDrawings()).length
    await writeInk(note.relativePath, [stroke(0.9)], 'replace')
    const afterReplace = await readStrokes(note.relativePath)
    // A marker whose record is gone must not start a second, empty drawing beside it.
    const lostNote = await api.createNote('', 'Lost')
    await api.writeFile(lostNote.relativePath, 'Text\n<!-- fanotes-ink:gone-1 -->\n')
    const lost = await api.readFamdInk(lostNote.relativePath).then(() => 'resolved', (error) => error.message)
    const missingNote = await api.readFamdInk('Nope.md').then((value) => value, (error) => `rejected ${error.message}`)
    return { fresh, afterFirst, afterAppends, records, afterReplace, lost, missingNote }
  })
  assert.equal(result.fresh, null, 'a note without ink has none yet')
  assert.equal(result.afterFirst, 1)
  assert.equal(result.afterAppends, 4, 'appends keep the earlier strokes')
  assert.equal(result.records, 1, 'one record for the note, not one orphan per append')
  assert.equal(result.afterReplace, 1, 'replace still replaces')
  assert.match(result.lost, /nicht gefunden/u, 'a lost record rejects instead of starting an empty drawing')
  assert.equal(result.missingNote, null, 'a note that does not exist has no ink')
  console.log('addon-ink-web: ok')
} finally {
  await browser.close()
  await server.close()
}
