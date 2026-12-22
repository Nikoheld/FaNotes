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
const { archiveDiff } = await import('./lib/archive-diff.mjs')

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 1_000, previewRetryMs: 2_000, closeCleanAfterMs: 600_000 })
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-open-close-', { experimentalFanoteFormat: true })
const text = (value) => new TextEncoder().encode(value)
const ink = { strokes: [{ id: 's1', points: [{ x: 10, y: 10, p: 0.5 }, { x: 40, y: 50, p: 0.5 }], color: '#000', width: 2, tool: 'pen' }], sourceWidth: 800, sourceHeight: 1000 }
const at = '2026-12-01T08:00:00.000Z'
const write = async (title, kind, entries) => {
  const file = path.join(profile.vault, 'Kurs', `${title}.fanote`)
  const { bytes } = await store.core.writeFanote({
    kind, title, created: at, modified: at, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
    entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() },
    preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return { title, file, versions: [bytes] }
}
// None of them has a paper of its own: what a visit adds to a note shows in the first one, not in later ones.
// The first one is made by hand, its handwriting has no anchor in the text: the first opening may bring it up to date once.
// The second one has handwriting as the app saves it, on a page smaller than the window (points are parts of the page).
const inkNow = {
  strokes: [{ ...ink.strokes[0], points: [{ x: 0.1, y: 0.1, p: 0.5 }, { x: 0.2, y: 0.15, p: 0.5 }] }], schemaVersion: 1, title: 'Handschrift · Aufsatz', sourceWidth: 980, sourceHeight: 700, sourceOriginX: 0, sourceOriginY: 0, overlayQuality: 1.75, overlayQualityZoom: 6,
  createdAt: at, updatedAt: at, searchTranscript: '', transcriptMode: 'text-and-math', recognitionPreference: 'auto', detectedRecognitionMode: 'text', mathSolverEnabled: false, mathSolverHistory: [],
}
const essay = '# Aufsatz\n\nText\n\n<!-- fanotes-ink:75289cee-2231-40b9-aa47-57841f94db52 -->\n'
const notes = [
  await write('Skizze', 'famd', { 'note.famd': text(famd.serializeFamd('# Skizze\n\nErste Zeile\n', { ink, updatedAt: at })) }),
  await write('Aufsatz', 'markdown', { 'note.md': text(essay), 'note.famd': text(famd.serializeFamd(essay, { ink: inkNow, updatedAt: at })) }),
  await write('Blatt', 'markdown', { 'note.md': text('# Blatt\n\n<!-- fanotes-worksheet:ws-1 -->\n') }),
]
const target = notes[0].file

let app = null
let browser = null
try {
  for (let round = 1; round <= 3; round += 1) {
    app = launch(profile)
    let page
    ;({ browser, page } = await connect(app))
    for (const { title } of notes) {
      await openFile(page, title, 'Kurs')
      await page.locator('.cm-content, .lw-drawing-board, .paper-view').first().waitFor({ timeout: 30_000 }).catch(() => {})
      // The statistics of a visit are saved from 3 s on: a shorter one says nothing.
      await sleep(5_000)
    }
    await quit(app, page)
    await stop(app, browser)
    app = null
    for (const note of notes) note.versions.push(fs.readFileSync(note.file))
  }
  for (const { title, versions } of notes) {
    const differences = []
    const handMade = title === 'Skizze'
    for (let round = handMade ? 2 : 1; round < versions.length; round += 1) differences.push(await archiveDiff(versions[round - 1], versions[round]))
    ok(`${title}: ${handMade ? 'visits 2 and 3 leave the archive' : 'all visits, the first one too, leave the archive'} byte-identical`, differences.every((line) => line === ''), differences.filter(Boolean).join(' | '))
  }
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
