// The board of an open note is never made again under the pen (2026-12-23: right after a save that had put another device's
// strokes and mine together, the app made the board again while the next stroke was being drawn, and that stroke was gone).
// A page the open board cannot take in place (a stroke erased by the other device, any change of a PDF note) waits until the
// hand is off the sheet and what was drawn is saved, and is then read again.
//   1. strokes one after the other, right after a merged save
//   2. an arrival from the sync while a long stroke is drawn
//   3. the same while the eraser is down
// For a handwritten note and for a PDF note. The other device is injected below the sync layer: the file is written into the vault.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, dismissNotices, launch, makePdf, openFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : ''
if (skip) { console.log(`ink pen down electron: skipped (${skip})`); process.exit(77) }

const AT = '2026-11-01T08:00:00.000Z'
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const GENERATOR = { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
process.env.FANOTES_FANOTE_MIGRATION = '1'
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')

let strokeSeed = 1
const makeStroke = (tag) => {
  const seed = strokeSeed++
  const random = (n) => { const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return value - Math.floor(value) }
  const x0 = 0.05 + random(1) * 0.8
  const y0 = 0.02 + random(2) * 0.95
  return { id: `${tag}-${seed}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 60 }, (_, k) => ({ x: x0 + Math.sin(k / 7 + seed) * 0.01 + k * 0.0012, y: y0 + Math.cos(k / 5) * 0.006 + random(k) * 0.0004, t: k * 8.333, pressure: 0.3 + random(k + 100) * 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }
}
// Enough strokes that a save goes through the worker, where it can be held.
const many = (tag) => Array.from({ length: 330 }, () => makeStroke(tag))
/** The preview counts as current (its source is the content hash), so the app does not render it again. */
const packed = async (kind, title, entries) => {
  const listed = Object.fromEntries(Object.entries(entries).map(([name, bytes]) => [name, { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength }]))
  const source = await store.core.fanoteContentHash(listed)
  return new Uint8Array((await store.core.writeFanote({ kind, title, created: AT, modified: new Date().toISOString(), generator: GENERATOR, entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source } })).bytes)
}
const enc = (text) => new TextEncoder().encode(text)
const problems = []
const check = (label, pass, detail = '') => { console.log(`${pass ? 'PASS' : 'FAIL'}: ${label}${detail ? ` (${detail})` : ''}`); if (!pass) problems.push(`${label} ${detail}`) }

const profile = createProfile('ink-pen-down-', { experimentalFanoteFormat: true, shapeSnapSensitivity: 0 })
const hold = `${profile.dialogs}.hold-compose`
const heldCompose = `${profile.dialogs}.held-compose`
const onDisk = (file) => path.join(profile.vault, file)
//   INK_PEN_NOTES=pdf | handwritten  only that note
const NOTES = [
  { file: 'Handschrift/Heft gross.fanote', name: 'Heft gross', label: 'handwritten note' },
  { file: 'Handschrift/Skript.fanote', name: 'Skript', label: 'PDF note', pdf: true },
]
const chosen = NOTES.filter((note) => !process.env.INK_PEN_NOTES || note.label.toLowerCase().startsWith(process.env.INK_PEN_NOTES))
assert.ok(chosen.length, 'INK_PEN_NOTES is pdf or handwritten')
fs.mkdirSync(onDisk('Handschrift'), { recursive: true })
fs.writeFileSync(onDisk(NOTES[0].file), await packed('famd', 'Heft gross', { 'note.famd': enc(famd.serializeFamd('# Heft\n\nZeile eins', { schema: 'fanotes-famd-v1', updatedAt: AT, ink: { schemaVersion: 1, title: 'Heft', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: many('basis') }, worksheets: [], paperStyle: 'lines' }, 'v2')) }))
fs.writeFileSync(onDisk(NOTES[1].file), await packed('pdf', 'Skript', { 'document.pdf': new Uint8Array(makePdf(['[0 0 595 842]'], 'Skript')) }))

const entriesOf = async (file) => {
  const { archive } = await store.readFanoteFile(onDisk(file))
  const entries = Object.fromEntries(await archive.readAll())
  delete entries['preview.pdf']
  return entries
}
// A stroke drawn in the app has no id, and the pieces the eraser leaves of one all keep its id: so a stroke is known by its id
// and the times of its first and last point. Its place says nothing: a page that grew has moved every stroke.
const known = new Map()
const named = (strokes) => strokes.map((stroke) => {
  const times = [stroke.points[0].t, stroke.points.at(-1).t]
  const id = stroke.id ?? 'own'
  if (!known.has(id)) known.set(id, [])
  const seen = known.get(id)
  let index = seen.findIndex((other) => other.every((time, k) => Math.abs(time - times[k]) < 0.5))
  if (index < 0) index = seen.push(times) - 1
  return stroke.id && !index ? id : `${id}#${index}`
})
const inkOnDisk = async (file) => {
  const source = (await entriesOf(file))['note.famd']
  return source ? famd.parseFamd(Buffer.from(source).toString('utf8')) : null
}
const strokesOnDisk = async (file) => (await inkOnDisk(file).catch(() => null))?.payload?.ink?.strokes ?? []
const idsOnDisk = async (file) => named(await strokesOnDisk(file))

const app = launch(profile, [])
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => { window.__beautifyTest = true; window.__inkExternalTrace = [] })
  const boardIds = async () => named(await page.evaluate(() => (window.__beautifyStrokes?.() ?? []).map((stroke) => ({ id: stroke.id, points: [stroke.points[0], stroke.points.at(-1)] }))))
  const trace = () => page.evaluate(() => window.__inkExternalTrace.slice(-8))
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.4, tangentialPressure: 0, tiltX: 0, tiltY: 0 })
  const sameSet = (left, right) => left.length === right.length && new Set(left).size === left.length && left.every((id) => right.includes(id))
  /** The board element of now, to be recognised later. */
  const markBoard = () => page.evaluate(() => { document.querySelector('.lw-drawing-board').dataset.samePen = '1' })
  const isMarked = () => page.evaluate(() => document.querySelector('.lw-drawing-board')?.dataset.samePen === '1')

  for (const note of chosen) {
    const { file, label } = note
    const conflictCopies = () => fs.readdirSync(path.dirname(onDisk(file))).filter((name) => name.startsWith(path.basename(file, '.fanote')) && name.includes('(Konflikt')).map((name) => `${path.dirname(file)}/${name}`)
    /** The other device: the page as it is in the file, changed, whole archive renamed over (what the sync does), then reported. */
    const arrive = async (change) => {
      const parsed = await inkOnDisk(file)
      const entries = { ...(await entriesOf(file)), 'note.famd': enc(famd.serializeFamd(parsed.markdown, { ...parsed.payload, updatedAt: new Date().toISOString(), ink: { ...parsed.payload.ink, strokes: change(parsed.payload.ink.strokes) } }, 'v2')) }
      const target = onDisk(file)
      fs.writeFileSync(`${target}.part`, await packed(note.pdf ? 'pdf' : 'famd', path.basename(file, '.fanote'), entries))
      fs.renameSync(`${target}.part`, target)
      // The app's open copy takes the file within its next look (2 s).
      await sleep(3000)
      await page.evaluate((changed) => window.__injectRemoteChange({ written: [changed], removed: [] }), file)
    }
    await openFile(page, note.name, 'Handschrift')
    if (note.pdf) await waitPdfRendered(page)
    await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 60_000 })
    await sleep(3000)
    if (await page.locator('.lw-drawing-board.is-input-active').count() === 0) { await page.locator('button[aria-label="Stift"]').first().click(); await sleep(1500) }
    // The app remembers the tool: after the first note that is the eraser.
    await page.locator('button[data-ink-tool="write"]').first().click()
    await until(() => page.evaluate(() => document.querySelector('button[data-ink-tool="write"]')?.getAttribute('aria-pressed') === 'true'), `${label}: the pen is chosen`, 10_000)
    await sleep(500)
    const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
    known.clear()
    let lane = 0
    /** One stroke. `during` runs while the pen is down and keeps moving (a still pen ends its stroke). */
    const draw = async (during = null) => {
      const x = box.x + box.width / 2 - 260 + (Math.floor(lane / 8) % 2) * 260
      const y = 330 + (lane % 8) * 46
      lane += 1
      const at = (i) => [x + i * 9 + (i % 2 ? 7 : -7), y + (i % 3) * 11 + (i % 5) * 3]
      await pen('mousePressed', x, y)
      for (let i = 1; i <= 12; i += 1) { await pen('mouseMoved', ...at(i)); await sleep(16) }
      if (during) {
        let done = false
        const work = during().finally(() => { done = true })
        for (let w = 0; !done; w += 1) { await pen('mouseMoved', x + 108 + (w % 2 ? 24 : -24), y + 12 + (w % 3) * 18); await sleep(60) }
        await work
      }
      for (let i = 13; i <= 20; i += 1) { await pen('mouseMoved', ...at(i)); await sleep(16) }
      await pen('mouseReleased', x + 180, y)
    }
    const settled = async (what, test) => {
      await until(async () => { const [shown, stored] = [await boardIds(), await idsOnDisk(file)]; return sameSet(shown, stored) && test(shown) }, what, 60_000, 300).catch(() => undefined)
      await sleep(2000)
      return { shown: await boardIds(), stored: await idsOnDisk(file) }
    }

    if (note.pdf) {
      await draw()
      await until(async () => (await idsOnDisk(file)).length === 1, 'the first stroke on the PDF is saved', 60_000, 300).catch(async (error) => { console.log(`the board has ${JSON.stringify(await boardIds())}, the archive ${Object.keys(await entriesOf(file))}`); throw error })
      const added = many('basis')
      await arrive((strokes) => [...strokes, ...added])
    }
    const count = note.pdf ? 331 : 330
    await until(async () => (await boardIds()).length === count, `${label}: the page on the board`, 90_000, 200)
    await sleep(3000)
    const own = new Set()
    /** For a failure: which strokes only the board or only the file has. */
    const apart = ({ shown, stored }) => `only on the board ${JSON.stringify(shown.filter((id) => !stored.includes(id)).slice(0, 9))}, only in the file ${JSON.stringify(stored.filter((id) => !shown.includes(id)).slice(0, 9))}`
    const start = new Set(await boardIds())
    const collect = async () => { for (const id of await boardIds()) if (!start.has(id) && !id.startsWith('tablet')) own.add(id) }

    /** The page box of the board and of the file, for the log. */
    const pageBoxes = async () => { const ink = (await inkOnDisk(file))?.payload?.ink; return { board: await page.evaluate(() => window.__beautifyPage?.()), file: [ink?.sourceWidth, ink?.sourceHeight, ink?.sourceOriginX, ink?.sourceOriginY, ink?.pdfLayout] } }
    const boxes = await pageBoxes()

    // ── 1. right after a save that put both together ──
    const [T1, gone1] = [makeStroke('tablet'), [...start][7]]
    fs.writeFileSync(hold, '1')
    await draw()
    await collect()
    await until(() => fs.existsSync(heldCompose), 'the ink save is held', 30_000, 20)
    await arrive((strokes) => [...strokes.filter((stroke) => stroke.id !== gone1), T1])
    fs.rmSync(heldCompose)
    for (let turn = 0; turn < 6; turn += 1) { await draw(); await collect(); await sleep(120) }
    await collect()
    const first = await settled('scene 1', (ids) => conflictCopies().length || (ids.includes(T1.id) && !ids.includes(gone1)))
    check(`${label}: every stroke drawn right after a merged save is on the board and in the file`, own.size === 7 && [...own].every((id) => first.shown.includes(id) && first.stored.includes(id)), `${own.size} of 7 seen, ${[...own].filter((id) => first.shown.includes(id)).length} on the board, ${[...own].filter((id) => first.stored.includes(id)).length} in the file; ${JSON.stringify(await trace())}`)
    // A PDF page whose column or box is another one than in the file is not put together: the other version is kept as a copy.
    const copies = conflictCopies()
    const inCopy = note.pdf && copies.length === 1 && (await idsOnDisk(copies[0])).includes(T1.id)
    console.log(`${label}: the other device's change was ${inCopy ? 'kept as a conflict copy' : 'put into the page'}; the page ${JSON.stringify(boxes)}, now ${JSON.stringify(await pageBoxes())}`)
    check(`${label}: and the other device's change came once the pen was up`, (inCopy || (first.shown.includes(T1.id) && !first.shown.includes(gone1))) && sameSet(first.shown, first.stored) && first.shown.length === count + 7, `${first.shown.length} on the board, ${first.stored.length} in the file, ${count + 7} expected; ${apart(first)}`)

    // ── 2. an arrival from the sync while a stroke is drawn ──
    // A handwritten note takes added strokes in place, so there one is erased as well; a PDF note takes no change in place.
    await sleep(12_000)
    const before = first.shown.length
    const [T2, gone2] = [makeStroke('tablet'), note.pdf ? null : [...start][9]]
    await markBoard()
    let kept = null
    await draw(async () => { await arrive((strokes) => [...strokes.filter((stroke) => stroke.id !== gone2), T2]); await sleep(3000); kept = await isMarked() })
    await sleep(200)
    await collect()
    check(`${label}: a page that arrives under the pen does not make the board again`, kept === true, JSON.stringify(await trace()))
    const expected = before + 2 - (gone2 ? 1 : 0)
    const second = await settled('scene 2', (ids) => ids.includes(T2.id) && ids.length === expected)
    check(`${label}: the long stroke is on the board and in the file`, own.size === 8 && [...own].every((id) => second.shown.includes(id) && second.stored.includes(id)), `${own.size} of 8 seen, ${[...own].filter((id) => second.stored.includes(id)).length} in the file`)
    check(`${label}: and what arrived meanwhile came after the lift`, second.shown.includes(T2.id) && !second.shown.includes(gone2) && sameSet(second.shown, second.stored) && second.shown.length === expected, `${second.shown.length} on the board, ${second.stored.length} in the file, ${expected} expected; ${apart(second)}`)

    // ── 3. the same with the eraser down, over my strokes ──
    await sleep(12_000)
    await page.locator('.lw-drawing-board').first().evaluate((element) => element.focus({ preventScroll: true }))
    await page.locator('button[aria-label^="Radierer"], button[title^="Radierer"]').first().click()
    await sleep(500)
    const T3 = makeStroke('tablet')
    const gone3 = [...start][11]
    await markBoard()
    lane = 0
    await draw(async () => { await arrive((strokes) => [...strokes.filter((stroke) => stroke.id !== gone3), T3]); await sleep(1500); kept = await isMarked() })
    const erased = new Set(second.shown.filter((id) => id !== gone3))
    await sleep(300)
    for (const id of await boardIds()) erased.delete(id)
    check(`${label}: nor does one under the eraser`, kept === true && erased.size > 0, `${erased.size} strokes erased; ${JSON.stringify(await trace())}`)
    const third = await settled('scene 3', (ids) => ids.includes(T3.id))
    check(`${label}: what was erased stays erased, what arrived is there`, third.shown.includes(T3.id) && !third.shown.includes(gone3) && ![...erased].some((id) => third.shown.includes(id)) && sameSet(third.shown, third.stored), `arrived ${third.shown.includes(T3.id)}, erased there and still here ${third.shown.includes(gone3)}, come back ${[...erased].filter((id) => third.shown.includes(id)).length}; ${third.shown.length} on the board, ${third.stored.length} in the file; ${apart(third)}`)
    check(`${label}: no other conflict copy`, conflictCopies().length === copies.length && (note.pdf || !copies.length), `${conflictCopies().length}`)
  }
} catch (error) {
  console.log(app.output().split('\n').filter((line) => /fanote|FaNotes:|rror/u.test(line)).slice(-15).join('\n'))
  throw error
} finally {
  await stop(app, browser)
  profile.dispose()
  await vite.close()
}
assert.deepEqual(problems, [], 'no board is made again under the pen')
console.log('ink pen down electron: ok')
process.exit(0)
