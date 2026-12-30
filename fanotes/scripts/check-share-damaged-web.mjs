// A share of the web app reads the handwriting file of a note or PDF whole, or says that it cannot (docs/FANOTE_FORMAT.md 2.5):
// what a power cut leaves of it (empty, zeros, cut off) is an error, never "no handwriting". The real browser vault (IndexedDB)
// in chromium, made-up files. All cases of a share are in check-share-wrong-note.mjs.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core')
const famd = require('../electron/famd.cjs')
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const AT = '2026-11-01T08:00:00.000Z'
const TEXT = '# Bio\n\nZellkern\n'
const whole = famd.serializeFamd(TEXT, { ...famd.emptyFamdPayload(AT), textFields: [{ id: 'box', page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: 'Feld', updatedAt: 5 }] })
const header = whole.lastIndexOf('<!-- fanotes-famd:')
const files = {
  heil: whole,
  leer: '',
  nullen: '\0'.repeat(whole.length),
  gekuerzt: whole.slice(0, -40),
  ohne: whole.slice(0, header),
  neuer: whole.replace(/fanotes-famd-v[12]/u, 'fanotes-famd-v3'),
}
const server = await createServer({ root, logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { port: 5383, host: '127.0.0.1', hmr: false, strictPort: false } })
await server.listen()
const browser = await chromium.launch({ executablePath: process.env.FANOTES_CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await (await browser.newContext()).newPage()
  page.on('pageerror', (error) => console.log('pageerror', error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__none__`).catch(() => {})
  await page.setContent('<p>x</p>')
  const read = await page.evaluate(async ({ files, text, at }) => {
    const { createBrowserApi } = await import('/src/lib/browserApi.ts')
    await createBrowserApi().getTree()
    const database = await new Promise((resolve, reject) => { const request = indexedDB.open('fanotes-web-vault'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
    const change = database.transaction(['files', 'assets'], 'readwrite')
    const put = (path, content) => change.objectStore('files').put({ path, content, modifiedAt: at })
    put('allein.md', text)
    put('X.md', 'Private note')
    put('X.famd', files.heil)
    change.objectStore('assets').put({ path: 'X.pdf', value: new Blob(['%PDF-1.4 made up']) })
    for (const [name, content] of Object.entries(files)) { put(`${name}.md`, text); put(`${name}.famd`, content) }
    await new Promise((resolve, reject) => { change.oncomplete = resolve; change.onerror = () => reject(change.error) })
    const api = createBrowserApi()
    const result = {}
    for (const name of ['allein', ...Object.keys(files)]) result[name] = await api.readNoteCompanion(`${name}.md`, true).then((value) => value && value.textFields.length, () => 'error')
    result.window = await api.readNoteCompanion('leer.md').then((value) => value.textFields.length, () => 'error')
    result.pdf = [
      (await api.famdOwner('X.pdf')).outcome, await api.readFile('X.famd'),
      await api.readNoteCompanion('X.pdf', true), await api.readFamdInk('X.pdf'),
      (await api.readNoteCompanion('X.md', true)).textFields.length,
      (await api.search('Private note')).map((hit) => hit.relativePath),
    ]
    return result
  }, { files, text: TEXT, at: AT })
  assert.deepEqual(read, { allein: null, heil: 1, leer: 'error', nullen: 'error', gekuerzt: 'error', ohne: 'error', neuer: 'error', window: 0, pdf: ['unclear', '', null, null, 1, ['X.md']] })
  console.log('share-damaged-web: ok')
} finally {
  await browser.close()
  await server.close()
}
