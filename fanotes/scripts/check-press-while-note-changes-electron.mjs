// The real desktop app (Electron under Xvfb, temp profile, made-up notes): a stroke belongs to the note that was on the screen when the pen
// came down. Another note is opened; the window is held at the moment it has become the open one but is not painted yet, and a real pen press
// comes in there. It goes to the note that was seen, is in that note's file within 3 s without opening it again and without a message, exactly
// once and where it was drawn, and is never put on the note that nobody saw. `early`: before the new note is in the document; `late`: it is,
// but its first frame is still to come.
//   md, pdf, fanote   a handwritten note, a PDF and a `.fanote` are left for a note with the pen and for one with the keyboard, early and late
//   again, again-pdf, again-fanote   opened again at five moments of those seconds, and while the save hangs, and written on: both strokes, once
//   undo       opened again, undo takes back that stroke, then the one before it
//   bare, bare-other   a note without handwriting so far; another device makes its first handwriting in that moment
//   boxes      the page had grown on the screen only: a text box on it stays where it is seen
//   side       a PDF with blank pages beside it: a stroke on the PDF and one beside it, each in its file
//   half       the pen lifts long after the new note is shown: the whole stroke is on the old one
//   painted    (a guard) a press after the first frame belongs to the new note
//   picture    the new note comes as its picture first
//   pane       the note in the second pane is replaced by another one, and the pane is shut
//   closed     the tab of the note is closed
//   renamed, changed, trashed   while the save is under way: it follows the name, joins the stroke of another device, goes into the trash along
//   unread     the page of the note that is left was not read yet: only then the stroke waits for its note, and that is said
//   fail, fail-pdf, heals   the disk refuses: it is said, closing asks, the next start has it; or it is saved once the disk is back
//   reset      the app data is reset while the disk refuses: that stops, and the stroke is still there
//   quit, quit-pdf, quit-pen   the app is closed at once, also with the pen still down: the stroke is written first
//   list-pen, list-mouse, double   a narrow window, the list of notes over the sheet: a press on the list is one on the list
//   trash-open, trash-missing, removed   the open note goes into the trash, its files are gone already, another device deleted it: the stroke is kept as a copy, not put on the next note
//   finger, finger-pans   a finger, where it draws and where only the pen does
//   no-lift, no-word, rests   the lift never comes (a hover, silence); or the pen only rested and writes on
//   replaced, replaced-closed, replaced-gone   another note takes the name of the one that was left (its tab closed; the old file missing for a while), before the stroke is saved
//   scribble, look   a scribble erases; colour, width and brush; the eraser touches neither note
//   quit-waits the app is closed while a stroke waits for its page
// CASE=md,half runs some. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFileTab, quit, root, sleep, still, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { convertFixtureVault, readNoteBytes } from './lib/fanote-fixture.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`press while a note changes: skipped (${skip})`); process.exit(77) }

const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim()
process.env.FANOTES_TEST_INK_WRITES = '1'
// Packed soon, so that another note can take the name of one.
if (/replaced/u.test(process.env.CASE ?? '')) process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 60_000, previewRetryMs: 60_000, closeCleanAfterMs: 600_000 })

const AT = '2026-12-01T08:00:00.000Z'
/** The window is held until the press has reached it, at most so long. */
const HOLD_MS = 8000
const DIALOG = '.dialog-frame:has(#fanotes-unsaved-title), [aria-labelledby="fanotes-unsaved-title"]'
const RECOVERY = '.dialog-frame:has(#fanotes-unsaved-recovery-title), [aria-labelledby="fanotes-unsaved-recovery-title"]'
const BOARD = '.lw-drawing-board.is-input-active .lw-canvas-surface'
const line = (id, y) => ({ id, color: '#111827', baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_, at) => ({ x: 0.1 + at * 0.01, y, t: at * 8, pressure: 0.5 })) })
const ink = (stem) => ({ ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: stem, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: `2026-12-01T08:00:00.${stem.length}00Z`, updatedAt: AT, strokes: [line(`alt-${stem}`, 0.05)] } })

const wanted = (process.env.CASE ?? '').split(',').filter(Boolean)
const run = async (label, body, { archive = false, settings = {} } = {}) => {
  if (wanted.length && !wanted.includes(label)) return
  const profile = createProfile(`press-${label}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: archive, ...settings })
  const inVault = (name) => path.join(profile.vault, name)
  for (const stem of ['Heft', 'Feder', 'Dritte']) {
    const body = `# ${stem}\n\n${stem} beginnt so.\n\n<!-- fanotes-ink:${stem.toLowerCase()}-1 -->\n`
    fs.writeFileSync(inVault(`${stem}.md`), body)
    fs.writeFileSync(inVault(`${stem}.famd`), serializeFamd(body, ink(stem)))
  }
  for (const stem of ['Text', 'Leer']) fs.writeFileSync(inVault(`${stem}.md`), `# ${stem}\n\n${stem} beginnt so.\n`)
  if (label === 'boxes') {
    const text = '# Kasten\n\nKasten beginnt so.\n\n<!-- fanotes-ink:kasten-1 -->\n', page = ink('Kasten')
    fs.writeFileSync(inVault('Kasten.md'), text)
    fs.writeFileSync(inVault('Kasten.famd'), serializeFamd(text, { ...page, ink: { ...page.ink, strokes: [...page.ink.strokes, line('unten', 1.4)] }, textFields: [{ id: 'tf-kasten', page: 1, x: 0.4, y: 0.3, width: 0.2, fontSize: 16, text: 'Kasten', updatedAt: 1000 }] }))
  }
  fs.writeFileSync(inVault('Blatt.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
  if (archive) await convertFixtureVault(profile.vault)
  const strokes = async (stem) => {
    const bytes = await readNoteBytes(profile.vault, `${stem}.famd`).catch(() => null)
    return bytes ? parseFamd(bytes.toString('utf8')).payload?.ink?.strokes ?? [] : []
  }
  const orders = path.join(profile.configHome, 'ink-writes.json')
  const disk = (order) => (fs.rmSync(path.join(profile.configHome, 'ink-held.log'), { force: true }), order ? fs.writeFileSync(orders, JSON.stringify(order)) : fs.rmSync(orders, { force: true }))
  let app = null, browser = null, page = null, cdp = null
  let held = () => {}
  const start = async () => {
    app = launch(profile)
    ;({ browser, page } = await connect(app))
    page.setDefaultTimeout(15_000)
    await dismissNotices(page)
    cdp = await page.context().newCDPSession(page)
    await page.exposeFunction('__heldNow', () => held())
    await page.evaluate((HOLD) => {
      window.__said = []
      const look = () => { for (const node of document.querySelectorAll('.toast, .lw-draw-notice')) { const said = node.textContent.trim(); if (said && !window.__said.includes(said)) window.__said.push(said) } }
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true })
      window.__press = null
      window.addEventListener('pointerdown', (event) => { if (window.__press) window.__press.at ??= event.timeStamp }, true)
      /** The window does nothing else for a moment: as on a slow computer, where a press falls into this gap by itself. */
      const hold = () => {
        const arm = window.__press
        arm.picture = Boolean(document.querySelector('.tab-snapshot'))
        arm.from = performance.now()
        window.__heldNow()
        while (performance.now() < arm.from + HOLD && !navigator.scheduling.isInputPending());
        arm.until = performance.now()
      }
      const sink = []
      sink.push = (what) => { if (window.__press?.when === 'early' && !window.__press.from && / switch to /u.test(` ${what}`)) hold(); return 0 }
      window.__handoffTrace = sink
      const names = () => [document.querySelector('.note-tab.active')?.getAttribute('title'), document.querySelector('.split-pane .split-pane__header, .split-pane header')?.textContent, Boolean(document.querySelector('.split-pane'))].join('|')
      let shown = names()
      new MutationObserver(() => { const now = names(); if (now === shown) return; shown = now; if (window.__press?.when === 'late' && !window.__press.from) hold() }).observe(document.body, { subtree: true, childList: true, attributes: true })
    }, HOLD_MS)
  }
  const said = () => page.evaluate(() => window.__said).catch(() => [])
  const says = (words, timeout = 15_000) => until(async () => (await said()).some((text) => words.test(text)), `a message like ${words}`, timeout, 100).then(() => true, () => false)
  const mode = async (name) => { await page.locator(`button[aria-label="${name}"]`).first().click(); await sleep(400) }
  const open = async (stem) => {
    await openFileTab(page, stem)
    await page.locator('.note-tab.active').filter({ hasText: stem }).first().waitFor()
    if (stem === 'Blatt') await waitPdfRendered(page)
  }
  const ready = async (area = '.paper-view') => {
    await page.locator(`${area} ${BOARD}`).first().waitFor()
    await until(() => page.evaluate(() => !document.querySelector('[data-ink-restoring], [data-camera-restoring], .tab-snapshot')), 'the page is ready', 15_000, 40)
    await still(async () => JSON.stringify(await page.locator(`${area} .unified-paper`).first().boundingBox()), 500, 10_000)
  }
  const pen = (type, { x, y }) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  /** The zoom of the second pane is another one than that of the first: these are px of the sheet itself. */
  const sheetOf = async (area) => { const sheet = page.locator(`${area} .unified-paper`).first(); return { ...await sheet.boundingBox(), high: await sheet.evaluate((node) => node.offsetHeight) } }
  /** How far below the top of their sheet the strokes of this check were drawn. All go 100 px to the right; `row`: 40 px further down each. */
  const drawnAt = []
  const place = async (row, area) => { const box = await page.locator(area).first().boundingBox(), sheet = await sheetOf(area); const at = { x: Math.round(box.x + box.width / 2 - 80), y: Math.round(box.y + 190 + row * 40) }; drawnAt.push((at.y - sheet.y) * sheet.high / sheet.height); return at }
  const drag = async (from, to, at) => { for (let step = from + 1; step <= to; step += 1) await pen('mouseMoved', { x: at.x + step * 5, y: at.y }) }
  const draw = async (row, area = '.paper-view') => { const at = await place(row, area); await pen('mousePressed', at); await drag(0, 20, at); await pen('mouseReleased', { x: at.x + 100, y: at.y }) }
  /** `change` runs in the window; while that is held, the pen comes down. `lift`: it goes up again at once. */
  const during = async (change, argument, { when, row = 2, area = '.paper-view', lift = true, at = null, press = null } = {}) => {
    at ??= await place(row, area)
    let pressed = null
    const came = new Promise((resolve) => { held = () => { pressed ??= press ? press() : Promise.all([pen('mousePressed', at), ...Array.from({ length: 8 }, (_, step) => pen('mouseMoved', { x: at.x + (step + 1) * 5, y: at.y }))]); resolve() } })
    // A note with handwriting can come as its picture first, and is seen then (`picture`). Any other time it must not: no picture is left.
    await page.evaluate((order) => { window.__press = { when: order }; if (order !== 'picture') window.dispatchEvent(new Event('resize')) }, when)
    await page.evaluate(change, argument)
    await Promise.race([came, sleep(20_000).then(() => { throw new Error('the change never came') })])
    await pressed
    const end = async () => { await drag(8, 20, at); await pen('mouseReleased', { x: at.x + 100, y: at.y }) }
    if (lift && !press) await end()
    const seen = await until(() => page.evaluate(() => window.__press?.until && window.__press.at && window.__press), 'the press arrived', 10_000, 20)
    await page.evaluate(() => { window.__press = null })
    // Without this the check would say nothing: the press must have been made while the window was held.
    if (!(seen.at >= seen.from - 1 && seen.at <= seen.until)) throw new Error(`the press came at ${Math.round(seen.at - seen.from)} ms of ${Math.round(seen.until - seen.from)}`)
    if (seen.picture) throw new Error('the new note was on the screen already, as its picture')
    return end
  }
  const choose = (stem) => { setTimeout(() => [...document.querySelectorAll('.file-tree__entry-button')].find((row) => row.textContent.trim().startsWith(stem)).click(), 0) }
  const gone = (timeout) => until(() => app.child.exitCode !== null || app.child.signalCode !== null, 'the app is gone', timeout).then(() => true, () => false)
  /** A write of the page of `stem` has begun and waits on the disk. */
  const inFlight = (stem) => until(() => { try { return fs.readFileSync(path.join(profile.configHome, 'ink-held.log'), 'utf8').split('\n').some((name) => name.startsWith(stem) || (archive && name === 'note.famd')) } catch { return false } }, 'the save waits on the disk', 10_000)
  /** The files of handwriting of `stem`: more than one when a version was put aside. */
  const versions = (stem) => fs.readdirSync(profile.vault).filter((name) => name.startsWith(stem) && /\.(?:famd|fanote)$/u.test(name)).length
  /** The most strokes in a page the app works on, of a note in a `.fanote`. */
  const working = () => fs.readdirSync(profile.configHome, { recursive: true }).filter((name) => /[\\/]note\.famd$/u.test(name)).map((name) => { try { return parseFamd(fs.readFileSync(path.join(profile.configHome, name), 'utf8')).payload.ink.strokes.length } catch { return 0 } }).reduce((most, count) => Math.max(most, count), 0)
  const comes = (stem, number, timeout = 12_000) => until(async () => (await strokes(stem)).length === number, `${number} strokes in ${stem}`, timeout, 100).then(() => true, () => false)
  /** The last stroke of `stem` is as far below the one before it as it was drawn, and as long as that one. */
  const inPlace = async (name, stem, { at: [first, last] = [-2, -1], area = '.paper-view', whole = true } = {}) => {
    const page_ = await strokes(stem), [a, b] = [page_.at(first), page_.at(last)]
    const height = (await sheetOf(area)).high
    const span = (stroke) => stroke.points.at(-1).x - stroke.points[0].x
    const [dx, dy, wide] = a && b ? [b.points[0].x - a.points[0].x, (b.points[0].y - a.points[0].y) * height, span(b) / span(a)] : [NaN, NaN, NaN]
    const down = drawnAt.at(-1) - drawnAt.at(-2)
    ok(`${name}: it stands where it was drawn, whole`, Math.abs(dx) < 0.004 && Math.abs(dy - down) < 3 && (whole ? Math.abs(wide - 1) < 0.05 : wide > 0.2), `dx ${dx.toFixed(4)}, down ${dy.toFixed(1)} of ${down.toFixed(1)}, length ${wide.toFixed(2)}`)
  }
  const back = async (name, stem, number, place = true) => {
    await open(stem)
    const there = await comes(stem, number)
    await sleep(900)
    ok(`${name}: opened again, its page has the stroke, once`, there && (await strokes(stem)).length === number, `${(await strokes(stem)).length} of ${number}`)
    if (place) await inPlace(name, stem)
  }
  const close = () => { app.ending = true; return page.evaluate(() => { void window.fanotes.requestClose() }).catch(() => undefined) }
  /** `copy`: its note is gone, so the next start makes a copy with `number` strokes. */
  const asksAndBringsBack = async (stem, number, { copy = false } = {}) => {
    await close()
    const asked = await Promise.race([page.locator(DIALOG).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false), gone(30_000).then(() => false)])
    ok(`${label}: closing the app asks`, asked)
    if (asked) {
      const question = (await page.locator(DIALOG).first().innerText()).replace(/\s+/gu, ' ')
      ok(`${label}: the question names the note`, question.includes(stem), question)
      await page.locator(DIALOG).first().getByRole('button', { name: 'Ohne Speichern beenden', exact: true }).click().catch(() => undefined)
      ok(`${label}: the app can be left`, await gone(20_000))
    }
    await stop(app, browser)
    disk(null)
    await start()
    const offered = await page.locator(RECOVERY).first().waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false)
    ok(`${label}: the next start offers the stroke`, offered)
    if (offered) await page.locator(RECOVERY).first().getByRole('button', { name: 'Wiederherstellen', exact: true }).click()
    if (copy) {
      const copies = () => fs.readdirSync(profile.vault).filter((name) => name.startsWith(`${stem} (`) && /\.(?:famd|fanote)$/u.test(name))
      ok(`${label}: after that a copy has it`, offered && await until(async () => copies().length === 1 && (await strokes(copies()[0].replace(/\.\w+$/u, ''))).length === number, 'the copy', 12_000).then(() => true, () => false), fs.readdirSync(profile.vault).join())
      return
    }
    ok(`${label}: after that it is in the note, once`, offered && await comes(stem, number), `${(await strokes(stem)).length} of ${number}`)
    ok(`${label}: in its place, not in a copy`, versions(stem) === 1)
  }
  /** `stem` with the pen and one stroke of this check on it; `Feder` opens with the pen, `Text` with the keyboard. */
  const begin = async (stem = 'Heft') => {
    await open('Text'); await mode('Tastatur')
    await open('Feder'); await mode('Stift')
    await open(stem); await mode('Stift'); await ready()
    const before = (await strokes(stem)).length
    await draw(0)
    if (!await comes(stem, before + 1)) throw new Error('the first stroke was not saved')
    return before + 1
  }
  try {
    await start()
    await body({ label, page: () => page, cdp: () => cdp, pen, open, mode, ready, place: (row) => place(row, '.paper-view'), draw, during, choose, says, said, comes, back, begin, strokes, inPlace, asksAndBringsBack, disk, inVault, inFlight, versions, working, archive, close, gone, profile, start: async () => { await stop(app, browser); await start() } })
    if (app.child.exitCode === null) {
      await quit(app, page)
      ok(`${label}: with everything saved the app closes without a question`, app.child.exitCode !== null)
    }
  } catch (error) {
    ok(`${label}: ran to its end`, false, `${String(error?.message ?? error).split('\n')[0]} | ${JSON.stringify(await said())}`)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

const IN_TIME = 3000
const WAITS = /noch nicht gespeichert|konnte nicht/u
const everyTurn = (stem) => async (at) => {
  let number = await at.begin(stem)
  let row = 0
  for (const target of ['Feder', 'Text']) {
    for (const when of ['early', 'late']) {
      const name = `${at.label}: left for a note with the ${target === 'Feder' ? 'pen' : 'keyboard'}, ${when}`
      const others = (await at.strokes(target)).length
      row += 2
      await at.during(at.choose, target, { when, row })
      number += 1
      if (at.archive) {
        // Written as ever: at once into the copy the app works in, and packed into the file when the note has been left alone (idleMs).
        ok(`${name}: the stroke is in the working copy of its note within 3 s, without opening it again`, await until(() => at.working() === number, 'the working copy', IN_TIME, 100).then(() => true, () => false), `${at.working()} of ${number}`)
        ok(`${name}: and then in its file`, await at.comes(stem, number, 15_000), `${(await at.strokes(stem)).length} of ${number}`)
      } else ok(`${name}: the stroke is in the file of its note within 3 s, without opening it again`, await at.comes(stem, number, IN_TIME), `${(await at.strokes(stem)).length} of ${number}`)
      ok(`${name}: nothing is said, nobody did anything wrong`, !(await at.said()).some((text) => WAITS.test(text)), JSON.stringify(await at.said()))
      await at.back(name, stem, number)
      ok(`${name}: the other note has nothing of it`, (await at.strokes(target)).length === others, `${(await at.strokes(target)).length} of ${others}`)
      await at.ready()
    }
  }
}
await run('md', everyTurn('Heft'))
await run('pdf', everyTurn('Blatt'))
await run('fanote', everyTurn('Heft'), { archive: true })
/** Opened again at any moment of those seconds, and written on at once: the board and the save behind it are never one over the other. */
const again = (stem) => async (at) => {
  let number = await at.begin(stem)
  let row = 1
  for (const pause of [0, 150, 300, 600, 1200]) {
    await at.during(at.choose, 'Feder', { when: 'late', row: row += 1 })
    await sleep(pause)
    await at.open(stem)
    await at.ready()
    await at.draw(row += 1)
    number += 2
    const there = await at.comes(stem, number)
    await sleep(900)
    ok(`${at.label}: opened again after ${pause} ms and written on: both strokes, each once`, there && (await at.strokes(stem)).length === number, `${(await at.strokes(stem)).length} of ${number}`)
    if (row > 8) row = 1
  }
  // The save hangs on the disk, longer than the note waits to open: its board has the page without the stroke, and writes as well.
  at.disk({ delay: true, archive: at.archive })
  await at.during(at.choose, 'Feder', { when: 'late', row: 3 })
  await at.inFlight(stem)
  await at.open(stem)
  await at.ready()
  await at.draw(5)
  await sleep(1500)
  at.disk(null)
  number += 2
  const there = await at.comes(stem, number)
  await sleep(2500)
  ok(`${at.label}: opened again and written on while the save hangs: both strokes, each once`, there && (await at.strokes(stem)).length === number, `${(await at.strokes(stem)).length} of ${number}`)
  await at.draw(7)
  ok(`${at.label}: and the board goes on from the page with both`, await at.comes(stem, number + 1) && (await at.strokes(stem)).length === number + 1, `${(await at.strokes(stem)).length} of ${number + 1}`)
  ok(`${at.label}: no version was put aside`, at.versions(stem) === 1, `${at.versions(stem)} files`)
}
await run('again', again('Heft'))
await run('again-pdf', again('Blatt'))
await run('again-fanote', again('Heft'), { archive: true })
await run('undo', async (at) => {
  const number = await at.begin()
  await at.during(at.choose, 'Feder', { when: 'late' })
  await at.comes('Heft', number + 1, IN_TIME)
  await at.open('Heft'); await at.ready()
  await at.page().evaluate(() => document.activeElement?.blur())
  await at.page().keyboard.press('Control+z')
  ok('undo: takes back that stroke alone', await at.comes('Heft', number), `${(await at.strokes('Heft')).length} of ${number}`)
  await at.page().keyboard.press('Control+z')
  ok('undo: and then the one before it, as before', await at.comes('Heft', number - 1), `${(await at.strokes('Heft')).length} of ${number - 1}`)
  await at.page().keyboard.press('Control+y')
  await at.page().keyboard.press('Control+y')
  ok('undo: redo brings both back', await at.comes('Heft', number + 1), `${(await at.strokes('Heft')).length} of ${number + 1}`)
})
/** A note without handwriting so far. `other`: another device makes its first handwriting in that very moment. */
const bare = (other) => async (at) => {
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Leer'); await at.mode('Stift'); await at.ready()
  await at.during(at.choose, 'Feder', { when: 'late' })
  if (other) {
    // The lift was just now, and nothing is written before a quarter of a second is over.
    fs.writeFileSync(at.inVault('Leer.famd'), serializeFamd(fs.readFileSync(at.inVault('Leer.md'), 'utf8'), { ...ink('Leer'), ink: { ...ink('Leer').ink, strokes: [line('anderes-geraet', 0.3)] } }))
  }
  const number = other ? 2 : 1
  ok(`${at.label}: the first stroke of a note makes its page within 3 s${other ? ', beside that of the other device' : ''}`, await at.comes('Leer', number, IN_TIME), `${(await at.strokes('Leer')).length} of ${number}`)
  await at.back(at.label, 'Leer', number, false)
  ok(`${at.label}: the note stays one note with its text`, at.versions('Leer') === 1 && fs.readFileSync(at.inVault('Leer.md'), 'utf8').includes('Leer beginnt so.'))
}
await run('bare', bare(false))
await run('bare-other', bare(true))
/** The page grew on the screen as it was opened (ink beyond its edge), and a box with it: the save of that page keeps the box where it is seen. */
await run('boxes', async (at) => {
  const file = () => parseFamd(fs.readFileSync(at.inVault('Kasten.famd'), 'utf8')).payload
  const seen = async () => {
    const [sheet, box] = [await at.page().locator('.paper-view .unified-paper').first().boundingBox(), await at.page().locator('.note-text-field:has([data-note-text-field="tf-kasten"])').first().boundingBox()]
    return { x: box.x - sheet.x, y: box.y - sheet.y }
  }
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Kasten'); await at.mode('Stift'); await at.ready()
  const [before, stored] = [await seen(), file()]
  await at.during(at.choose, 'Feder', { when: 'late' })
  ok('boxes: the stroke is in the file within 3 s', await at.comes('Kasten', 3, IN_TIME), `${(await at.strokes('Kasten')).length} of 3`)
  const now = file()
  ok('boxes: (the page had grown, or this would say nothing)', now.ink.sourceHeight > stored.ink.sourceHeight && Math.abs(now.textFields[0].y - stored.textFields[0].y) > 0.001, JSON.stringify([stored.ink.sourceHeight, now.ink.sourceHeight, stored.textFields[0].y, now.textFields[0].y]))
  await at.open('Kasten'); await at.ready()
  const after = await seen()
  ok('boxes: the box stands where it stood', Math.abs(after.x - before.x) < 1.5 && Math.abs(after.y - before.y) < 1.5, JSON.stringify([before, after]))
})
await run('side', async (at) => {
  const beside = () => { try { return parseFamd(fs.readFileSync(at.inVault('.fanotes/pdf-side/Blatt.pdf.famd'), 'utf8')).payload.ink.ink.flatMap((entry) => entry.ink.strokes).length } catch { return 0 } }
  const there = (pdf, side, timeout) => until(async () => (await at.strokes('Blatt')).length === pdf && beside() === side, 'both files', timeout, 100).then(() => true, () => false)
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Blatt'); await at.mode('Tastatur')
  if (!await at.page().locator('.pdf-note-tools button[aria-label="Leere Seiten daneben"]').count()) {
    await at.page().locator('.pdf-note-more button, button.pdf-note-more').first().click()
    await at.page().locator('.ftb-row', { hasText: 'Leere Seiten daneben' }).first().click()
  } else await at.page().locator('.pdf-note-tools button[aria-label="Leere Seiten daneben"]').first().click()
  await at.page().locator('[data-pdf-side-page]').first().waitFor()
  await at.mode('Stift')
  await at.ready()
  const pages = async () => ({ on: await at.page().locator('.paper-view [data-pdf-page], .paper-view .pdf-note-page').first().boundingBox(), by: await at.page().locator('[data-pdf-side-page]').first().boundingBox() })
  let [pdf, side] = [0, 0]
  for (const [round, where] of ['on', 'by', 'on', 'by'].entries()) {
    const box = (await pages())[where]
    await at.during(at.choose, round < 2 ? 'Feder' : 'Text', { when: 'late', at: { x: Math.round(box.x + box.width * 0.3), y: Math.round(box.y + 200 + round * 40) } })
    if (where === 'on') pdf += 1; else side += 1
    ok(`side: a stroke ${where === 'on' ? 'on the PDF' : 'beside it'} is in its own file within 3 s`, await there(pdf, side, IN_TIME), `${(await at.strokes('Blatt')).length} of ${pdf} on it, ${beside()} of ${side} beside it`)
    await at.open('Blatt')
    await at.page().locator('[data-pdf-side-page]').first().waitFor()
    await at.ready()
    await sleep(900)
    ok('side: opened again, each once', await there(pdf, side, 100), `${(await at.strokes('Blatt')).length} of ${pdf} on it, ${beside()} of ${side} beside it`)
  }
  ok('side: nothing is said', !(await at.said()).some((text) => WAITS.test(text)), JSON.stringify(await at.said()))
})
/** The page of the note that is left was not read yet, so its board cannot write it: the stroke waits for the note, and that is said. */
await run('unread', async (at) => {
  const number = await at.begin()
  await at.open('Feder'); await at.ready()
  at.disk({ read: 9000, companion: 9000, of: 'Heft' })
  await at.page().evaluate(at.choose, 'Heft')
  await at.page().locator('.note-tab.active').filter({ hasText: 'Heft' }).first().waitFor()
  await sleep(1500)
  await at.during(at.choose, 'Text', { when: 'late' })
  at.disk(null)
  ok('unread: it is said that the stroke waits for its note', await at.says(/noch nicht gespeichert.*„Heft“/u), JSON.stringify(await at.said()))
  await sleep(900)
  await at.back('unread', 'Heft', number + 1, false)
  ok('unread: what the page had is all there', (await at.strokes('Heft'))[0]?.id === 'alt-Heft' || (await at.strokes('Heft')).length === number + 1)
})
await run('half', async (at) => {
  const number = await at.begin()
  const lift = await at.during(at.choose, 'Feder', { when: 'late', lift: false })
  await at.ready()
  await lift()
  await sleep(900)
  ok('half: the note that is shown by then has nothing of it', (await at.strokes('Feder')).length === 1)
  ok('half: it is in its file', await at.comes('Heft', number + 1, IN_TIME))
  await at.back('half', 'Heft', number + 1)
})
await run('painted', async (at) => {
  const number = await at.begin()
  await at.page().evaluate(at.choose, 'Feder')
  await at.page().locator('.note-tab.active').filter({ hasText: 'Feder' }).first().waitFor()
  await at.page().evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)) }))
  await at.draw(2)
  ok('painted: a stroke on the new note is on that note', await at.comes('Feder', 2), `${(await at.strokes('Feder')).length} of 2`)
  ok('painted: and not on the one before', (await at.strokes('Heft')).length === number)
})
await run('picture', async (at) => {
  await at.begin()
  await at.open('Feder'); await at.ready()
  await until(() => at.page().evaluate(() => Number(document.documentElement.dataset.tabSnapshots) > 0), 'the picture of the note', 15_000)
  await sleep(1500)
  await at.open('Heft'); await at.ready()
  const number = (await at.strokes('Heft')).length
  // Held right when the picture is put over the note that leaves.
  await at.page().evaluate((HOLD) => {
    const append = document.body.append
    document.body.append = function appended(...nodes) {
      append.apply(this, nodes)
      if (!nodes[0]?.classList?.contains('tab-snapshot') || !window.__press) return
      delete document.body.append
      window.__press.from = performance.now(); window.__heldNow()
      while (performance.now() < window.__press.from + HOLD && !navigator.scheduling.isInputPending());
      window.__press.until = performance.now()
    }
  }, HOLD_MS)
  await at.during((stem) => { setTimeout(() => [...document.querySelectorAll('.note-tab-main')].find((tab) => tab.textContent.trim().startsWith(stem)).click(), 0) }, 'Feder', { when: 'picture' })
  await at.page().locator('.note-tab.active').filter({ hasText: 'Feder' }).first().waitFor()
  await sleep(900)
  ok('picture: the note of the picture has nothing of it', (await at.strokes('Feder')).length === 1)
  ok('picture: it is in its file', await at.comes('Heft', number + 1, IN_TIME))
  await at.back('picture', 'Heft', number + 1)
})
await run('pane', async (at) => {
  await at.begin()
  const beside = async (stem) => {
    await at.page().locator('.file-tree__entry-button').filter({ hasText: stem }).first().click({ modifiers: ['Shift'] })
    await at.page().locator('.split-pane .cm-content', { hasText: `${stem} beginnt` }).first().waitFor()
  }
  await at.open('Text')
  await beside('Heft')
  await at.page().locator('.split-pane .cm-content').first().click()
  await at.mode('Stift')
  await at.ready('.split-pane')
  const number = (await at.strokes('Heft')).length + 1
  await at.draw(1, '.split-pane')
  ok('pane: a stroke in the second pane is saved', await at.comes('Heft', number))
  await at.during((stem) => { setTimeout(() => [...document.querySelectorAll('.file-tree__entry-button')].find((row) => row.textContent.trim().startsWith(stem)).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })), 0) }, 'Dritte', { when: 'late', row: 3, area: '.split-pane' })
  ok('pane: it is in its file within 3 s', await at.comes('Heft', number + 1, IN_TIME), `${(await at.strokes('Heft')).length} of ${number + 1}`)
  ok('pane: the note that came into the pane has nothing of it', (await at.strokes('Dritte')).length === 1)
  await beside('Heft')
  ok('pane: back in the pane, its page has the stroke', await at.comes('Heft', number + 1), `${(await at.strokes('Heft')).length} of ${number + 1}`)
  await at.inPlace('pane', 'Heft', { area: '.split-pane' })
  await at.ready('.split-pane')
  await at.during(() => { setTimeout(() => document.querySelector('button[aria-label="Teilung schließen"]').click(), 0) }, null, { when: 'late', row: 5, area: '.split-pane' })
  ok('pane, shut: it is in its file within 3 s', await at.comes('Heft', number + 2, IN_TIME), `${(await at.strokes('Heft')).length} of ${number + 2}`)
  await at.back('pane, shut', 'Heft', number + 2)
  ok('pane: the note on the left has nothing of it', (await at.strokes('Text')).length === 0)
})
await run('closed', async (at) => {
  const number = await at.begin()
  await at.during(() => { setTimeout(() => document.querySelector('.note-tab.active .note-tab-close, .note-tab.active button[aria-label*="schließen"]').click(), 0) }, null, { when: 'late' })
  ok('closed: the tab is gone', await until(() => at.page().evaluate(() => ![...document.querySelectorAll('.note-tab')].some((tab) => tab.textContent.trim().startsWith('Heft'))), 'the tab is gone', 5000).then(() => true, () => false))
  ok('closed: it is in its file within 3 s', await at.comes('Heft', number + 1, IN_TIME), `${(await at.strokes('Heft')).length} of ${number + 1}`)
  await at.back('closed', 'Heft', number + 1)
  ok('closed: no other note has it', (await at.strokes('Feder')).length === 1 && (await at.strokes('Text')).length === 0)
})
const menu = async (page, name, entry) => {
  await page.locator('.file-tree__row', { hasText: name }).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: entry }).first().click()
}
/** Renamed, changed or trashed while the save is under way. */
await run('renamed', async (at) => {
  const number = await at.begin()
  at.disk({ delay: 4000 })
  await at.during(at.choose, 'Feder', { when: 'early' })
  await menu(at.page(), 'Heft', 'Umbenennen')
  await at.page().locator('.file-tree__rename-input').fill('Physik')
  await at.page().locator('.file-tree__rename-input').press('Enter')
  await until(() => fs.existsSync(at.inVault('Physik.famd')), 'the new name', 20_000)
  at.disk(null)
  ok('renamed: the stroke is in the file under the new name, without opening it', await at.comes('Physik', number + 1, 8000), `${(await at.strokes('Physik')).length} of ${number + 1}`)
  await at.back('renamed', 'Physik', number + 1)
  ok('renamed: nothing under the old name', !fs.existsSync(at.inVault('Heft.famd')))
})
await run('changed', async (at) => {
  const number = await at.begin()
  await at.during(at.choose, 'Feder', { when: 'early' })
  // The lift was just now, and nothing is written before a quarter of a second is over.
  const file = at.inVault('Heft.famd')
  const { payload } = parseFamd(fs.readFileSync(file, 'utf8'))
  payload.ink = { ...payload.ink, updatedAt: new Date().toISOString(), strokes: [...payload.ink.strokes, line('anderes-geraet', 0.3)] }
  payload.updatedAt = payload.ink.updatedAt
  fs.writeFileSync(file, serializeFamd(fs.readFileSync(at.inVault('Heft.md'), 'utf8'), payload))
  ok('changed: both strokes are in the file, without opening the note', await at.comes('Heft', number + 2, IN_TIME), `${(await at.strokes('Heft')).length} of ${number + 2}`)
  await at.back('changed', 'Heft', number + 2, false)
  ok('changed: the stroke of the other device is there as well', (await at.strokes('Heft')).some((stroke) => stroke.id === 'anderes-geraet' || Math.abs(stroke.points[0].y - 0.3) < 0.02))
})
await run('trashed', async (at) => {
  const number = await at.begin()
  at.disk({ delay: 3000 })
  await at.during(at.choose, 'Feder', { when: 'early' })
  await menu(at.page(), 'Heft', 'In Papierkorb')
  await at.page().locator('[role="alertdialog"] button, [role="dialog"] button').filter({ hasText: /Papierkorb|Löschen|Verschieben/u }).first().click({ timeout: 1500 }).catch(() => undefined)
  await until(() => !fs.existsSync(at.inVault('Heft.famd')), 'the note is gone', 20_000)
  at.disk(null)
  await sleep(1500)
  ok('trashed: no other note has it, and the note does not come back', (await at.strokes('Feder')).length === 1 && (await at.strokes('Text')).length === 0 && !fs.existsSync(at.inVault('Heft.famd')))
  await at.page().locator('.toast-action', { hasText: 'Rückgängig' }).first().click()
  ok('trashed: taken out of the trash again, it has the stroke', await at.comes('Heft', number + 1), `${(await at.strokes('Heft')).length} of ${number + 1}`)
})
/** The disk refuses: the page waits as every page that could not be saved does. */
const refused = (stem) => async (at) => {
  const number = await at.begin(stem)
  at.disk({ fail: true })
  await at.during(at.choose, 'Feder', { when: 'early' })
  ok(`${at.label}: it is said`, await at.says(new RegExp(`„${stem}“ ist noch nicht gespeichert`, 'u')), JSON.stringify(await at.said()))
  ok(`${at.label}: the disk refused the stroke`, (await at.strokes(stem)).length === number)
  await at.asksAndBringsBack(stem, number + 1)
}
await run('fail', refused('Heft'))
await run('fail-pdf', refused('Blatt'))
await run('heals', async (at) => {
  const number = await at.begin()
  at.disk({ fail: true })
  await at.during(at.choose, 'Feder', { when: 'early' })
  await at.says(/noch nicht gespeichert/u)
  at.disk(null)
  ok('heals: once the disk is back the stroke is saved, without opening the note', await at.comes('Heft', number + 1, 25_000), `${(await at.strokes('Heft')).length} of ${number + 1}`)
  await at.back('heals', 'Heft', number + 1)
})
await run('reset', async (at) => {
  const number = await at.begin()
  at.disk({ fail: true })
  await at.during(at.choose, 'Feder', { when: 'early' })
  await at.page().locator('button:has-text("Einstellungen")').first().click()
  await at.page().locator('.settings-nav nav button', { hasText: 'Erweitert' }).first().click()
  await at.page().locator('#settings-reset button').click()
  await at.page().getByRole('button', { name: 'Endgültig zurücksetzen', exact: true }).click()
  ok('reset: resetting the app stops', await at.page().locator('.reset-error').waitFor({ timeout: 20_000 }).then(() => true, () => false))
  at.disk(null)
  for (let press = 0; press < 4 && await at.page().locator('.settings-nav').count(); press += 1) { await at.page().keyboard.press('Escape'); await sleep(400) }
  await at.back('reset', 'Heft', number + 1)
})
/** Closed at once, before the stroke is written: the app writes it first. `lift` false: with the pen still down. */
const quitsWith = (stem, lift = true) => async (at) => {
  const number = await at.begin(stem)
  await at.during(at.choose, 'Text', { when: 'late', lift })
  await at.close()
  ok(`${at.label}: the app closes, there is nothing to ask`, await at.gone(20_000))
  ok(`${at.label}: the stroke is in its note`, (await at.strokes(stem)).length === number + 1, `${(await at.strokes(stem)).length} of ${number + 1}`)
  await at.start()
  await at.open(stem)
  await at.inPlace(at.label, stem, lift ? {} : { whole: false })
}
await run('quit', quitsWith('Heft'))
await run('quit-pdf', quitsWith('Blatt'))
await run('quit-pen', quitsWith('Heft', false))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const pages = async (at) => Object.fromEntries(await Promise.all(['Heft', 'Feder', 'Dritte', 'Text'].map(async (stem) => [stem, (await at.strokes(stem)).length])))
/** Pressed, moved to the right and lifted, all sent at once. */
const quick = (at, { x, y }) => Promise.all([at.pen('mousePressed', { x, y }), ...Array.from({ length: 8 }, (_, step) => at.pen('mouseMoved', { x: x + (step + 1) * 8, y })), at.pen('mouseReleased', { x: x + 64, y })])
const tap = (at, { x, y }, pointerType) => Promise.all(['mousePressed', 'mouseReleased'].map((type) => at.cdp().send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, pointerType, force: type === 'mousePressed' ? 0.4 : 0 })))
const hover = async (at) => {
  const box = await at.page().locator('.paper-view').first().boundingBox()
  for (let step = 0; step < 10; step += 1) { await at.cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 300 + step * 10), y: Math.round(box.y + 500), button: 'none', buttons: 0, pointerType: 'pen', force: 0 }); await sleep(20) }
}
/** A narrow window: the list of notes lies over the sheet. */
const narrow = async (at) => {
  await at.cdp().send('Emulation.setDeviceMetricsOverride', { width: 700, height: 900, deviceScaleFactor: 1, mobile: false })
  await sleep(600)
  await at.ready()
}
const showList = async (at) => { if (await at.page().locator('.sidebar.is-hidden').count()) { await at.page().locator('button[aria-label*="eitenleiste"]').first().click(); await sleep(500) } }
const rowOf = async (at, stem) => { const row = await at.page().locator('.file-tree__entry-button').filter({ hasText: stem }).first().boundingBox(); return { x: Math.round(row.x + 90), y: Math.round(row.y + row.height / 2) } }
for (const pointerType of ['pen', 'mouse']) await run(`list-${pointerType}`, async (at) => {
  await at.begin()
  await narrow(at)
  await showList(at)
  const [before, spot] = [await pages(at), await rowOf(at, 'Dritte')]
  await at.during(at.choose, 'Feder', { when: 'late', press: () => tap(at, spot, pointerType) })
  await at.page().locator('.note-tab.active').filter({ hasText: 'Dritte' }).first().waitFor({ timeout: 5000 }).catch(() => undefined)
  ok(`${at.label}: the note that was pressed in the list opens`, (await at.page().locator('.note-tab.active').first().innerText()).includes('Dritte'))
  await sleep(2500)
  ok(`${at.label}: no note has ink of it`, same(before, await pages(at)), JSON.stringify([before, await pages(at)]))
})
await run('double', async (at) => {
  await at.begin()
  await narrow(at)
  const inked = []
  for (let round = 0; round < 14; round += 1) {
    const stem = round % 2 ? 'Heft' : 'Feder', pause = 30 + (round >> 1) * 40
    await showList(at)
    const [before, spot] = [await pages(at), await rowOf(at, stem)]
    await tap(at, spot, 'mouse'); await sleep(pause); await tap(at, spot, 'mouse')
    await sleep(1800)
    if (!same(before, await pages(at))) inked.push(pause)
  }
  ok('double: double clicks in the list draw nothing', !inked.length, `ink after pauses of ${inked} ms`)
})
const inTrash = () => { setTimeout(() => {
  [...document.querySelectorAll('.file-tree__context-menu button')].find((one) => one.textContent.includes('In Papierkorb')).click()
  const sure = setInterval(() => { const button = [...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((one) => /Papierkorb|Löschen|Verschieben/u.test(one.textContent)); if (button) { clearInterval(sure); button.click() } }, 30)
  setTimeout(() => clearInterval(sure), 4000)
}, 0) }
/** The open note goes: into the trash, or the trash finds that its files are gone already, or another device deleted it. */
for (const how of ['trash-open', 'trash-missing', 'removed']) await run(how, async (at) => {
  await at.begin()
  const [before, spot] = [await pages(at), await at.place(2)]
  if (how !== 'removed') await at.page().locator('.file-tree__row', { hasText: 'Heft' }).first().click({ button: 'right' })
  if (how !== 'removed') await at.page().locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).first().waitFor()
  if (how !== 'trash-open') for (const end of ['md', 'famd']) fs.rmSync(at.inVault(`Heft.${end}`))
  await at.during(how === 'removed' ? () => { window.__beautifyTest = true; setTimeout(() => { void window.__injectRemoteChange({ written: [], removed: ['Heft.md', 'Heft.famd'] }) }, 0) } : inTrash, null, { when: 'late', press: () => quick(at, spot) })
  ok(`${how}: it is said that the stroke is kept`, await at.says(/„Heft“.*FaNotes behält es/u, 6000), JSON.stringify(await at.said()))
  const { Heft: _gone, ...others } = await pages(at)
  ok(`${how}: no other note has it`, others.Feder === before.Feder && others.Text === before.Text && others.Dritte === before.Dritte, JSON.stringify([before, others]))
  await at.asksAndBringsBack('Heft', 1, { copy: true })
})
/** Where "pen only" is off a finger draws, also here. */
await run('finger', async (at) => {
  const number = await at.begin()
  const touch = (type, x, y) => at.cdp().send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 5, force: 0.5 }] })
  const stroke = ({ x, y }) => Promise.all([touch('touchStart', x, y), ...Array.from({ length: 8 }, (_, step) => touch('touchMove', x + (step + 1) * 8, y)), touch('touchEnd')])
  await sleep(1500)
  await stroke(await at.place(2))
  ok('finger: (it draws on the open note)', await at.comes('Heft', number + 1), `${(await at.strokes('Heft')).length} of ${number + 1}`)
  const spot = await at.place(4)
  await at.during(at.choose, 'Feder', { when: 'late', press: () => stroke(spot) })
  ok('finger: its stroke is on the note that was seen', await at.comes('Heft', number + 2, IN_TIME), `${(await at.strokes('Heft')).length} of ${number + 2}`)
  ok('finger: and not on the next one', (await at.strokes('Feder')).length === 1)
}, { settings: { penOnly: false } })
await run('finger-pans', async (at) => {
  const number = await at.begin()
  const touch = (type, x, y) => at.cdp().send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 5, force: 0.5 }] })
  await sleep(1500)
  const spot = await at.place(4)
  await at.page().evaluate(() => { window.__heard = 0; document.addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch') window.__heard += 1 }, true) })
  await at.during(at.choose, 'Feder', { when: 'late', press: () => Promise.all([touch('touchStart', spot.x, spot.y), ...Array.from({ length: 8 }, (_, step) => touch('touchMove', spot.x, spot.y - (step + 1) * 8)), touch('touchEnd')]) })
  await sleep(2000)
  ok('finger-pans: where only the pen writes, the press goes on to the page', await at.page().evaluate(() => window.__heard) === 1)
  ok('finger-pans: and no note has ink of it', (await at.strokes('Heft')).length === number && (await at.strokes('Feder')).length === 1)
}, { settings: { penOnly: true } })
/** The lift never comes. */
await run('no-lift', async (at) => {
  const number = await at.begin()
  await at.during(at.choose, 'Feder', { when: 'late', lift: false })
  await hover(at)
  ok('no-lift: the stroke is in its file within 3 s', await at.comes('Heft', number + 1, IN_TIME), `${(await at.strokes('Heft')).length} of ${number + 1}`)
  await at.ready()
  await at.draw(6)
  ok('no-lift: the next stroke is on the next note', await at.comes('Feder', 2, IN_TIME))
  const [before, last] = (await at.strokes('Heft')).slice(-2)
  ok('no-lift: and nothing of it, or of the hover, on the old one', (await at.strokes('Heft')).length === number + 1 && last.points.every((point) => Math.abs(point.y - last.points[0].y) < 0.01) && before.points.length > 0)
  await at.open('Heft'); await at.ready()
  const began = Date.now()
  await at.page().evaluate(at.choose, 'Text')
  ok('no-lift: the note can be left again', await at.page().locator('.note-tab.active').filter({ hasText: 'Text' }).first().waitFor({ timeout: 5000 }).then(() => true, () => false), `${Date.now() - began} ms, ${JSON.stringify(await at.said())}`)
})
/** Not a word from the pen after its press: neither a move nor a lift. Then it goes on writing, or presses anew. */
for (const goesOn of [true, false]) await run(goesOn ? 'rests' : 'no-word', async (at) => {
  const number = await at.begin()
  const end = await at.during(at.choose, 'Feder', { when: 'late', lift: false })
  ok(`${at.label}: a silent pen holds nothing up: what it wrote is saved`, await at.comes('Heft', number + 1, 5000), `${(await at.strokes('Heft')).length} of ${number + 1}`)
  if (goesOn) await end()
  else { await at.ready(); await at.draw(6) }
  const [heft, feder] = [number + (goesOn ? 2 : 1), goesOn ? 1 : 2]
  await at.comes('Heft', heft, IN_TIME); await at.comes('Feder', feder, IN_TIME)
  await sleep(1000)
  ok(`${at.label}: ${goesOn ? 'what it writes on without a new press is there too' : 'a new press is a stroke of its own, on the note that is seen by then'}`, (await at.strokes('Heft')).length === heft && (await at.strokes('Feder')).length === feder, JSON.stringify(await pages(at)))
})
/** Another note takes the name of the one that was left while the pen writes on, so the stroke is not saved yet. */
for (const how of ['replaced', 'replaced-closed', 'replaced-gone']) await run(how, async (at) => {
  const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
  await at.begin()
  await until(async () => { try { return parseFamd(await (await store.readFanoteFile(at.inVault('Heft.fanote'))).archive.readText('note.famd')).payload.ink.strokes.length === 2 } catch { return false } }, 'the file is packed', 15_000)
  const NEW = '2026-12-05T08:00:00.000Z', text = '# Heft\n\nEine ganz andere Notiz.\n'
  const other = { ...ink('Heft'), ink: { ...ink('Heft').ink, createdAt: NEW, updatedAt: NEW, strokes: [line('andere', 0.8)] } }
  const { bytes } = await store.core.writeFanote({ kind: 'famd', title: 'Heft', created: NEW, modified: NEW, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': new TextEncoder().encode(serializeFamd(text, other)), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  const arriving = path.join(at.profile.temporary, 'arriving')
  fs.writeFileSync(arriving, bytes)
  // With its tab closed nobody in the window is told of the other note.
  if (how !== 'replaced-closed') await at.during(at.choose, 'Feder', { when: 'late' })
  else await at.during(() => { setTimeout(() => document.querySelector('.note-tab.active .note-tab-close, .note-tab.active button[aria-label*="schließen"]').click(), 0) }, null, { when: 'late' })
  // The old file is gone for a while first: the stroke cannot be saved then, and is tried again when the other note is there.
  if (how === 'replaced-gone') {
    fs.rmSync(at.inVault('Heft.fanote'))
    ok('replaced-gone: (its save fails first)', await at.says(/„Heft“ ist noch nicht gespeichert/u, 15_000), JSON.stringify(await at.said()))
  }
  fs.renameSync(arriving, at.inVault('Heft.fanote'))
  const spot = await at.place(6)
  await at.pen('mousePressed', spot)
  for (let step = 0; step < 60; step += 1) { await at.pen('mouseMoved', { x: spot.x + step, y: spot.y }); await sleep(35) }
  await at.pen('mouseReleased', { x: spot.x + 60, y: spot.y })
  const inFiles = async () => {
    const found = {}
    for (const name of fs.readdirSync(at.profile.vault).filter((one) => one.startsWith('Heft') && one.endsWith('.fanote'))) found[name] = parseFamd(await (await store.readFanoteFile(at.inVault(name))).archive.readText('note.famd')).payload.ink.strokes.map((one) => Math.round(one.points[0].y * 1000))
    return found
  }
  if (how !== 'replaced-closed') ok(`${how}: the copy of the old note has the stroke`, await until(async () => Object.entries(await inFiles()).some(([name, places]) => name !== 'Heft.fanote' && places.length === 3), 'the copy', 20_000, 300).then(() => true, () => false), JSON.stringify([await inFiles(), await at.said()]))
  else ok('replaced-closed: it is said that the stroke is kept', await at.says(/„Heft“.*FaNotes behält es/u, 6000), JSON.stringify(await at.said()))
  await sleep(1500)
  ok(`${how}: the note that has its name now has nothing of it`, same((await inFiles())['Heft.fanote'], [800]), JSON.stringify(await inFiles()))
  if (how === 'replaced-closed') await at.asksAndBringsBack('Heft', 1, { copy: true })
}, { archive: true })
await run('scribble', async (at) => {
  const number = await at.begin()
  const zigzag = ({ x, y }) => {
    const turns = [[-4, -4], [100, 16], [3, 13], [103, -7], [1, 0], [101, 19], [5, 10], [98, -5]]
    const spots = turns.slice(1).flatMap(([right, down], leg) => Array.from({ length: 8 }, (_, step) => ({ x: Math.round(x + turns[leg][0] + (right - turns[leg][0]) * (step + 1) / 8), y: Math.round(y + turns[leg][1] + (down - turns[leg][1]) * (step + 1) / 8 - 6) })))
    return Promise.all([at.pen('mousePressed', spots[0]), ...spots.slice(1).map((spot) => at.pen('mouseMoved', spot)), at.pen('mouseReleased', spots.at(-1))])
  }
  await at.draw(3); await at.comes('Heft', number + 1)
  await zigzag(await at.place(3))
  ok('scribble: (over a stroke of the open note it erases that)', await at.comes('Heft', number))
  await at.draw(5); await at.comes('Heft', number + 1)
  const spot = await at.place(5)
  await at.during(at.choose, 'Feder', { when: 'late', press: () => zigzag(spot) })
  ok('scribble: over a stroke of the note that is left as well', await at.comes('Heft', number, IN_TIME), `${(await at.strokes('Heft')).length} of ${number}`)
  await at.open('Heft'); await at.ready()
  await at.page().evaluate(() => document.activeElement?.blur())
  await at.page().keyboard.press('Control+z')
  ok('scribble: and undo brings it back', await at.comes('Heft', number + 1), `${(await at.strokes('Heft')).length} of ${number + 1}`)
})
/** What the pen is set to counts, and the eraser touches neither note. */
await run('look', async (at) => {
  const number = await at.begin()
  await at.page().locator('.lw-draw-toolbar button[data-ink-tool="draw"]').first().click(); await sleep(500)
  await at.draw(2); await at.comes('Heft', number + 1)
  const spot = await at.place(4)
  await at.during(at.choose, 'Feder', { when: 'late', press: () => quick(at, spot) })
  await at.comes('Heft', number + 2, IN_TIME)
  const [drawn, made] = (await at.strokes('Heft')).slice(-2).map(({ points: _points, id: _id, textureSeed: _seed, ...own }) => own)
  ok('look: colour, width and brush are those of the stroke before it', drawn.purpose === 'art' && same(drawn, made), JSON.stringify([drawn, made]))
  await at.open('Heft'); await at.ready()
  await at.page().locator('.lw-draw-toolbar button[aria-label^="Radier"], .lw-draw-toolbar button[title^="Radier"]').first().click(); await sleep(400)
  await at.during(at.choose, 'Feder', { when: 'late', press: () => quick(at, spot) })
  await sleep(2500)
  ok('look: the eraser takes nothing off either note', (await at.strokes('Heft')).length === number + 2 && (await at.strokes('Feder')).length === 1, JSON.stringify(await pages(at)))
})
/** Closed while a stroke waits for a page that was not read. */
await run('quit-waits', async (at) => {
  const number = await at.begin()
  await at.open('Feder'); await at.ready()
  at.disk({ read: 9000, companion: 9000, of: 'Heft' })
  await at.page().evaluate(at.choose, 'Heft')
  await at.page().locator('.note-tab.active').filter({ hasText: 'Heft' }).first().waitFor()
  await sleep(1500)
  await at.during(at.choose, 'Text', { when: 'late' })
  at.disk(null)
  await sleep(600)
  await at.asksAndBringsBack('Heft', number + 1)
})
console.log(failed() ? `FAIL press while a note changes: ${failed()} of ${count()}` : `press while a note changes: ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
