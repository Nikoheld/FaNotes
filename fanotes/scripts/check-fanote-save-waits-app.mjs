// Saves while the conversion works on their note, in the real app (docs/FANOTE_FORMAT.md 11.3): the archive is written and
// the old PDF is about to go, held there by the test. Handwriting, side pages and text boxes saved at that moment wait and
// then go into the archive; the app says "saved" only after that, and a quit waits too. Without the lock they were
// written beside the archive as a loose `.famd`, which nobody shows with the PDF.
// The last part has nothing to do with the conversion: a stroke on the PDF of an archive, and a quit long before the
// working copy is packed by itself (10 s idle), with the timings of a release.
// Electron under Xvfb, temp profile, synthetic vault. Needs `npx vite build` first.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, describeApp, dismissNotices, launch, makePdf, openFile, quit, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const { parseFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const FAST = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()

const notesIn = (vault) => fs.readdirSync(vault).filter((name) => !name.startsWith('.')).sort()
const payloadIn = async (vault, entry) => {
  const read = await store.readFanoteFile(path.join(vault, 'Skript.fanote')).catch(() => null)
  return read?.archive.names.includes(entry) ? parseFamd(await read.archive.readText(entry)).payload : null
}
/** Starts the app with one old PDF and returns when its conversion stands right before the delete of the PDF. */
const heldApp = async (name) => {
  const profile = createProfile(`fanotes-save-waits-${name}-`, { experimentalFanoteFormat: true })
  const file = path.join(profile.vault, 'Skript.pdf')
  fs.writeFileSync(file, makePdf(['[0 0 595 842]'], 'Skript'))
  fs.utimesSync(file, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000))
  process.env.FANOTES_TEST_HOLD_DELETE = file
  process.env.FANOTES_FANOTE_TEST_TIMINGS = FAST
  const sign = path.join(path.dirname(profile.dialogs), 'Skript.pdf')
  const app = launch(profile)
  const { browser, page } = await connect(app)
  await until(() => fs.existsSync(`${sign}.held`), 'the conversion at the delete of the PDF', 90_000)
  return { profile, app, browser, page, go: () => fs.writeFileSync(`${sign}.go`, '') }
}
const penStroke = async (page) => {
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  await sleep(800)
  const box = await page.locator('[data-pdf-page="1"]').boundingBox()
  await page.mouse.move(box.x + 120, box.y + 160)
  await page.mouse.down()
  for (let step = 1; step <= 16; step += 1) await page.mouse.move(box.x + 120 + step * 10, box.y + 160 + (step % 2) * 6)
  await page.mouse.up()
}
const part = async (name, body) => {
  let state = null
  try {
    state = await heldApp(name)
    await body(state)
  } catch (error) {
    ok(`${name}: ran through`, false, String(error?.stack || error))
    if (state) console.log(describeApp(state.app))
  } finally {
    if (state) { state.go(); await stop(state.app, state.browser); state.profile.dispose() }
  }
}

await part('calls', async ({ profile, page, go }) => {
  await page.evaluate(() => {
    const stamp = '2026-01-05T10:00:00.000Z'
    const drawing = (id) => ({ schemaVersion: 1, id, title: 'Handschrift', createdAt: stamp, updatedAt: stamp, searchTranscript: '', sourceWidth: 900, sourceHeight: 1273, paperStyle: 'blank', strokes: [{ id: `${id}-1`, tool: 'pen', color: '#112233', baseWidth: 3, points: [{ x: 0.1, y: 0.2, pressure: 0.5, t: 0 }, { x: 0.3, y: 0.25, pressure: 0.5, t: 9 }] }] })
    const api = window.fanotes
    window.waiting = {}
    const watch = (what, call) => { window.waiting[what] = 'waits'; call.then(() => { window.waiting[what] = 'saved' }, (error) => { window.waiting[what] = String(error) }) }
    watch('handwriting', api.saveDrawing({ id: 'ink-save-waits', title: 'Handschrift', drawingJson: JSON.stringify(drawing('ink-save-waits')), noteRelativePath: 'Skript.pdf' }))
    watch('text boxes', api.writeNoteTextFields('Skript.pdf', [{ id: 'box-1', page: 1, x: 0.2, y: 0.2, width: 0.4, fontSize: 16, text: 'wartet', updatedAt: 1 }]))
  })
  const states = () => page.evaluate(() => window.waiting)
  await sleep(2_000)
  const held = await states()
  ok('saves wait while the conversion works on their note', Object.values(held).every((value) => value === 'waits'), JSON.stringify(held))
  ok('nothing is written beside the archive', !fs.existsSync(path.join(profile.vault, 'Skript.famd')), notesIn(profile.vault).join(', '))
  go()
  await until(async () => Object.values(await states()).every((value) => value !== 'waits'), 'answers', 20_000).catch(() => undefined)
  ok('then they are all saved', Object.values(await states()).every((value) => value === 'saved'), JSON.stringify(await states()))
  const payload = await until(async () => { const found = await payloadIn(profile.vault, 'note.famd'); return found?.ink?.strokes?.length && found.textFields?.length ? found : null }, 'the archive with both', 20_000).catch(() => null)
  ok('the handwriting and the text box are in the archive of the PDF', payload?.ink.strokes.length === 1 && payload.textFields[0].text === 'wartet', notesIn(profile.vault).join(', '))
  ok('one note, no second one', notesIn(profile.vault).join() === 'Skript.fanote', notesIn(profile.vault).join(', '))
})

await part('pen', async ({ profile, app, page, go }) => {
  await dismissNotices(page)
  await openFile(page, 'Skript')
  await waitPdfRendered(page)
  await penStroke(page)
  // Longer than the autosave of the pen: the save is on its way and waits.
  await sleep(4_000)
  ok('a stroke drawn meanwhile is not written beside the archive', !fs.existsSync(path.join(profile.vault, 'Skript.famd')), notesIn(profile.vault).join(', '))
  void quit(app, page)
  await sleep(3_000)
  ok('the app does not quit while the stroke waits', app.child.exitCode === null)
  go()
  const gone = await until(() => app.child.exitCode !== null, 'the end of the app', 30_000).then(() => true, () => false)
  ok('it quits once the stroke is saved', gone)
  const payload = await payloadIn(profile.vault, 'note.famd')
  ok('the stroke is in the archive of the PDF', payload?.ink?.strokes?.length === 1, JSON.stringify({ files: notesIn(profile.vault), strokes: payload?.ink?.strokes?.length ?? null }))
  ok('one note, no second one', notesIn(profile.vault).join() === 'Skript.fanote', notesIn(profile.vault).join(', '))
})

// Drawn and quit at once ------------------------------------------------------------------------------------------------
for (const wait of [0, 1_500]) {
  const label = `quit ${wait ? 'after the autosave' : 'at once'}`
  delete process.env.FANOTES_TEST_HOLD_DELETE
  delete process.env.FANOTES_FANOTE_TEST_TIMINGS
  const profile = createProfile('fanotes-save-waits-quit-', { experimentalFanoteFormat: true })
  const { bytes } = await store.core.writeFanote({
    kind: 'pdf', title: 'Skript', created: '2026-01-05T08:00:00.000Z', modified: '2026-01-05T08:00:00.000Z', generator: store.generatorFor('2026.12.1'),
    entries: new Map([['document.pdf', new Uint8Array(makePdf(['[0 0 595 842]'], 'Skript'))], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  })
  fs.writeFileSync(path.join(profile.vault, 'Skript.fanote'), bytes)
  let app = null
  let browser = null
  try {
    app = launch(profile)
    let page
    ;({ browser, page } = await connect(app))
    await dismissNotices(page)
    await openFile(page, 'Skript')
    await waitPdfRendered(page)
    await penStroke(page)
    const drawn = Date.now()
    await sleep(wait)
    await quit(app, page)
    const seconds = (Date.now() - drawn) / 1000
    ok(`${label}: the app is gone before the archive would be written by itself`, app.child.exitCode !== null && seconds < 10, `${seconds.toFixed(1)} s after the stroke`)
    const after = await payloadIn(profile.vault, 'note.famd')
    ok(`${label}: the stroke is in the archive`, after?.ink?.strokes?.length === 1, `strokes ${after?.ink?.strokes?.length ?? null}, ${notesIn(profile.vault).join(', ')}`)
    await stop(app, browser)
    app = launch(profile)
    ;({ browser, page } = await connect(app))
    await openFile(page, 'Skript')
    await waitPdfRendered(page)
    const shown = await until(() => page.evaluate(() => window.fanotes.readFamdInk('Skript.pdf')).then((ink) => JSON.stringify(ink ?? '').includes('points')), 'the stroke after the restart', 20_000).then(() => true, () => false)
    ok(`${label}: after a restart the stroke is there`, shown && notesIn(profile.vault).join() === 'Skript.fanote', notesIn(profile.vault).join(', '))
  } catch (error) {
    ok(`${label}: ran through`, false, String(error?.stack || error))
    if (app) console.log(describeApp(app))
  } finally {
    if (app) await stop(app, browser)
    profile.dispose()
  }
}

if (failed()) { console.log(`${failed()} check(s) failed`); process.exit(1) }
console.log('saves wait for the conversion in the app: all checks passed')
process.exit(0)
