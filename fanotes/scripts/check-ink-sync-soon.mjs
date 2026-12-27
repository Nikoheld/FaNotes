// Handwriting reaches the other devices a few seconds after the pen rests, without sending a big note again and again
// while someone writes (src/lib/sync/inkPace.ts). Before, an ink save woke no sync: strokes waited for the 60 s round.
//
// Real Electron under Xvfb with a temp profile, signed in to the real fanotes-site/server.mjs on a spare local port
// (never production); a second device (the sync engine in this process) fetches what arrives, as the push channel makes
// it do. Once with `.famd` notes, once with `.fanote` archives, with a small and a big note:
//   pace       the rule by itself, simulated
//   rest       single strokes, the pen rests after each: how long until the stroke is on the other device
//   writing    word after word without a longer pause: the longest wait of a stroke, uploads and MB per minute
//   both       the other device draws in the note that is open in pen mode here: no conflict copy, no stroke lost
//   layers     text box, highlight, PDF ink, pages beside a PDF, worksheet, a book in its own window: each wakes the sync
//   INK_SOON_KINDS=famd,fanote        which formats
//   INK_SOON_POINTS=600,120000        points of the notes
//   INK_SOON_WRITE_SECONDS=45         length of the writing phase
//   INK_SOON_PARTS=pace,rest,writing,both,layers
//   INK_SOON_REPORT=1                 report only (for a run against an older build)
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`ink sync soon: skipped (${skip})`); process.exit(77) }

const KINDS = (process.env.INK_SOON_KINDS || 'famd,fanote').split(',')
const SIZES = (process.env.INK_SOON_POINTS || '600,120000').split(',').map(Number)
const PARTS = new Set((process.env.INK_SOON_PARTS || 'pace,rest,writing,both,layers').split(','))
const WRITE_SECONDS = Number(process.env.INK_SOON_WRITE_SECONDS || 45)
const REPORT = process.env.INK_SOON_REPORT === '1'
const PASSWORD = 'korrektes pferd batterie'
const AT = '2026-11-01T08:00:00.000Z'
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
process.env.FANOTES_FANOTE_MIGRATION = '1'
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const { ok, failed } = createReporter()
const rows = []

// ── The pace by itself: a writer at a desk, simulated second by second ──
/** Ink saves at `saves` (seconds), every upload weighs `megabytes` and takes a second: when do uploads start? */
const uploadsOf = (inkSyncDelay, saves, megabytes) => {
  const starts = []
  let waiting = null
  let uploaded = null
  for (let now = 0; now <= (saves.at(-1) + 120) * 1000; now += 100) {
    if (saves.includes(now / 1000)) waiting = { waitingSince: waiting?.waitingSince ?? now, savedAt: now }
    if (!waiting || inkSyncDelay({ now, ...waiting, uploaded }) > 0) continue
    starts.push(now / 1000)
    uploaded = { at: now + 1000, bytes: megabytes * 1024 * 1024 }
    waiting = null
  }
  return starts
}
if (PARTS.has('pace')) {
  const { inkSyncDelay } = await vite.ssrLoadModule('/src/lib/sync/inkPace.ts').catch(() => ({}))
  if (!ok('the pace of ink uploads is a rule of its own', typeof inkSyncDelay === 'function')) PARTS.delete('pace')
  else {
    const every = (step, count) => Array.from({ length: count }, (_, index) => (index + 1) * step)
    const single = uploadsOf(inkSyncDelay, [10], 0.1)
    ok('one save: the sync starts 3 s later', single.join() === '13', single.join())
    const steady = uploadsOf(inkSyncDelay, every(2, 150), 0.1)
    ok('five minutes without a pause: about two uploads a minute, the first within 30 s', steady[0] <= 32 && steady.length >= 9 && steady.length <= 11, steady.join(' '))
    const lines = uploadsOf(inkSyncDelay, every(5, 60), 0.1)
    ok('a pause after every line of a small note: at most six uploads a minute', lines.length <= 31 && lines.every((at, index) => !index || at - lines[index - 1] >= 10), lines.length)
    const big = uploadsOf(inkSyncDelay, every(5, 60), 20)
    ok('the same with 20 MB per upload: no more often than the regular round', big.length <= 6 && big.every((at, index) => !index || at - big[index - 1] >= 60), big.join(' '))
    ok('a clock that jumped back holds nothing for longer than a minute', inkSyncDelay({ now: 0, waitingSince: 9e9, savedAt: 9e9, uploaded: { at: 9e9, bytes: 1 } }) <= 60_000)
  }
}

// ── Synthetic notes: real-looking strokes of 60 points, all in the upper half of the page ──
const POINTS_PER_STROKE = 60
const makeStroke = (seed, color = '#1d3557') => {
  const random = (n) => { const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return value - Math.floor(value) }
  const x0 = 0.05 + random(1) * 0.8
  const y0 = 0.02 + random(2) * 0.95
  return {
    id: `basis-${seed}`, color, baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting',
    points: Array.from({ length: POINTS_PER_STROKE }, (_, k) => ({ x: x0 + Math.sin(k / 7 + seed) * 0.01 + k * 0.0012, y: y0 + Math.cos(k / 5) * 0.006 + random(k) * 0.0004, t: k * 8.333, pressure: 0.3 + random(k + 100) * 0.5, tiltX: Math.round(random(k + 200) * 40 - 20), tiltY: Math.round(random(k + 300) * 30), pointerType: 'pen' })),
  }
}
const TABLET_COLOR = '#d03030'

const run = async (kind) => {
  const fanote = kind === 'fanote'
  const extension = `.${kind}`
  const pack = async (famdText) => {
    const bytes = new TextEncoder().encode(famdText)
    if (!fanote) return bytes
    const written = await store.core.writeFanote({ kind: 'famd', title: 'x', created: AT, modified: new Date().toISOString(), generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': bytes, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
    return new Uint8Array(written.bytes)
  }
  const noteBytes = (title, points) => pack(famd.serializeFamd(`# ${title}\n\nMitschrift`, {
    schema: 'fanotes-famd-v1', updatedAt: AT, worksheets: [], paperStyle: 'lines',
    ink: { schemaVersion: 1, title, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: Array.from({ length: Math.round(points / POINTS_PER_STROKE) }, (_, index) => makeStroke(index + 1)) },
  }, 'v2'))
  const parse = async (bytes) => famd.parseFamd(Buffer.from(fanote ? await store.core.openFanote(new Uint8Array(bytes)).read('note.famd') : bytes).toString('utf8'))
  const strokesOf = async (bytes) => (await parse(bytes)).payload?.ink?.strokes ?? []

  const profile = createProfile(`ink-soon-${kind}-`, { syncAutomatic: true, experimentalFanoteFormat: fanote, syncDeviceName: 'Laptop' })
  const site = await startSite(profile.temporary)
  const front = await startSyncFront(site, profile.temporary)
  const user = `inksoon.${kind}.${Date.now().toString(36)}`

  // ── The other device ──
  const tabletFiles = new Map()
  const states = new Map()
  const secrets = new Map()
  const tablet = new SyncEngine(new SyncApi(site.origin))
  tablet.attach({
    async vaultId() { return 'vault-ink-soon-tablet' },
    async scan() { return [...tabletFiles.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = tabletFiles.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { tabletFiles.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: tabletFiles.get(file).mtimeMs } },
    async remove(file) { tabletFiles.delete(file) },
    async readState(id) { return states.get(id) ?? null },
    async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.1', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  await tablet.start()
  await tablet.createAccount({ username: user, password: PASSWORD })
  tablet.vaultSyncChanged()
  const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); if (state.status !== 'idle') throw new Error(`tablet: ${state.error}`) }
  await tabletSync()
  if (fanote) {
    await tablet.fanoteFormatStep('claim')
    await tablet.fanoteFormatStep('progress', { done: 0, total: 0 })
    await tablet.fanoteFormatStep('done')
  }
  const titles = SIZES.map((points) => `Heft ${points}`)
  for (const [index, title] of titles.entries()) tabletFiles.set(`${title}${extension}`, { bytes: await noteBytes(title, SIZES[index]), mtimeMs: Date.now() })
  tabletFiles.set(`Andere${extension}`, { bytes: await noteBytes('Andere', 60), mtimeMs: Date.now() })
  await tabletSync()

  fs.writeFileSync(path.join(profile.vault, 'Skript.pdf'), makePdf())

  const sent = (from = 0) => front.uploads.slice(from).filter((upload) => upload.status >= 200 && upload.status < 300)
  const copies = () => fs.readdirSync(profile.vault).filter((name) => name.includes('(Konflikt'))
  const app = launch(profile, front.args)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
    await sleep(500)
    await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
    const form = page.locator('form.sync-form').first()
    await form.locator('input[type=text]').first().fill(user)
    await form.locator('input[type=password]').first().fill(PASSWORD)
    await form.locator('button[type=submit]').click()
    await until(async () => (await page.locator('button', { hasText: 'Abmelden' }).count()) > 0, 'desktop signed in', 90_000)
    const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
    if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
    await page.keyboard.press('Escape')
    await until(() => [...titles, 'Andere'].every((title) => fs.existsSync(path.join(profile.vault, `${title}${extension}`))), 'download', 120_000)

    /** No note was sent for a while: what comes next belongs to the next thing done here. (The statistics go up every two minutes, about 1 KB.) */
    const quiet = async (ms = 12_000) => {
      const log = () => front.uploads.slice(-12).map((upload) => `${Math.round((Date.now() - upload.at) / 1000)} s ago ${upload.id.slice(0, 6)} ${upload.bytes} bytes`).join(', ')
      await until(() => Date.now() - (front.uploads.findLast((upload) => upload.bytes > 1536)?.at ?? 0) > ms, 'uploads come to rest', 150_000, 250).catch(() => { throw new Error(`uploads do not come to rest: ${log()}`) })
    }
    let strokeIndex = 0
    const draw = async () => {
      // In one band: drawing further down grows the drawing's frame, which rescales every stroke.
      const y = 600 + (strokeIndex % 3) * 8
      const x = 420 + (strokeIndex % 24) * 30
      strokeIndex += 1
      await page.mouse.move(x, y)
      await page.mouse.down()
      for (let step = 1; step <= 10; step += 1) await page.mouse.move(x + step * 2, y + (step % 2) * 3)
      await page.mouse.up()
    }
    /** The other device fetches whenever this one sent something, and notes when the n-th stroke was there. */
    const follow = (file) => {
      const arrivals = []
      let seen = front.uploads.length
      let running = true
      const loop = (async () => {
        while (running) {
          if (front.uploads.length > seen) {
            seen = front.uploads.length
            await tabletSync()
            const item = tabletFiles.get(file)
            arrivals.push({ at: Date.now(), strokes: item ? (await strokesOf(item.bytes)).length : 0 })
          }
          await sleep(150)
        }
      })()
      return { arrivals, count: () => arrivals.at(-1)?.strokes ?? 0, stop: async () => { running = false; await loop } }
    }
    if (PARTS.has('layers')) {
      const other = `Andere.famd`
      await until(() => front.uploads.some((upload) => upload.status === 200), 'the PDF is uploaded', 90_000)
      await openFile(page, 'Andere')
      const sheet = await page.evaluate(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 40
        canvas.height = 40
        const blob = await new Promise((resolve) => canvas.toBlob(resolve))
        return window.fanotes.importWorksheetFromData({ name: 'Bild.png', mimeType: 'image/png', bytes: new Uint8Array(await blob.arrayBuffer()) })
      })
      const ink = (title) => ({ schemaVersion: 1, title, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [makeStroke(7)] })
      const pdfInk = (id) => ({ id, title: 'Handschrift', noteRelativePath: 'Skript.pdf', drawingJson: JSON.stringify(ink('Handschrift')) })
      const sidePages = famd.serializeFamd('', { schema: 'fanotes-famd-v1', updatedAt: AT, worksheets: [], ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'Skript.pdf', updatedAt: AT, ink: [{ page: 1, width: 600, height: 800, ink: ink('Seite') }] } }, 'v1')
      /** The save itself, as the editor of that layer does it; the sync has to follow without any other trigger. */
      const saves = async (name, where, work, given) => {
        await quiet()
        const mark = front.uploads.length
        await where.evaluate(work, given)
        const saved = Date.now()
        const sentAt = await until(() => sent(mark)[0]?.at, `${name} is uploaded`, 75_000, 100).catch(() => 0)
        const wait = sentAt ? Math.round((sentAt - saved) / 100) / 10 : Infinity
        rows.push({ note: kind, phase: name, waits: String(wait) })
        ok(`${kind}: ${name} starts a sync`, wait <= 10, `${wait} s`)
      }
      await saves('a text box', page, ([note, at]) => window.fanotes.mergeNoteTextFields(note, { upserts: [{ id: 'tf-check', page: 1, x: 0.2, y: 0.2, width: 0.3, fontSize: 16, text: 'Kasten', updatedAt: at }], deletes: [] }), [other, new Date().toISOString()])
      await saves('a highlight', page, (note) => window.fanotes.writeNoteAnnotations(note, [{ id: 'an-check', kind: 'stamp', stamp: 'check', page: 1, x: 0.3, y: 0.3, size: 24 }]), other)
      await saves('a moved worksheet', page, (document) => window.fanotes.saveWorksheet({ ...document, title: 'Bild verschoben' }), sheet)
      await saves('ink on a PDF', page, (payload) => window.fanotes.saveDrawing(payload), pdfInk('pdf-ink-check'))
      await saves('pages beside a PDF', page, (source) => window.fanotes.writePdfSidePages('Skript.pdf', source), sidePages)
      // The book in its own window has no sync engine: the main window has to hear of the save.
      await page.evaluate(() => window.fanotes.openSubjectBookPopout('Skript.pdf'))
      const book = await until(() => browser.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().includes('#subject-book=')), 'the book window', 30_000)
      await book.waitForFunction(() => Boolean(window.fanotes), null, { timeout: 30_000 })
      await saves('ink in the book window', book, (payload) => window.fanotes.saveDrawing(payload), { ...pdfInk('pdf-ink-check'), drawingJson: JSON.stringify({ ...ink('Handschrift'), strokes: [makeStroke(7), makeStroke(8)] }) })
      await page.evaluate(() => window.fanotes.closeSubjectBookPopout())
      await sleep(1000)
    }
    const pen = page.locator('button[aria-label="Stift"]').first()

    for (const [index, title] of titles.entries()) {
      const file = `${title}${extension}`
      const points = SIZES[index]
      if (!['rest', 'writing', 'both'].some((part) => PARTS.has(part))) break
      await openFile(page, title)
      await page.waitForSelector('.cm-content', { timeout: 60_000 })
      await pen.click()
      await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 30_000 })
      await sleep(1500)
      // The first stroke makes the drawing this device's own (its ink record in the vault); it is not measured.
      await draw()
      let expected = (await strokesOf(tabletFiles.get(file).bytes)).length + 1
      const label = `${kind} ${points}`
      const first = follow(file)
      await until(() => first.count() >= expected, 'the first stroke', 150_000).catch(() => {})
      await first.stop()
      if (PARTS.has('rest')) {
        const waits = []
        // After a break (more than a minute for a big note) the size does not matter; the two strokes that follow soon after an upload
        // may have to keep the gap that a big note gets.
        const limits = points > 10_000 ? [20, 75, 75] : [10, 14, 14]
        for (const turn of limits.keys()) {
          await quiet(turn || points <= 10_000 ? 12_000 : 62_000)
          const other = follow(file)
          await draw()
          const lifted = Date.now()
          expected += 1
          await until(() => other.count() >= expected, 'the stroke arrives', 150_000).catch(() => {})
          waits.push(other.count() >= expected ? Math.round((Date.now() - lifted) / 100) / 10 : Infinity)
          await other.stop()
        }
        rows.push({ note: label, phase: 'rest', waits: waits.join(' / ') })
        ok(`${label}: a stroke is on the other device a few seconds after the pen rests`, waits.every((wait, turn) => wait <= limits[turn]), `${waits.join(' / ')} s`)
      }
      if (PARTS.has('writing')) {
        await quiet()
        const other = follow(file)
        const mark = front.uploads.length
        const drawn = []
        await page.evaluate(() => {
          window.__tasks = []
          window.__taskObserver ??= new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__tasks.push(Math.round(entry.duration)) })
          window.__taskObserver.observe({ type: 'longtask' })
        })
        const started = Date.now()
        // Words of six quick strokes with a second between them: the pen never rests for long.
        while (Date.now() - started < WRITE_SECONDS * 1000) {
          await draw()
          expected += 1
          drawn.push({ at: Date.now(), count: expected })
          await sleep(drawn.length % 6 ? 220 : 1300)
        }
        const ended = Date.now()
        // Saving a big note takes tasks of its own; a sync must not add to them (check-sync-ink-stalls has the limit).
        const tasks = await page.evaluate(() => { window.__taskObserver.disconnect(); return window.__tasks })
        const during = sent(mark)
        await until(() => other.count() >= expected, 'the last word arrives', 150_000).catch(() => {})
        const last = Math.round((Date.now() - ended) / 100) / 10
        await other.stop()
        const wait = Math.max(...drawn.map((stroke) => ((other.arrivals.find((arrival) => arrival.strokes >= stroke.count)?.at ?? Infinity) - stroke.at) / 1000))
        const minutes = (ended - started) / 60_000
        const megabytes = during.reduce((sum, upload) => sum + upload.bytes, 0) / 1024 / 1024
        rows.push({ note: label, phase: 'writing', strokes: drawn.length, 'longest wait s': Math.round(wait), 'after the end s': last, 'files/min': Math.round(during.filter((upload) => upload.file).length / minutes * 10) / 10, 'longest task ms': Math.max(0, ...tasks), 'tasks over 100 ms': tasks.filter((ms) => ms > 100).length, 'MB/min': Math.round(megabytes / minutes * 100) / 100, 'sizes KB': during.filter((upload) => upload.bytes > 1024).map((upload) => Math.round(upload.bytes / 1024)).join(' ') })
        console.log(JSON.stringify(rows.at(-1)))
        // A chunked file counts as one upload: its bytes are added up.
        const perFile = new Map()
        for (const upload of sent(mark)) {
          const list = perFile.get(upload.id) ?? perFile.set(upload.id, [{ at: 0, bytes: 0 }]).get(upload.id)
          list.at(-1).bytes += upload.bytes
          if (upload.file) { list.at(-1).at = upload.at; list.push({ at: 0, bytes: 0 }) }
        }
        const tooSoon = [...perFile.values()].flatMap((list) => list.filter((upload) => upload.at).flatMap((upload, at, all) => {
          const gap = all[at + 1] ? (all[at + 1].at - upload.at) / 1000 : Infinity
          const least = Math.min(60, Math.max(10, upload.bytes / 1024 / 1024 / 8 * 60))
          return gap < least * 0.9 ? [`${Math.round(upload.bytes / 1024)} KB, the next ${Math.round(gap)} s later`] : []
        }))
        ok(`${label}: the same file is not sent again and again`, !tooSoon.length, tooSoon.join('; '))
        ok(`${label}: someone who writes on is seen on the other device meanwhile`, wait <= (points > 10_000 ? 75 : 45), `longest wait ${Math.round(wait)} s`)
        // The drawing record (what the web version shows) goes up less often than the note, but it does follow.
        const record = () => [...tabletFiles].some(([name, item]) => /^\.fanotes\/assets\/.*\.json$/u.test(name) && JSON.parse(Buffer.from(item.bytes).toString('utf8')).strokes?.length === expected)
        const recordThere = await until(async () => { await tabletSync(); return record() }, 'the drawing record', 90_000, 1000).catch(() => false)
        ok(`${label}: the drawing record follows with the same strokes`, recordThere)
        ok(`${label}: no stroke is lost while writing`, other.count() === expected, `${other.count()} of ${expected}`)
      }
      if (PARTS.has('both')) {
        await quiet()
        const item = tabletFiles.get(file)
        const note = await parse(item.bytes)
        const strokes = note.payload.ink.strokes
        const added = { ...makeStroke(999_000 + index, TABLET_COLOR), id: `tablet-${index}` }
        tabletFiles.set(file, { bytes: await pack(famd.serializeFamd(note.markdown, { ...note.payload, updatedAt: new Date().toISOString(), ink: { ...note.payload.ink, strokes: [...strokes, added] } }, 'v2')), mtimeMs: Date.now() })
        const refusedBefore = front.uploads.filter((upload) => upload.status === 409).length
        await Promise.all([tabletSync(), (async () => { for (let turn = 0; turn < 5; turn += 1) { await draw(); await sleep(2500) } })()])
        expected += 6
        await sleep(6000)
        // No common version is stored of an archive with more than 6 MB of text (fanoteMerge.ts): it is kept twice instead.
        const tooBig = fanote && Buffer.byteLength(famd.serializeFamd(note.markdown, note.payload, 'v2')) > 6 * 1024 * 1024
        const here = async (name) => strokesOf(fs.readFileSync(path.join(profile.vault, name)))
        // A note that another device changed meanwhile waits until it is left (it is busy in pen mode), then it is merged.
        await pen.click()
        await openFile(page, 'Andere')
        const agreed = await until(async () => {
          await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
          await sleep(1500)
          await tabletSync()
          const mine = await here(file)
          if (tooBig) {
            // The note keeps the tablet's version (its stroke, none of the last five drawn here), the copy beside it this one.
            const kept = await Promise.all(copies().map(here))
            return kept.length === 1 && kept[0].length === expected - 1 && mine.length === expected - 5 && mine.some((stroke) => stroke.color === TABLET_COLOR)
          }
          const there = await strokesOf(tabletFiles.get(file).bytes)
          return there.length === expected && mine.length === expected && mine.some((stroke) => stroke.color === TABLET_COLOR)
        }, 'both devices agree', 90_000).catch(() => false)
        const refused = front.uploads.filter((upload) => upload.status === 409).length - refusedBefore
        rows.push({ note: label, phase: 'both', refused, copies: copies().length })
        ok(`${label}: the other device draws in the open note: ${tooBig ? 'too big to merge, every stroke is kept' : 'one note with every stroke'}`, agreed && copies().length === (tooBig ? 1 : 0), `${(await Promise.all([file, ...copies()].map(here))).map((list) => list.length).join(' and ')} of ${expected} strokes, ${refused} refused, ${copies().length} copies`)
      } else await pen.click()
      await sleep(1000)
    }
  } finally {
    await stop(app, browser)
    await front.stop()
    await site.stop()
    profile.dispose()
  }
}

if (['rest', 'writing', 'both', 'layers'].some((part) => PARTS.has(part))) for (const kind of KINDS) await run(kind)
await vite.close()
console.table(rows)
if (failed() && !REPORT) { console.log(`ink sync soon: ${failed()} failed`); process.exit(1) }
console.log(REPORT ? 'ink sync soon: report only' : 'ink sync soon: ok')
process.exit(0)
