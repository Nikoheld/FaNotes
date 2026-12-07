// Opening and closing a .fanote in the desktop app never rewrites the archive (owner report 2026-12-07: about 40
// conflict copies a day from notes that were only read). The app writes page statistics and timestamps into
// note.famd on every visit; two devices doing that to one note looked like two edits. Electron under Xvfb, temp
// profile, synthetic vault. Needs `npx vite build` first.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const store = require(path.join(root, 'electron', 'fanote-store.cjs'))
const famd = require(path.join(root, 'electron', 'famd.cjs'))
const { connect, createProfile, createReporter, launch, openFile, quit, sleep, stop } = await import('./lib/desktop-flow.mjs')

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 1_000, previewRetryMs: 2_000, closeCleanAfterMs: 600_000 })
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-open-close-', { experimentalFanoteFormat: true })
const text = (value) => new TextEncoder().encode(value)
const ink = { strokes: [{ id: 's1', points: [{ x: 10, y: 10, p: 0.5 }, { x: 40, y: 50, p: 0.5 }], color: '#000', width: 2, tool: 'pen' }], sourceWidth: 800, sourceHeight: 1000 }
const target = path.join(profile.vault, 'Kurs', 'Skizze.fanote')
const { bytes } = await store.core.writeFanote({
  kind: 'famd', title: 'Skizze', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
  entries: { 'note.famd': text(famd.serializeFamd('# Skizze\n\nErste Zeile\n', { ink, updatedAt: '2026-12-01T08:00:00.000Z' })), 'preview.pdf': store.placeholderPreviewPdf() },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.writeFileSync(target, bytes)
const shaOf = async () => (await store.readFanoteFile(target)).sha256

let app = null
let browser = null
try {
  const hashes = []
  for (let round = 1; round <= 4; round += 1) {
    app = launch(profile)
    let page
    ;({ browser, page } = await connect(app))
    await openFile(page, 'Skizze', 'Kurs')
    await page.locator('.cm-content, .lw-drawing-board, .paper-view').first().waitFor({ timeout: 30_000 }).catch(() => {})
    await sleep(6_000)
    await quit(app, page)
    await stop(app, browser)
    app = null
    hashes.push(await shaOf())
  }
  // The first visit may normalise a hand-made note once; the visits after it write nothing.
  ok('visits 2 to 4 leave the archive byte-identical', hashes[1] === hashes[2] && hashes[2] === hashes[3], hashes.map((hash) => hash.slice(0, 8)).join(' '))
  const parsed = famd.parseFamd(new TextDecoder().decode(await (await store.readFanoteFile(target)).archive.read('note.famd')))
  const strokes = typeof parsed.payload?.ink === 'string' ? JSON.parse(parsed.payload.ink).strokes : parsed.payload?.ink?.strokes
  ok('the stroke survived the visits', Array.isArray(strokes) && strokes.length === 1 && parsed.markdown.includes('Erste Zeile'))
} catch (error) {
  ok('check ran', false, error?.stack || error)
} finally {
  if (app) await stop(app, browser).catch(() => {})
  profile.dispose()
}
assert.equal(failed(), 0, `${failed()} check(s) failed`)
console.log('check-fanote-open-close-app: ok')
