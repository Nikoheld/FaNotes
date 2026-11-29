// Browser part of check-bughunt-3-app.mjs: drives the real web vault (IndexedDB) in chromium.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'

export async function run(_middlewareVite, test, tmp) {
  const require = createRequire(import.meta.url)
  const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core')
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
  const port = Number(process.env.FANOTES_BUGHUNT_PORT || 5377)
  const server = await createServer({ root, logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { port, host: '127.0.0.1', hmr: false, strictPort: true } })
  await server.listen()
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
  const pdf = path.join(tmp, 'doc.pdf')
  fs.writeFileSync(pdf, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.on('pageerror', (error) => console.log('pageerror', error.message))
    await page.goto(`http://127.0.0.1:${port}/__none__`).catch(() => {})
    await page.setContent('<button id="go">go</button>')
    await page.evaluate(async () => {
      const { createBrowserApi } = await import('/src/lib/browserApi.ts')
      window.api = createBrowserApi()
    })
    const tree = () => page.evaluate(async () => {
      const walk = (entries) => entries.flatMap((entry) => entry.kind === 'folder' ? walk(entry.children ?? []) : [entry.relativePath])
      return walk(await window.api.getTree())
    })

    await test('W3 a PDF import never reuses the .famd of a note, and a note never inherits a PDF .famd (browser)', async () => {
      await page.evaluate(async () => {
        await window.api.createNote('', 'Skizze')
        await window.api.writeFile('Skizze.famd', 'SKETCH-DATA')
        document.getElementById('go').addEventListener('click', () => { window.imported = window.api.importPdfNote('') })
      })
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#go')])
      await chooser.setFiles({ name: 'Skizze.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(pdf) })
      const imported = await page.evaluate(() => window.imported)
      assert.equal(imported.relativePath, 'Skizze 2.pdf', 'Skizze.famd belongs to Skizze.md')
      assert.equal(await page.evaluate(() => window.api.readFile('Skizze.famd')), 'SKETCH-DATA')
      const second = await page.evaluate(async () => (await window.api.createNote('', 'Skizze 2')).relativePath)
      assert.equal(second, 'Skizze 2 2.md', 'Skizze 2.famd belongs to Skizze 2.pdf')
    })

    await test('W4 renaming a note moves its .famd and keeps .markdown (browser)', async () => {
      const result = await page.evaluate(async () => {
        const note = await window.api.createNote('', 'Umbenennen')
        await window.api.writeFile('Umbenennen.famd', 'companion')
        const renamed = await window.api.renameEntry(note.relativePath, 'Neu.markdown')
        const moved = await window.api.readFile('Neu.famd').catch(() => null)
        const old = await window.api.readFile('Umbenennen.famd').catch(() => null)
        const taken = await window.api.renameEntry(renamed, 'Skizze').then(() => 'renamed over Skizze.famd', (error) => error.message)
        return { renamed, moved, old, taken }
      })
      assert.equal(result.renamed, 'Neu.markdown')
      assert.equal(result.moved, 'companion')
      assert.equal(result.old, null)
      assert.match(result.taken, /existiert bereits/u)
      assert.ok(!(await tree()).includes('Umbenennen.famd'), 'no orphaned .famd in the tree')
    })

    await test('W1 a trashed entry can be restored from the browser trash (browser)', async () => {
      const outcome = await page.evaluate(async () => {
        const note = await window.api.createNote('', 'Weg')
        await window.api.writeFile(note.relativePath, '# Weg\n\nInhalt')
        const token = await window.api.trashEntry(note.relativePath)
        const gone = await window.api.readFile(note.relativePath).then(() => false, () => true)
        const restored = await window.api.restoreTrashed(token)
        const content = await window.api.readFile(note.relativePath)
        const again = await window.api.restoreTrashed(token).then(() => 'restored twice', (error) => error.message)
        return { token, gone, restored, content, again }
      })
      assert.match(outcome.token, /^[0-9a-f]{32}$/u)
      assert.equal(outcome.gone, true)
      assert.deepEqual(outcome.restored, ['Weg.md'])
      assert.match(outcome.content, /Inhalt/u)
      assert.match(outcome.again, /existiert (nicht mehr|bereits)/u)
    })

    await test('W7 same-named .famd files in other folders stay visible (browser)', async () => {
      await page.evaluate(async () => {
        await window.api.createFolder('', 'A'); await window.api.createFolder('', 'B')
        await window.api.createNote('A', 'Gleich')
        await window.api.writeFile('B/Gleich.famd', 'x')
      })
      assert.ok((await tree()).includes('B/Gleich.famd'))
    })
  } finally {
    await browser.close()
    await server.close()
  }
}
