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
//   replaced, replaced-first, replaced-closed, replaced-gone   another note takes the name of the one that was left (its tab closed; the old file missing for a while), before the stroke is saved
//   scribble, look   a scribble erases; colour, width and brush; the eraser touches neither note
//   quit-waits the app is closed while a stroke waits for its page
//   desk-open, desk-gap   beside the sheet (its desk): on the note that was seen, as on an open board
//   bare-second, bare-second-rest   a stroke right after the first one of a note, and ten seconds later: in the file, without a message
// A page that waits to be saved belongs to its note, whatever has the name by then:
//   foreign-draw, foreign-look, foreign-heal, foreign-gap   another note takes the name and is opened (written on, looked at) before the next try
//   kept-shown, kept-both   the page set apart stays when the other note is written on, and when a page of that one waits as well
//   bare-replaced, bare-shown, blank-replaced, pdf-replaced, pdf-ink-replaced, first-sitting, first-reopened, pdf-reopened, quit-replaced, pasted   the same with little to tell the two apart
//   open-replaced, pane-replaced, side-replaced   the note on the open board, in the second pane, a PDF with blank pages beside it: the other note is shown
//   trash-several, apart-inplace   several strokes in the gap as the note goes into the trash; a new note gets the freed name
//   same-sync, same-history, same-fanote, same-blank   a newer or older version of the same note is never another one
//   away, away-empty, rename-wait, folder-wait, folder-outside, several, reopen-wait   the drive is pulled, the note or its folder moves, three notes wait, opened meanwhile
//   full, full-both   no room on the disk of the notes, and on that of the profile as well: never said to be kept unless it is
//   killed-retry, killed-apart, quit-retry, quit-apart, quit-shown   the app is killed or closed in each of these states
//   title-ink, title-ink-draw, title-bare, title-replaced   both notes have nothing but their title, as the app makes them
//   below-bare, below-ink, beside-pdf   strokes below a short sheet: the page grows; beside a PDF, which cannot: kept apart
//   bare-ext-text, bare-sync-text, bare-typed, ink-ext-text, open-ext-ink, open-ext-bare, open-sync-bare   the text of the open note changes: still the same note
//   open-textonly, open-bare, textonly-gap, textonly-open, name-late, name-missing, name-missing-text   nobody can say (yet) whether it is the same note: nothing is written into it
//   book-plain, book-replaced, book-bare, the same as pane-book-…, book-hung   the subject book in its window and beside the note
//   owner-gap, owner-quit, owner-press, owner-other, owner-unclear, owner-frame, owner-frame-side, owner-copy, owner-copy-both, owner-lock, owner-unread, owner-unread-other,
//   pdf-only-gap, pdf-only-open, pdf-only-edit, pdf-only-shown, pdf-only-reopened, pdf-only-wait,
//   pdf-only-touch, pdf-only-rewrite
//              a PDF and the note have one name, and the handwriting file is not (certainly) the one's (docs/FANOTE_FORMAT.md 11.6)
//   real-sync  the real sync server and a second device
// CASE=md,half runs some. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFileTab, quit, root, sleep, startSite, startSyncFront, still, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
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
const known = new Set()
const run = async (label, body, { archive = false, settings = {}, server = false } = {}) => {
  known.add(label)
  if (wanted.length && !wanted.includes(label)) return
  const profile = createProfile(`press-${label}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: archive, ...settings })
  const inVault = (name) => path.join(profile.vault, name)
  for (const stem of ['Heft', 'Feder', 'Dritte']) {
    // `title`: a note as the app makes it, without another word than its title.
    const body = `# ${stem}\n\n${label.startsWith('title') ? '' : `${stem} beginnt so.\n\n`}<!-- fanotes-ink:${stem.toLowerCase()}-1 -->\n`
    fs.writeFileSync(inVault(`${stem}.md`), body)
    fs.writeFileSync(inVault(`${stem}.famd`), serializeFamd(body, ink(stem)))
  }
  for (const stem of ['Text', 'Leer']) fs.writeFileSync(inVault(`${stem}.md`), `# ${stem}\n\n${label.startsWith('title') ? '' : `${stem} beginnt so.\n`}`)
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
  const site = server ? await startSite(profile.temporary) : null
  const front = site ? await startSyncFront(site, profile.temporary) : null
  let held = () => {}
  const start = async () => {
    app = launch(profile, front?.args ?? [])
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
      window.addEventListener('pointerdown', (event) => { window.__press?.at.push(event.timeStamp) }, true)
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
  /** `made`: when it was made (ms, as Date.now), if that is not now. */
  const pen = (type, { x, y }, made) => cdp.send('Input.dispatchMouseEvent', { ...(made ? { timestamp: made / 1000 } : {}), type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  /** The zoom of the second pane is another one than that of the first: these are px of the sheet itself. */
  const sheetOf = async (area) => { const sheet = page.locator(`${area} .unified-paper`).first(); return { ...await sheet.boundingBox(), high: await sheet.evaluate((node) => node.offsetHeight) } }
  /** How far below the top of their sheet the strokes of this check were drawn. All go 100 px to the right; `row`: 40 px further down each. */
  const drawnAt = []
  const place = async (row, area) => { const box = await page.locator(area).first().boundingBox(), sheet = await sheetOf(area); const at = { x: Math.round(box.x + box.width / 2 - 80), y: Math.round(box.y + 190 + row * 40) }; drawnAt.push((at.y - sheet.y) * sheet.high / sheet.height); return at }
  const drag = async (from, to, at) => { for (let step = from + 1; step <= to; step += 1) await pen('mouseMoved', { x: at.x + step * 5, y: at.y }) }
  const draw = async (row, area = '.paper-view') => { const at = await place(row, area); await pen('mousePressed', at); await drag(0, 20, at); await pen('mouseReleased', { x: at.x + 100, y: at.y }) }
  /**
   * `change` runs in the window; while that is held, the pen comes down. `lift`: it goes up again at once.
   * `several`: whole strokes at these spots, one after the other. The hold ends when the first of them reaches the window, and the next
   * note can be painted before the others do. So they are sent after they were made, with the time of the hold: made on the old note
   * and handed out late, which is what a busy window does, however fast this computer is.
   */
  const during = async (change, argument, { when, row = 2, area = '.paper-view', lift = true, at = null, press = null, several = null } = {}) => {
    if (several) {
      press = async () => {
        const from = Date.now()
        await sleep(several.length * 20 + 20)
        await Promise.all(several.map((spot, index) => quick({ pen }, spot, from + 5 + index * 20)))
      }
    }
    at ??= await place(row, area)
    let pressed = null
    const came = new Promise((resolve) => { held = () => { pressed ??= press ? press() : Promise.all([pen('mousePressed', at), ...Array.from({ length: 8 }, (_, step) => pen('mouseMoved', { x: at.x + (step + 1) * 5, y: at.y }))]); resolve() } })
    // A note with handwriting can come as its picture first, and is seen then (`picture`). Any other time it must not: no picture is left.
    await page.evaluate((order) => { window.__press = { when: order, at: [] }; if (order !== 'picture') window.dispatchEvent(new Event('resize')) }, when)
    await page.evaluate(change, argument)
    await Promise.race([came, sleep(20_000).then(() => { throw new Error('the change never came') })])
    await pressed
    const end = async () => { await drag(8, 20, at); await pen('mouseReleased', { x: at.x + 100, y: at.y }) }
    if (lift && !press) await end()
    const seen = await until(() => page.evaluate(() => window.__press?.until && window.__press.at.length && window.__press), 'the press arrived', 10_000, 20)
    await page.evaluate(() => { window.__press = null })
    // Without this the check would say nothing: every press must have been made while the window was held.
    if (seen.at.length !== (several?.length ?? 1) || !seen.at.every((made) => made >= seen.from - 1 && made <= seen.until)) throw new Error(`the presses came at ${seen.at.map((made) => Math.round(made - seen.from)).join()} ms of ${Math.round(seen.until - seen.from)}`)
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
    await body({ label, page: () => page, cdp: () => cdp, pen, open, mode, ready, place: (row) => place(row, '.paper-view'), draw, during, choose, says, said, comes, back, begin, strokes, inPlace, asksAndBringsBack, disk, inVault, inFlight, versions, working, archive, close, gone, profile, site, stop: ({ killed = false } = {}) => { if (killed) { app.ending = true; try { process.kill(-app.child.pid, 'SIGKILL') } catch { /* gone */ } } return stop(app, browser) }, start: async () => { await stop(app, browser); await start() } })
    if (app.child.exitCode === null) {
      await quit(app, page)
      ok(`${label}: with everything saved the app closes without a question`, app.child.exitCode !== null)
    }
  } catch (error) {
    ok(`${label}: ran to its end`, false, `${String(error?.message ?? error).split('\n')[0]} (lines ${String(error?.stack).match(/changes-electron\.mjs:\d+/gu)?.map((row) => row.split(':')[1])}) | ${JSON.stringify(await said())}`)
  } finally {
    await stop(app, browser)
    await front?.stop()
    await site?.stop()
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
const quick = (at, { x, y }, made) => Promise.all([at.pen('mousePressed', { x, y }, made), ...Array.from({ length: 8 }, (_, step) => at.pen('mouseMoved', { x: x + (step + 1) * 8, y }, made && made + step + 1)), at.pen('mouseReleased', { x: x + 64, y }, made && made + 10)])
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
for (const how of ['replaced', 'replaced-first', 'replaced-closed', 'replaced-gone']) await run(how, async (at) => {
  const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
  await at.begin()
  await until(async () => { try { return parseFamd(await (await store.readFanoteFile(at.inVault('Heft.fanote'))).archive.readText('note.famd')).payload.ink.strokes.length === 2 } catch { return false } }, 'the file is packed', 15_000)
  const NEW = '2026-12-05T08:00:00.000Z', text = '# Heft\n\nEine ganz andere Notiz.\n'
  const other = { ...ink('Heft'), ink: { ...ink('Heft').ink, createdAt: NEW, updatedAt: NEW, strokes: [line('andere', 0.8)] } }
  const { bytes } = await store.core.writeFanote({ kind: 'famd', title: 'Heft', created: NEW, modified: NEW, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': new TextEncoder().encode(serializeFamd(text, other)), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  const arriving = path.join(at.profile.temporary, 'arriving')
  fs.writeFileSync(arriving, bytes)
  // With its tab closed nobody in the window is told of the other note.
  const lift = how !== 'replaced-closed' ? await at.during(at.choose, 'Feder', { when: 'late', lift: false })
    : await at.during(() => { setTimeout(() => document.querySelector('.note-tab.active .note-tab-close, .note-tab.active button[aria-label*="schließen"]').click(), 0) }, null, { when: 'late', lift: false })
  // The pen is still down: nothing of the stroke can be saved before the files change, however slow the computer is.
  if (how === 'replaced') {
    // The tab checks its old path before the session has noticed the replacement.
    const hold = `${at.profile.dialogs}.hold-archive`
    fs.writeFileSync(hold, '')
    try {
      fs.renameSync(arriving, at.inVault('Heft.fanote'))
      await lift()
      const old = await at.page().evaluate(() => window.fanotes.readFile('Heft.md').catch(() => null))
      ok('replaced: the old working copy still has its old path', old?.includes('Heft beginnt so.'))
    } finally { fs.rmSync(hold) }
  } else if (how === 'replaced-first') {
    // The session tells the window first, while the pen is still down.
    await at.page().evaluate(() => { window.fanotes.onNoteReplaced(() => { window.__replaced = true }) })
    fs.renameSync(arriving, at.inVault('Heft.fanote'))
    const here = await at.place(2)
    let step = 0
    await until(async () => {
      await at.pen('mouseMoved', { x: here.x + 40 + step++ / 8, y: here.y })
      return at.page().evaluate(() => window.__replaced)
    }, 'the window knows of the replacement', 10_000, 100)
    await lift()
  } else if (how === 'replaced-closed') { fs.renameSync(arriving, at.inVault('Heft.fanote')); await lift() }
  // The old file is gone for a while first: the stroke cannot be saved then, and is tried again when the other note is there.
  else {
    fs.rmSync(at.inVault('Heft.fanote'))
    await lift()
    ok('replaced-gone: (its save fails first)', await at.says(/„Heft“ ist noch nicht gespeichert/u, 15_000), JSON.stringify(await at.said()))
    fs.renameSync(arriving, at.inVault('Heft.fanote'))
  }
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
  // The page it was made on is only on this device: the copy has all of it.
  if (how === 'replaced-closed') await at.asksAndBringsBack('Heft', 3, { copy: true })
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
// ── pages that wait to be saved (src/lib/unsavedInk.ts) ──
/** The strokes of every file of handwriting: how far down each begins, in thousandths of the page. */
const found = async (at) => {
  const files = {}
  for (const name of fs.readdirSync(at.profile.vault, { recursive: true }).filter((one) => /\.(?:famd|fanote)$/u.test(one) && !one.startsWith('.')).sort()) {
    const strokes = await at.strokes(name.replace(/\.\w+$/u, ''))
    if (strokes.length) files[name] = strokes.map((one) => Math.round(one.points[0].y * 1000))
  }
  return files
}
const pagesOf = async (at, stem) => Object.entries(await found(at)).filter(([name]) => name.startsWith(stem)).map(([, list]) => list.length)
const near = (list, y) => (list ?? []).filter((one) => Math.abs(one - y) <= 2).length
const copiesOf = (files, stem) => Object.entries(files).filter(([name]) => name.startsWith(`${stem} (`)).map(([, list]) => list)
const NEWER = '2026-12-05T08:00:00.000Z'
/** Puts a file in the place of another one as a sync or a file manager does it. */
const arrives = (at, name, bytes) => { const from = path.join(at.profile.temporary, `arriving-${path.basename(name)}`); fs.writeFileSync(from, bytes); fs.renameSync(from, at.inVault(name)) }
/** Another note has the name `stem` now. `text`, `strokes`: its own ones. */
const swap = (at, stem, { text = `# ${stem}\n\nEine ganz andere Notiz.\n\n<!-- fanotes-ink:${stem.toLowerCase()}-9 -->\n`, strokes = [line('andere', 0.8)], pdf = null } = {}) => {
  if (strokes.length) arrives(at, `${stem}.famd`, serializeFamd(pdf ? '' : text, { ...ink(stem), updatedAt: NEWER, ink: { ...ink(stem).ink, createdAt: NEWER, updatedAt: NEWER, strokes } }))
  else fs.rmSync(at.inVault(`${stem}.famd`), { force: true })
  arrives(at, pdf ? `${stem}.pdf` : `${stem}.md`, pdf ?? text)
}
const goTo = async (at, stem) => { await at.page().evaluate(at.choose, stem); await at.page().locator('.note-tab.active').filter({ hasText: stem }).first().waitFor() }
const inPane = async (at, stem) => {
  await at.page().locator('.file-tree__entry-button').filter({ hasText: stem }).first().click({ modifiers: ['Shift'] })
  await at.page().locator('.split-pane').first().waitFor()
  // The pen layer follows the pane that is used. It can come just as its text is pressed for that.
  const layer = (timeout) => until(() => at.page().locator(`.split-pane ${BOARD}`).count(), 'the pen layer of the second pane', timeout).then(() => true, () => false)
  if (!await layer(1500) && await at.page().locator('.split-pane .cm-content').first().click({ timeout: 2000 }).then(() => true, () => false) && !await layer(1500)) await at.mode('Stift')
  await at.ready('.split-pane')
}
/** A stroke on `stem` cannot be saved, and its board goes: made in the gap, or written in the second pane, which is shut then. */
const waits = async (at, stem, row, { gap = false, to = 'Feder', order = { fail: true } } = {}) => {
  at.disk(order)
  if (gap) await at.during(at.choose, to, { when: 'late', row })
  else {
    await goTo(at, to)
    await inPane(at, stem)
    await at.draw(row, '.split-pane')
    await at.page().locator('button[aria-label="Teilung schließen"]').first().click()
    await at.page().locator('.split-pane').waitFor({ state: 'detached' })
  }
  if (!await at.says(new RegExp(`„${stem}“ ist noch nicht gespeichert`, 'u'), 12_000)) throw new Error('the page does not wait')
}
/** The disk of this check refuses everybody. It works again right after a try has failed: the next one is seconds away. */
const justRefused = async (at) => {
  const tries = () => { try { return fs.readFileSync(path.join(at.profile.configHome, 'ink-failed.log'), 'utf8').length } catch { return 0 } }
  const had = tries(); await until(() => tries() > had, 'one more try has failed', 40_000, 20)
  at.disk(null)
}
const KEPT = (stem) => new RegExp(`„${stem}“.*FaNotes behält es`, 'u')
const MEMORY = (stem) => new RegExp(`„${stem}“.*nur noch in diesem Fenster`, 'u')
// The reporter cuts details after 300 characters. Keep the recovery evidence separate from the long question at quit.
const recoveryPages = (at) => {
  const directory = path.join(at.profile.userData, 'unsaved')
  const { createUnsavedStore } = createRequire(import.meta.url)('../electron/unsaved-work.cjs')
  return createUnsavedStore({ directory }).list().map(({ items }) => items.map(({ path, kind, data, base }) => {
    if (kind !== 'ink') return [path, kind]
    return [path, base, JSON.parse(data.drawingJson).strokes.map((stroke) => Math.round(stroke.points[0].y * 1000))]
  }))
}
/** Closes the app: whether it asks, whether the next start offers something, and what is in the files after that. `killed`: it is not closed, it is gone. */
const endAndRestore = async (at, { killed = false, inspect = false } = {}) => {
  let asked = false, question = ''
  if (!killed) {
    await at.close()
    asked = await Promise.race([at.page().locator(DIALOG).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false), at.gone(30_000).then(() => false)])
    if (asked) { question = (await at.page().locator(DIALOG).first().innerText()).replace(/\s+/gu, ' '); await at.page().locator(DIALOG).first().getByRole('button', { name: 'Ohne Speichern beenden', exact: true }).click().catch(() => undefined); await at.gone(20_000) }
  }
  await at.stop({ killed })
  const atExit = inspect ? recoveryPages(at) : undefined
  at.disk(null)
  await at.start()
  const offered = await at.page().locator(RECOVERY).first().waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)
  if (offered) {
    await at.page().locator(RECOVERY).first().getByRole('button', { name: 'Wiederherstellen', exact: true }).click()
    await at.page().locator(RECOVERY).first().waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined)
    await still(async () => JSON.stringify(await found(at)), 1200, 15_000)
  }
  return { asked, question, offered, files: await found(at), atExit }
}
const text = (value) => JSON.stringify(value)
/** What the sync of this app writes when another device has a newer version. */
const synced = (at, name, bytes) => at.page().evaluate(async ([name, source]) => { const { sync } = window.fanotes; const id = await sync.vaultId(); const done = await sync.write(name, new TextEncoder().encode(source), Date.now(), typeof id === 'string' ? id : id?.id); return JSON.stringify(done).slice(0, 200) }, [name, bytes]).catch((error) => String(error.message))
/** Why the page is kept, as the question at closing says it (UnsavedWorkDialogs). */
const WHY = { replaced: 'Unter diesem Namen liegt jetzt eine andere Notiz.', gone: 'Diese Notiz gibt es nicht mehr.', unclear: 'Ob es noch dieselbe Notiz ist, lässt sich nicht sicher sagen.', beside: 'Die Striche liegen neben der Seite, und diese Seite kann nicht grösser werden.' }

for (const how of ['desk-open', 'desk-gap']) await run(how, async (at) => {
  const number = await at.begin()
  await at.page().evaluate(() => { document.querySelector('.paper-view.unified-note-view').scrollTop = 200 })
  await at.ready()
  const sheet = await at.page().locator('.paper-view .unified-paper').first().boundingBox(), view = await at.page().locator('.paper-view').first().boundingBox()
  const spot = { x: Math.round(view.x + view.width / 2), y: Math.round(sheet.y - 70) }
  if (spot.y < view.y + 10) throw new Error('the desk above the sheet is not seen')
  if (how === 'desk-open') await quick(at, spot)
  else await at.during(at.choose, 'Feder', { when: 'late', press: () => quick(at, spot) })
  ok(`${how}: a stroke beside the sheet is on the note that was seen`, await at.comes('Heft', number + 1, IN_TIME), text(await found(at)))
  ok(`${how}: on its page, not off its edge`, (await at.strokes('Heft')).at(-1).points.every(({ x, y }) => x >= 0 && x <= 1 && y >= 0 && y <= 1))
  ok(`${how}: the next note has nothing of it`, (await at.strokes('Feder')).length === 1)
})
for (const how of ['bare-second', 'bare-second-rest']) await run(how, async (at) => {
  await at.begin('Leer')
  if (how === 'bare-second-rest') await sleep(10_000)
  await at.during(at.choose, 'Feder', { when: 'late', row: 3 })
  ok(`${how}: it is in the file within 3 s`, await at.comes('Leer', 2, IN_TIME), text([await found(at), await at.said()]))
  ok(`${how}: nothing is said`, !(await at.said()).length, text(await at.said()))
})

for (const how of ['foreign-draw', 'foreign-look', 'foreign-heal', 'foreign-gap']) await run(how, async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2, { gap: how === 'foreign-gap' })
  swap(at, 'Heft')
  if (how === 'foreign-heal') at.disk(null)
  await goTo(at, 'Heft'); await at.ready()
  if (how !== 'foreign-look') await at.draw(8)
  await sleep(1500)
  at.disk(null)
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT('Heft'), 30_000), text(await at.said()))
  const strokes = how === 'foreign-look' ? 1 : 2
  await at.comes('Heft', strokes, 15_000); await sleep(1500)
  const now = (await found(at))['Heft.famd']
  ok(`${how}: the note that has the name has its own strokes only`, now.length === strokes && near(now, 800) === 1, text(now))
  const end = await endAndRestore(at)
  ok(`${how}: the old page comes back whole, as one copy`, end.asked && same(copiesOf(end.files, 'Heft').map((list) => [list.length, near(list, 50)]), [[number + 1, 1]]), text(end))
  ok(`${how}: and nothing of it in the other note`, same(end.files['Heft.famd'], now), text(end.files))
})
await run('kept-shown', async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2)
  await goTo(at, 'Heft'); await at.ready()
  await goTo(at, 'Feder'); await at.ready()
  swap(at, 'Heft')
  at.disk(null)
  ok('kept-shown: it is said that the page is kept', await at.says(KEPT('Heft'), 60_000), text(await at.said()))
  await goTo(at, 'Heft'); await at.ready()
  await at.draw(8)
  ok('kept-shown: the other note is written on as any', await at.comes('Heft', 2), text(await found(at)))
  const end = await endAndRestore(at)
  ok('kept-shown: the page that was kept comes back', end.asked && same(copiesOf(end.files, 'Heft').map((list) => list.length), [number + 1]), text(end))
  ok('kept-shown: and not in the other note', end.files['Heft.famd'].length === 2 && !near(end.files['Heft.famd'], 50), text(end.files))
})
await run('kept-both', async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2)
  swap(at, 'Heft')
  at.disk(null)
  await at.says(KEPT('Heft'), 60_000)
  await goTo(at, 'Heft'); await at.ready()
  await at.draw(6)
  await at.comes('Heft', 2)
  await waits(at, 'Heft', 8)
  const end = await endAndRestore(at)
  ok('kept-both: the old page comes back as a copy', same(copiesOf(end.files, 'Heft').map((list) => [list.length, near(list, 50)]), [[number + 1, 1]]), text(end))
  ok('kept-both: the last stroke of the other note in its place', end.files['Heft.famd'].length === 3 && near(end.files['Heft.famd'], 800) === 1, text(end.files))
})
/** Little tells the two notes apart: one had no handwriting (`Leer`), or no text either (`Weiss`); a PDF. `pasted`: strokes of the old note are on the other one, elsewhere. */
for (const how of ['bare-replaced', 'bare-shown', 'blank-replaced', 'pdf-replaced', 'pdf-ink-replaced', 'first-sitting', 'first-reopened', 'pdf-reopened', 'pasted']) await run(how, async (at) => {
  const stem = { 'blank-replaced': 'Weiss', 'pdf-replaced': 'Blatt', 'pdf-ink-replaced': 'Blatt', 'pdf-reopened': 'Blatt', pasted: 'Heft' }[how] ?? 'Leer', pdf = stem !== 'Blatt' ? null : how === 'pdf-ink-replaced' ? fs.readFileSync(at.inVault('Blatt.pdf')) : makePdf(['[0 0 595 842]'], 'Ein anderes Blatt')
  if (stem === 'Weiss') { fs.writeFileSync(at.inVault('Weiss.md'), ''); await until(() => at.page().locator('.file-tree__entry-button').filter({ hasText: 'Weiss' }).count(), 'the blank note is listed', 15_000) }
  let mine = 1
  if (/^(?:bare|blank)/u.test(how)) { await at.open('Feder'); await at.mode('Stift'); await at.open(stem); await at.mode('Stift'); await at.ready() } else mine = await at.begin(stem) + 1
  if (/reopened/u.test(how)) { await goTo(at, 'Feder'); await at.ready(); await goTo(at, stem); await at.ready(); await at.draw(1); await at.comes(stem, mine); mine += 1 }
  // Its own places are other ones: Ctrl+V puts them beside where they were copied.
  const pasted = how === 'pasted' ? (await at.strokes(stem)).map((one) => ({ ...one, points: one.points.map((point) => ({ ...point, x: point.x + 0.02, y: point.y + 0.02 })) })) : []
  await waits(at, stem, 3, { gap: pdf !== null || how === 'first-sitting' })
  // Opened again it is shown with that stroke; the next one is refused as well, and the page is left once more.
  if (how === 'bare-shown') { await goTo(at, stem); await at.ready(); await waits(at, stem, 5, { gap: true }); mine += 1; await sleep(1500) }
  const strokes = [...pasted, line('andere', 0.8)]
  swap(at, stem, { pdf, strokes, ...(stem === 'Weiss' ? { text: '\n<!-- fanotes-ink:weiss-9 -->\n' } : {}) })
  at.disk(null)
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT(stem), 60_000), text(await at.said()))
  await sleep(1000)
  ok(`${how}: the other note has its own strokes only`, (await at.strokes(stem)).length === strokes.length, text(await found(at)))
  const end = await endAndRestore(at)
  ok(`${how}: the old ones come back as one copy`, same(copiesOf(end.files, stem).map((list) => list.length), [mine]), text(end))
  ok(`${how}: and not in the other note`, end.files[`${stem}.famd`].length === strokes.length, text(end.files))
})
/** The note on the screen: the disk refuses, another note takes the name, the disk is back. Its board cannot save there: the other note is shown. */
for (const how of ['open-replaced', 'pane-replaced', 'side-replaced']) await run(how, async (at) => {
  const stem = how === 'side-replaced' ? 'Blatt' : 'Heft', area = how === 'pane-replaced' ? '.split-pane' : '.paper-view'
  const beside = () => { try { return parseFamd(fs.readFileSync(at.inVault(`.fanotes/pdf-side/${stem}.pdf.famd`), 'utf8')).payload.ink.ink.flatMap((entry) => entry.ink.strokes).length } catch { return 0 } }
  let number = await at.begin(stem)
  if (how === 'side-replaced') {
    await at.mode('Tastatur')
    if (!await at.page().locator('.pdf-note-tools button[aria-label="Leere Seiten daneben"]').count()) {
      await at.page().locator('.pdf-note-more button, button.pdf-note-more').first().click()
      await at.page().locator('.ftb-row', { hasText: 'Leere Seiten daneben' }).first().click()
    } else await at.page().locator('.pdf-note-tools button[aria-label="Leere Seiten daneben"]').first().click()
    await at.page().locator('[data-pdf-side-page]').first().waitFor()
    await at.mode('Stift'); await at.ready()
  }
  if (how === 'pane-replaced') { await goTo(at, 'Feder'); await at.ready(); await inPane(at, stem) }
  at.disk({ fail: true })
  await at.draw(2, area)
  if (how === 'side-replaced') {
    const box = await at.page().locator('[data-pdf-side-page]').first().boundingBox()
    await quick(at, { x: Math.round(box.x + box.width * 0.3), y: Math.round(box.y + 260) })
  }
  ok(`${how}: (its save fails)`, await at.says(/nicht automatisch gespeichert/u), text(await at.said()))
  swap(at, stem, { pdf: stem === 'Blatt' ? makePdf(['[0 0 595 842]'], 'Ein anderes Blatt') : null })
  at.disk(null)
  number += 1
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT(stem), 30_000), text(await at.said()))
  await at.ready(area)
  ok(`${how}: once`, (await at.said()).filter((one) => KEPT(stem).test(one)).length === 1 && !(await at.said()).some((one) => /ANOTHER_NOTE|NOTE_UNSURE/u.test(one)), text(await at.said()))
  // What is written now is on the note that is seen now.
  await at.draw(8, area)
  ok(`${how}: the other note is shown and written on`, await at.comes(stem, 2, 8000), text(await found(at)))
  ok(`${how}: with nothing of the old one`, (how === 'side-replaced' || near((await found(at))[`${stem}.famd`], 800) === 1) && (await at.strokes(stem)).length === 2 && !beside(), text([await found(at), beside()]))
  const end = await endAndRestore(at)
  const copies = copiesOf(end.files, stem)
  ok(`${how}: the old page comes back whole, as one copy`, copies.length === 1 && copies[0].length === number, text(end))
  if (how === 'side-replaced') ok('side-replaced: with the stroke beside it', fs.readdirSync(at.inVault('.fanotes/pdf-side')).filter((name) => name.startsWith('Blatt (') && parseFamd(fs.readFileSync(at.inVault(`.fanotes/pdf-side/${name}`), 'utf8')).payload.ink.ink.flatMap((entry) => entry.ink.strokes).length === 1).length === 1, fs.readdirSync(at.inVault('.fanotes/pdf-side')).join())
  ok(`${how}: and the other note stays as it was`, end.files[`${stem}.famd`].length === 2 && !beside(), text([end.files, beside()]))
})
for (const how of ['trash-several', 'apart-inplace']) await run(how, async (at) => {
  await at.begin()
  const spot = await at.place(2)
  await at.page().locator('.file-tree__row', { hasText: 'Heft' }).first().click({ button: 'right' })
  await at.page().locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).first().waitFor()
  const rows = how === 'trash-several' ? [0, 60, 120] : [0]
  await at.during(inTrash, null, { when: 'late', several: rows.map((down) => ({ x: spot.x, y: spot.y + down })) })
  await at.says(KEPT('Heft'), 6000)
  if (how === 'apart-inplace') { fs.writeFileSync(at.inVault('Heft.md'), '# Heft\n\nEine neue Notiz, nur Text.\n'); await sleep(2000) }
  const end = await endAndRestore(at)
  ok(`${how}: every stroke of the gap comes back, in one copy`, same(copiesOf(end.files, 'Heft').map((list) => list.length), [rows.length]), text(end))
  ok(`${how}: no other note has one`, !end.files['Heft.famd'] && end.files['Feder.famd'].length === 1, text(end.files))
  const copy = fs.readdirSync(at.profile.vault).find((name) => /^Heft \(.*\.md$/u.test(name))
  ok(`${how}: with the text it was made on`, Boolean(copy) && fs.readFileSync(at.inVault(copy), 'utf8').includes('Heft beginnt so.'), copy)
})
/** What another device, the history or the app itself puts there is a version of the same note: the strokes join it. */
for (const how of ['same-sync', 'same-history', 'same-fanote', 'same-blank']) await run(how, async (at) => {
  const stem = how === 'same-blank' ? 'Weiss' : 'Heft'
  if (stem === 'Weiss') { fs.writeFileSync(at.inVault('Weiss.md'), ''); await until(() => at.page().locator('.file-tree__entry-button').filter({ hasText: 'Weiss' }).count(), 'the blank note is listed', 15_000) }
  const [old, oldInk] = how === 'same-history' ? ['md', 'famd'].map((end) => fs.readFileSync(at.inVault(`Heft.${end}`), 'utf8')) : []
  let number = 0
  if (stem === 'Weiss') { await at.open('Feder'); await at.mode('Stift'); await at.open(stem); await at.mode('Stift'); await at.ready() } else number = await at.begin()
  await waits(at, stem, 2, { gap: how === 'same-blank' })
  const write = (name, bytes) => synced(at, name, bytes)
  let expected = number + 1
  await justRefused(at)
  if (how === 'same-sync') {
    // The other device wrote more text and a stroke, and has another clock.
    const body = fs.readFileSync(at.inVault('Heft.md'), 'utf8').replace('Heft beginnt so.', 'Heft geht auf dem Tablet weiter.')
    const { payload } = parseFamd(fs.readFileSync(at.inVault('Heft.famd'), 'utf8'))
    payload.ink = { ...payload.ink, updatedAt: '2027-01-05T08:00:00.000Z', strokes: [...payload.ink.strokes, line('tablet', 0.7)] }
    const done = [await write('Heft.famd', serializeFamd(body, payload)), await write('Heft.md', body)]
    expected += 1
    ok('same-sync: (the version of the other device is there)', fs.readFileSync(at.inVault('Heft.md'), 'utf8').includes('Tablet') && (await at.strokes('Heft')).length === number + 1, text(done))
  }
  if (how === 'same-history') {
    // The version from before the first stroke: that one is taken back, the one that waits joins.
    arrives(at, 'Heft.famd', oldInk); arrives(at, 'Heft.md', old)
    expected -= 1
  }
  if (how === 'same-blank') {
    // The first handwriting of the other device: not a word of the note is another one.
    const body = '\n<!-- fanotes-ink:weiss-1 -->\n'
    const done = [await write('Weiss.famd', serializeFamd(body, { ...ink('Weiss'), ink: { ...ink('Weiss').ink, strokes: [line('tablet', 0.7)] } })), await write('Weiss.md', body)]
    expected += 1
    ok('same-blank: (the first handwriting of the other device is there)', (await at.strokes('Weiss')).length === 1, text(done))
  }
  if (how === 'same-fanote') {
    // The new format is switched on now: before, the app itself would convert the note at a moment of its own.
    const done = await at.page().evaluate(async () => { const { settings } = await window.fanotes.bootstrap(); await window.fanotes.saveSettings({ ...settings, experimentalFanoteFormat: true }); return JSON.stringify(await window.fanotes.fanoteConvert.batch({})).slice(0, 300) }).catch((error) => String(error.message))
    await until(async () => { if (fs.existsSync(at.inVault('Heft.fanote'))) return true; await at.page().evaluate(() => { void window.fanotes.fanoteConvert.batch({}) }); return false }, 'the note is converted', 30_000, 1000).catch(() => {})
    ok('same-fanote: (the note is a .fanote now)', fs.existsSync(at.inVault('Heft.fanote')), done)
  }
  at.disk(null)
  const there = await at.comes(stem, expected, 45_000)
  await sleep(1000)
  ok(`${how}: the strokes are in the note, each once`, there && (await at.strokes(stem)).length === expected, text([await found(at), expected, await at.said()]))
  ok(`${how}: it is never taken for another note`, !(await at.said()).some((one) => KEPT(stem).test(one)), text(await at.said()))
  if (how === 'same-fanote') {
    // And back: the page that waits now comes from the archive.
    await waits(at, 'Heft', 4, { order: { fail: true, archive: true } })
    at.disk(null)
    const done = await at.page().evaluate(async () => JSON.stringify(await window.fanotes.fanoteConvert.revert(null)).slice(0, 300)).catch((error) => String(error.message))
    ok('same-fanote: (and an .md again)', fs.existsSync(at.inVault('Heft.md')), done)
    const back = await at.comes('Heft', expected + 1, 45_000)
    ok('same-fanote: converted back, the next stroke is in the note as well', back, text([await found(at), await at.said()]))
  }
  const end = await endAndRestore(at)
  ok(`${how}: and there is no copy`, !end.asked && !end.offered && !copiesOf(end.files, stem).length, text(end))
})
/** The drive is pulled while a page waits, and comes back. `away-empty`: an empty folder stands at its place meanwhile. */
for (const how of ['away', 'away-empty']) await run(how, async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2)
  const aside = `${at.profile.vault}-aside`
  fs.renameSync(at.profile.vault, aside)
  if (how === 'away-empty') fs.mkdirSync(at.profile.vault)
  at.disk(null)
  await sleep(14_000)
  ok(`${how}: the note is not another one because it is away`, !(await at.said()).some((one) => KEPT('Heft').test(one)), text(await at.said()))
  if (how === 'away-empty') { ok('away-empty: nothing is written into the empty folder', !fs.readdirSync(at.profile.vault).some((name) => name.startsWith('Heft'))); fs.rmSync(at.profile.vault, { recursive: true }) }
  fs.renameSync(aside, at.profile.vault)
  ok(`${how}: saved once the drive is back`, await at.comes('Heft', number + 1, 45_000), text([await found(at), await at.said()]))
})
/** The note gets another name, or its folder another place, in the app or outside of it; another note then gets the old name. */
for (const how of ['rename-wait', 'folder-wait', 'folder-outside']) await run(how, async (at) => {
  const inFolder = how !== 'rename-wait'
  if (inFolder) {
    fs.mkdirSync(at.inVault('Mappe'))
    for (const end of ['md', 'famd']) fs.renameSync(at.inVault(`Heft.${end}`), at.inVault(`Mappe/Heft.${end}`))
    const row = at.page().locator('.file-tree__row', { hasText: 'Mappe' }).first()
    await row.waitFor({ timeout: 20_000 })
    if (!await at.page().locator('.file-tree__entry-button').filter({ hasText: 'Heft' }).count()) await row.click()
    await at.page().locator('.file-tree__entry-button').filter({ hasText: 'Heft' }).first().waitFor()
  }
  const [old, now] = inFolder ? ['Mappe/Heft', 'Physik/Heft'] : ['Heft', 'Physik']
  await at.open('Feder'); await at.mode('Stift'); await goTo(at, 'Heft'); await at.mode('Stift'); await at.ready()
  await at.draw(0)
  await until(async () => (await at.strokes(old)).length === 2, 'the first stroke', 12_000)
  await waits(at, 'Heft', 2)
  await justRefused(at)
  if (how === 'folder-outside') fs.renameSync(at.inVault('Mappe'), at.inVault('Physik'))
  else {
    await menu(at.page(), inFolder ? 'Mappe' : 'Heft', 'Umbenennen')
    await at.page().locator('.file-tree__rename-input').fill('Physik')
    await at.page().locator('.file-tree__rename-input').press('Enter')
    await until(() => fs.existsSync(at.inVault(`${now}.famd`)), 'the new name', 20_000)
  }
  if (inFolder) fs.mkdirSync(at.inVault('Mappe'), { recursive: true })
  swap(at, old)
  const there = await until(async () => (await at.strokes(now)).length === 3, 'the stroke under the new name', 30_000, 200).then(() => true, () => false)
  await sleep(1000)
  ok(`${how}: the note that got the old name has its own stroke only`, same((await found(at))[`${old}.famd`], [800]), text(await found(at)))
  if (how !== 'folder-outside') ok(`${how}: the stroke is in its note under the new name, once`, there && (await at.strokes(now)).length === 3, text([await found(at), await at.said()]))
  else if (!there) {
    // Nobody told the app where the folder went: it is a copy then, never lost.
    const end = await endAndRestore(at)
    ok('folder-outside: the page comes back', Object.entries(end.files).some(([name, list]) => name !== `${old}.famd` && list.length === 3), text(end))
  }
})
await run('several', async (at) => {
  await at.open('Dritte'); await at.mode('Stift')
  await at.begin()
  await waits(at, 'Heft', 2, { to: 'Feder' }); await at.ready()
  await waits(at, 'Feder', 3, { to: 'Dritte' }); await at.ready()
  await waits(at, 'Dritte', 4, { to: 'Text' })
  at.disk(null)
  for (const [stem, number] of [['Heft', 3], ['Feder', 2], ['Dritte', 2]]) await at.comes(stem, number, 45_000)
  await sleep(1000)
  ok('several: three pages that wait are each in their own note, once', same(await pages(at), { Heft: 3, Feder: 2, Dritte: 2, Text: 0 }), text([await found(at), await at.said()]))
})
await run('reopen-wait', async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2)
  await goTo(at, 'Heft'); await at.ready()
  await at.draw(4)
  await sleep(1500)
  at.disk(null)
  await at.comes('Heft', number + 2, 45_000); await sleep(6000)
  ok('reopen-wait: opened again and written on, both strokes are there, each once', (await at.strokes('Heft')).length === number + 2 && at.versions('Heft') === 1, text([await found(at), await at.said()]))
})
/** No room for the notes: the page waits. `full-both`: another note has the name, so only the recovery is left, and there is no room for that either. */
await run('full', async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2, { gap: true, order: { fail: true, code: 'ENOSPC' } })
  await sleep(9000)
  ok('full: it is not said to be more than waiting', !(await at.said()).some((one) => KEPT('Heft').test(one) || MEMORY('Heft').test(one)), text(await at.said()))
  at.disk(null)
  ok('full: saved once there is room', await at.comes('Heft', number + 1, 45_000), text([await found(at), await at.said()]))
})
await run('full-both', async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2, { order: { fail: true, code: 'ENOSPC', profile: 'full' } })
  swap(at, 'Heft')
  at.disk({ profile: 'full' })
  ok('full-both: it is said that it is only in this window', await at.says(MEMORY('Heft'), 60_000), text(await at.said()))
  ok('full-both: and not that it is kept', !(await at.said()).some((one) => KEPT('Heft').test(one)), text(await at.said()))
  at.disk(null)
  ok('full-both: with room again it is stored, and that is said', await at.says(KEPT('Heft'), 45_000), text(await at.said()))
  const end = await endAndRestore(at, { killed: true })
  ok('full-both: and it is, also without an orderly end', end.offered && same(copiesOf(end.files, 'Heft').map((list) => list.length), [number + 1]), text(end))
})
/** In each state: `retry` waits for the disk, `apart` has another note under its name, `shown` is on a board again. */
for (const how of ['killed-retry', 'killed-apart', 'quit-retry', 'quit-apart', 'quit-shown', 'quit-replaced']) await run(how, async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2)
  const apart = /apart|replaced/u.test(how)
  if (apart) swap(at, 'Heft')
  if (/apart/u.test(how)) { at.disk(null); await at.says(KEPT('Heft'), 60_000) }
  if (how === 'killed-retry') await until(() => { try { return fs.readdirSync(at.profile.configHome, { recursive: true }).some((name) => /unsaved[\\/][^\\/]+[\\/]batch\.json$/u.test(name)) } catch { return false } }, 'the page is stored after the second try', 40_000).catch(() => undefined)
  if (how === 'quit-shown') { await goTo(at, 'Heft'); await at.ready(); await at.draw(6) }
  const end = await endAndRestore(at, { killed: how.startsWith('killed'), inspect: true })
  const mine = number + (how === 'quit-shown' ? 2 : 1)
  if (!how.startsWith('killed')) ok(`${how}: the app asks before it closes`, end.asked, text(end))
  const restored = end.offered && (apart ? same(copiesOf(end.files, 'Heft').map((list) => list.length), [mine]) && same(end.files['Heft.famd'], [800]) : end.files['Heft.famd']?.length === mine && !copiesOf(end.files, 'Heft').length)
  if (!restored) console.log(`${how}: recovery`, text({ offered: end.offered, files: end.files, atExit: end.atExit, remaining: recoveryPages(at) }))
  ok(`${how}: the next start brings it back, once`, restored)
})
/** Notes as the app makes them, with their title only: the title is the name of the file, so it says nothing about which note this is. */
for (const how of ['title-ink', 'title-ink-draw', 'title-bare']) await run(how, async (at) => {
  const stem = how === 'title-bare' ? 'Leer' : 'Heft'
  let mine = 1
  if (stem === 'Leer') { await at.open('Feder'); await at.mode('Stift'); await at.open(stem); await at.mode('Stift'); await at.ready() } else mine = await at.begin() + 1
  await waits(at, stem, 2)
  swap(at, stem, { text: `# ${stem}\n\n<!-- fanotes-ink:${stem.toLowerCase()}-9 -->\n` })
  if (how === 'title-ink-draw') { await goTo(at, stem); await at.ready(); await at.draw(8) }
  at.disk(null)
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT(stem), 60_000), text(await at.said()))
  const strokes = how === 'title-ink-draw' ? 2 : 1
  await at.comes(stem, strokes, 15_000); await sleep(1500)
  const now = (await found(at))[`${stem}.famd`]
  ok(`${how}: the other note has its own strokes only`, now.length === strokes && near(now, 800) === 1, text(now))
  const end = await endAndRestore(at)
  ok(`${how}: the question at closing says why`, end.question.includes(WHY.replaced), end.question)
  ok(`${how}: the old page comes back whole, as one copy`, same(copiesOf(end.files, stem).map((list) => list.length), [mine]) && same(end.files[`${stem}.famd`], now), text(end.files))
})
await run('title-replaced', async (at) => {
  const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
  const number = await at.begin()
  await until(async () => (await at.strokes('Heft')).length === number, 'packed', 20_000)
  const source = serializeFamd('# Heft\n\n<!-- fanotes-ink:heft-9 -->\n', { ...ink('Heft'), ink: { ...ink('Heft').ink, createdAt: NEWER, updatedAt: NEWER, strokes: [line('andere', 0.8)] } })
  const { bytes } = await store.core.writeFanote({ kind: 'famd', title: 'Heft', created: NEWER, modified: NEWER, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': new TextEncoder().encode(source), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  await at.during(at.choose, 'Feder', { when: 'late' })
  arrives(at, 'Heft.fanote', bytes)
  // The pen writes on: nothing is packed meanwhile.
  const spot = await at.place(6)
  await at.pen('mousePressed', spot)
  for (let step = 0; step < 60; step += 1) { await at.pen('mouseMoved', { x: spot.x + step, y: spot.y }); await sleep(35) }
  await at.pen('mouseReleased', { x: spot.x + 60, y: spot.y })
  await sleep(12_000)
  const now = await found(at)
  ok('title-replaced: the new .fanote has only its own stroke', same(now['Heft.fanote'], [800]), text([now, await at.said()]))
  const end = await endAndRestore(at)
  ok('title-replaced: and the old one is there whole', copiesOf(end.files, 'Heft').filter((list) => list.length === number + 1).length === 1, text(end))
}, { archive: true })

/** Below a sheet that is shorter than the window: the page grows down for the strokes, as when one writes on there. `Kurz` has a stroke, a text box and a link of its own. */
for (const how of ['below-bare', 'below-ink']) await run(how, async (at) => {
  const stem = how === 'below-bare' ? 'Leer' : 'Kurz'
  /** How far down the sheet things are, in px of the sheet as it was seen; a page of 900 px is as wide as the sheet. */
  const page = () => { try { return parseFamd(fs.readFileSync(at.inVault(`${stem}.famd`), 'utf8')).payload } catch { return null } }
  const places = (wide) => { const now = page(), high = now.ink.sourceHeight * wide / now.ink.sourceWidth; return { strokes: now.ink.strokes.map((one) => [one.points[0].x * wide, ...[Math.min, Math.max].map((most) => most(...one.points.map(({ y }) => y)) * high)].map(Math.round)), box: (now.textFields ?? []).map(({ x, y }) => [x * wide, y * high].map(Math.round)), high: Math.round(high) } }
  if (stem === 'Kurz') {
    const words = '# Kurz\n\nKurz beginnt so.\n\n<!-- fanotes-ink:kurz-1 -->\n', kurz = ink('Kurz')
    arrives(at, 'Kurz.famd', serializeFamd(words, { ...kurz, ink: { ...kurz.ink, sourceHeight: 330, strokes: [line('alt-Kurz', 0.5)] }, textFields: [{ id: 'tf-kurz', page: 1, x: 0.5, y: 0.6, width: 0.2, fontSize: 16, text: 'Kasten', updatedAt: 1000 }] }))
    arrives(at, 'Kurz.md', words)
    await until(() => at.page().locator('.file-tree__entry-button').filter({ hasText: 'Kurz' }).count(), 'the short note is listed', 15_000)
  }
  await at.open('Feder'); await at.mode('Stift')
  await at.open(stem); await at.mode('Stift'); await at.ready()
  const sheet = await at.page().locator('.paper-view .unified-paper').first().boundingBox(), view = await at.page().locator('.paper-view').first().boundingBox()
  const downs = [60, 120].map((more) => Math.round(sheet.y + sheet.height + more)), x = Math.round(sheet.x + sheet.width / 2)
  if (downs[1] > view.y + view.height - 20) throw new Error(`the sheet is not short: ${text([sheet, view])}`)
  // A stroke on the open board first: from then on the file has the page as it is on the screen.
  if (stem === 'Kurz') { await quick(at, { x, y: Math.round(sheet.y + sheet.height / 2) }); if (!await at.comes(stem, 2)) throw new Error('the first stroke was not saved') }
  const before = page() && places(sheet.width)
  await at.during(at.choose, 'Feder', { when: 'late', several: downs.map((y) => ({ x, y })) })
  const old = before?.strokes.length ?? 0
  ok(`${how}: both strokes below the sheet are in the note that was seen within 3 s`, await at.comes(stem, old + 2, IN_TIME), text([await found(at), await at.said()]))
  const now = places(sheet.width), wanted = downs.map((y) => [x - sheet.x, y - sheet.y, y - sheet.y])
  ok(`${how}: where they were drawn, not on its edge`, now.strokes.slice(-2).every((one, index) => one.every((value, part) => Math.abs(value - wanted[index][part]) <= 3)), text([now, wanted.map((one) => one.map(Math.round)), sheet.height]))
  ok(`${how}: the page has grown for them`, now.high >= wanted[1][1], text([now.high, wanted[1][1]]))
  if (before) ok(`${how}: what the page had stands where it stood`, now.box.length === 1 && [...before.strokes, ...before.box].flat().every((value, index) => Math.abs(value - [...now.strokes.slice(0, old), ...now.box].flat()[index]) <= 1), text([before, now]))
  ok(`${how}: nothing is said`, !(await at.said()).some((one) => WAITS.test(one) || KEPT(stem).test(one)), text(await at.said()))
  await at.open(stem); await at.ready(); await sleep(900)
  ok(`${how}: opened again, each once, and the next note has none`, (await at.strokes(stem)).length === old + 2 && (await at.strokes('Feder')).length === 1, text(await found(at)))
  const again = await at.page().locator('.paper-view .unified-paper').first().boundingBox()
  ok(`${how}: the sheet is long enough to show them`, again.height >= wanted[1][1], text([again.height, wanted[1][1]]))
})
/** Beside a page of a PDF, which cannot grow: the stroke is kept apart, and that is said. */
await run('beside-pdf', async (at) => {
  const number = await at.begin('Blatt')
  const view = await at.page().locator('.paper-view').first().boundingBox()
  // As wide as the window the sheet leaves no desk: zoomed out it does.
  await at.page().mouse.move(view.x + 400, view.y + 400)
  await at.page().keyboard.down('Control'); for (let step = 0; step < 8; step += 1) { await at.page().mouse.wheel(0, 200); await sleep(80) } await at.page().keyboard.up('Control')
  await at.ready()
  const sheet = await at.page().locator('.paper-view .unified-paper').first().boundingBox()
  const spot = { x: Math.round((view.x + sheet.x) / 2), y: Math.round(view.y + 250) }
  if (sheet.x - view.x < 80) throw new Error(`no desk beside the PDF: ${text([sheet, view])}`)
  const old = await found(at)
  await at.during(at.choose, 'Feder', { when: 'late', press: () => Promise.all([at.pen('mousePressed', spot), ...Array.from({ length: 8 }, (_, step) => at.pen('mouseMoved', { x: spot.x, y: spot.y + (step + 1) * 8 })), at.pen('mouseReleased', { x: spot.x, y: spot.y + 64 })]) })
  ok('beside-pdf: it is said that the stroke is kept', await at.says(KEPT('Blatt'), 20_000), text(await at.said()))
  ok('beside-pdf: nothing is squeezed onto the page', same(await found(at), old) && (await at.strokes('Blatt')).length === number, text([old, await found(at)]))
  const end = await endAndRestore(at)
  ok('beside-pdf: the question at closing says why', end.asked && end.question.includes(WHY.beside), end.question)
  ok('beside-pdf: a copy has the stroke', copiesOf(end.files, 'Blatt').length === 1, text(end.files))
})

/** The text of the open note changes: by another program, by the sync, or typed here. It is the same note, and so is its next page. */
for (const how of ['bare-ext-text', 'bare-sync-text', 'bare-typed', 'ink-ext-text']) await run(how, async (at) => {
  const stem = how === 'ink-ext-text' ? 'Heft' : 'Leer'
  await at.open('Feder'); await at.mode('Stift')
  await at.open(stem); await at.mode('Stift'); await at.ready()
  const old = (await at.strokes(stem)).length
  const words = fs.readFileSync(at.inVault(`${stem}.md`), 'utf8').replace('beginnt so.', 'beginnt ganz anders.\n\nVom Tablet ergänzt.')
  if (how === 'bare-typed') {
    await at.mode('Tastatur')
    await at.page().locator('.paper-view .cm-content').first().click()
    await at.page().keyboard.press('Control+End'); await at.page().keyboard.type('Vom Tablet ergänzt. ')
    await until(() => fs.readFileSync(at.inVault('Leer.md'), 'utf8').includes('ergänzt'), 'the text is saved', 15_000)
    await at.mode('Stift')
  } else if (how === 'bare-sync-text') await synced(at, 'Leer.md', words)
  else arrives(at, `${stem}.md`, words)
  await until(() => at.page().evaluate(() => document.querySelector('.paper-view .cm-content')?.textContent.includes('ergänzt')), 'the open tab shows the new text', 20_000)
  await at.ready()
  await at.during(at.choose, 'Feder', { when: 'late', row: 3 })
  ok(`${how}: the stroke is in its note within 3 s`, await at.comes(stem, old + 1, IN_TIME), text([await found(at), await at.said()]))
  ok(`${how}: nothing is said`, !(await at.said()).length, text(await at.said()))
  const end = await endAndRestore(at)
  ok(`${how}: closing asks nothing, there is no copy`, !end.asked && !end.offered && !copiesOf(end.files, stem).length, text(end))
  ok(`${how}: the new text is there`, fs.readFileSync(at.inVault(`${stem}.md`), 'utf8').includes('ergänzt'))
})
/** The same with a stroke on the open board that the disk refused. */
for (const how of ['open-ext-ink', 'open-ext-bare', 'open-sync-bare']) await run(how, async (at) => {
  const stem = how === 'open-ext-ink' ? 'Heft' : 'Leer'
  let number = 1
  if (stem === 'Leer') { await at.open('Feder'); await at.mode('Stift'); await at.open(stem); await at.mode('Stift'); await at.ready() } else number = await at.begin() + 1
  at.disk({ fail: true })
  await at.draw(2)
  ok(`${how}: (its save fails)`, await at.says(/nicht automatisch gespeichert/u), text(await at.said()))
  const words = fs.readFileSync(at.inVault(`${stem}.md`), 'utf8').replace('beginnt so.', 'beginnt ganz anders.\n\nVom Tablet ergänzt.')
  if (how === 'open-sync-bare') await synced(at, `${stem}.md`, words); else arrives(at, `${stem}.md`, words)
  await until(() => at.page().evaluate(() => document.querySelector('.paper-view .cm-content')?.textContent.includes('ergänzt')), 'the open tab shows the new text', 20_000)
  at.disk(null)
  await at.draw(4)
  ok(`${how}: both strokes are in the note`, await at.comes(stem, number + 1, 20_000), text([await found(at), await at.said()]))
  ok(`${how}: it is not taken for another note`, !(await at.said()).some((one) => KEPT(stem).test(one)), text(await at.said()))
  const end = await endAndRestore(at)
  ok(`${how}: closing asks nothing, there is no copy`, !end.asked && !end.offered && !copiesOf(end.files, stem).length, text(end))
})
/** On the open board nobody can say whether it is the same note: nothing is written into that file, and the page is kept. */
for (const how of ['open-textonly', 'open-bare']) await run(how, async (at) => {
  const stem = how === 'open-bare' ? 'Leer' : 'Heft'
  let mine = 1
  if (stem === 'Leer') { await at.open('Feder'); await at.mode('Stift'); await at.open(stem); await at.mode('Stift'); await at.ready() } else mine = await at.begin() + 1
  at.disk({ fail: true })
  await at.draw(2)
  ok(`${how}: (its save fails)`, await at.says(/nicht automatisch gespeichert/u), text(await at.said()))
  // Another note that is only text; or one with handwriting where there was none.
  if (how === 'open-textonly') swap(at, stem, { text: '# Heft\n\nEine ganz andere Notiz.\n', strokes: [] }); else swap(at, stem)
  at.disk(null)
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT(stem), 40_000), text(await at.said()))
  await sleep(2000)
  const now = await found(at)
  ok(`${how}: the other note has nothing of the old one`, same(now[`${stem}.famd`] ?? [], how === 'open-bare' ? [800] : []) && fs.readFileSync(at.inVault(`${stem}.md`), 'utf8').includes('Eine ganz andere Notiz.'), text(now))
  const end = await endAndRestore(at)
  ok(`${how}: the question at closing says why`, Object.values(WHY).some((one) => end.question.includes(one)), end.question)
  ok(`${how}: the old page comes back whole, as one copy`, same(copiesOf(end.files, stem).map((list) => list.length), [mine]) && same(end.files[`${stem}.famd`] ?? [], now[`${stem}.famd`] ?? []), text(end.files))
})
/** The first stroke of a note is not saved yet, and another note that is only text gets the name while the tab is open: its text is taken in, the stroke never goes in. */
for (const how of ['textonly-gap', 'textonly-open']) await run(how, async (at) => {
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Leer'); await at.mode('Stift'); await at.ready()
  if (how === 'textonly-gap') await waits(at, 'Leer', 2, { gap: true })
  else { at.disk({ fail: true }); await at.draw(2); ok('textonly-open: (its save fails)', await at.says(/nicht automatisch gespeichert/u), text(await at.said())) }
  swap(at, 'Leer', { text: '# Leer\n\nEine ganz andere Notiz.\n', strokes: [] })
  // The tab has the new text by then.
  await sleep(3000)
  at.disk(null)
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT('Leer'), 60_000), text([await found(at), await at.said()]))
  await sleep(1500)
  ok(`${how}: the other note has nothing of it`, !(await found(at))['Leer.famd'], text(await found(at)))
  // What is written on that note now is its own.
  if (how === 'textonly-gap') await goTo(at, 'Leer')
  await at.ready(); await at.draw(5)
  ok(`${how}: a stroke on that note is in its file`, await at.comes('Leer', 1, 12_000), text([await found(at), await at.said()]))
  const end = await endAndRestore(at)
  ok(`${how}: the next start makes a copy with the old stroke`, end.asked && same(copiesOf(end.files, 'Leer').map((list) => list.length), [1]) && end.files['Leer.famd']?.length === 1, text(end))
})
/** What tells the note from others cannot be read as it is opened. `late`: a moment later it can. `missing`: never, and another note takes the name. */
for (const how of ['name-late', 'name-missing', 'name-missing-text']) await run(how, async (at) => {
  await at.open('Feder'); await at.mode('Stift'); await at.ready()
  at.disk({ names: 'fail' })
  await at.open('Leer'); await at.mode('Stift'); await at.ready()
  if (how !== 'name-late') await sleep(6000)
  await at.during(at.choose, 'Feder', { when: 'late', row: 3 })
  if (how === 'name-late') {
    await sleep(1500)
    ok('name-late: nothing is written while nobody knows whose it is', !(await at.strokes('Leer')).length)
    at.disk(null)
    ok('name-late: then the stroke is in its note', await at.comes('Leer', 1, 20_000), text([await found(at), await at.said()]))
    await sleep(1500)
    ok('name-late: once, and not in a copy', same(await pagesOf(at, 'Leer'), [1]), text(await found(at)))
    return
  }
  if (how === 'name-missing-text') {
    swap(at, 'Leer', { text: '# Leer\n\nEine ganz andere Notiz.\n', strokes: [] })
    await sleep(2500)
    const end = await endAndRestore(at)
    ok('name-missing-text: closing asks, and the next start puts the stroke into a copy', end.asked && same(copiesOf(end.files, 'Leer').map((list) => list.length), [1]), text(end))
    ok('name-missing-text: the other note has nothing of it', !end.files['Leer.famd'] && fs.readFileSync(at.inVault('Leer.md'), 'utf8') === '# Leer\n\nEine ganz andere Notiz.\n', text(end.files))
    return
  }
  swap(at, 'Leer')
  at.disk(null)
  await sleep(12_000)
  ok('name-missing: the other note has its own stroke only', same((await found(at))['Leer.famd'], [800]), text([await found(at), await at.said()]))
  ok('name-missing: it is said that the stroke is not in the note', (await at.said()).some((one) => /„Leer“/u.test(one)), text(await at.said()))
  const end = await endAndRestore(at)
  ok('name-missing: closing asks, and the stroke comes back as a copy', end.asked && same(copiesOf(end.files, 'Leer').map((list) => list.length), [1]) && same(end.files['Leer.famd'], [800]), text(end))
})

/**
 * A PDF of the note's name and its handwriting arrive: `X.famd` is the PDF's now. `sure: false`: nobody can say whose it is.
 * Whose the file is comes first (electron/famdOwner.mjs), then whether the strokes were made on the note that is there.
 */
const pdfComes = (at, stem, { sure = true, words = '' } = {}) => {
  const page = ink(stem)
  arrives(at, `${stem}.pdf`, makePdf(['[0 0 595 842]'], stem))
  arrives(at, `${stem}.famd`, serializeFamd(words, { ...page, updatedAt: NEWER, ...(sure ? { pdfFrame: 2 } : {}), ink: { ...page.ink, createdAt: NEWER, updatedAt: NEWER, strokes: [line('des-pdfs', 0.8)], ...(sure ? { pdfLayout: { column: 700, top: 24, gap: 18, border: 1 } } : {}) } }))
  return fs.readFileSync(at.inVault(`${stem}.famd`))
}
const unchanged = (at, name, bytes) => fs.existsSync(at.inVault(name)) && fs.readFileSync(at.inVault(name)).equals(bytes)
const conflicts = (at, stem) => fs.readdirSync(at.profile.vault).filter((name) => name.startsWith(`${stem} (Konflikt`))
const NOT_SAVED = (stem) => new RegExp(`„${stem}“ ist noch nicht gespeichert`, 'u')
/** The PDF gets a name of its own in the app, and takes its handwriting along. */
const pdfMoves = (at, stem) => at.page().evaluate(async (name) => { await window.fanotes.renameEntry(`${name}.pdf`, 'Papier.pdf') }, stem)
/** The answer changes in the very moment of the stroke: the window learns it between the press and the save. It is said, and it is kept until the note may be written on. */
for (const how of ['owner-gap', 'owner-quit', 'owner-other']) await run(how, async (at) => {
  if (how === 'owner-gap') {
    // The PDF is there already and the note may be written on: the window knows of both, so it hears at the press that its handwriting has come.
    arrives(at, 'Leer.pdf', makePdf(['[0 0 595 842]'], 'Leer'))
    await until(() => at.page().evaluate(async () => (await window.fanotes.famdOwner('Leer.md'))?.outcome === 'note'), 'the app sees the PDF', 15_000)
  }
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Leer'); await at.mode('Stift'); await at.ready()
  const spot = await at.place(2)
  let theirs = null
  const lift = () => at.pen('mouseReleased', { x: spot.x + 64, y: spot.y })
  // `owner-gap`: the pen stays down until the window has heard it. Were the stroke not known as the user's own, its page would count as saved then.
  await at.during(at.choose, 'Feder', { when: 'late', press: () => { theirs = pdfComes(at, 'Leer'); return how === 'owner-gap' ? Promise.all([at.pen('mousePressed', spot), ...Array.from({ length: 8 }, (_, step) => at.pen('mouseMoved', { x: spot.x + (step + 1) * 8, y: spot.y }))]) : quick(at, spot) } })
  if (how === 'owner-gap') { for (let step = 0; step < 15; step += 1) { await sleep(100); await at.pen('mouseMoved', { x: spot.x + 64 + step % 2, y: spot.y }) } await lift() }
  ok(`${how}: it is said that the stroke is not saved`, await at.says(NOT_SAVED('Leer'), 12_000), text([await found(at), await at.said()]))
  ok(`${how}: the handwriting of the PDF keeps every byte`, unchanged(at, 'Leer.famd', theirs))
  if (how === 'owner-other') {
    arrives(at, 'Leer.md', '# Leer\n\nEine ganz andere Notiz.\n')
    await sleep(12_000)
    ok('owner-other: while the file is not the note\'s nothing is decided about the stroke', !(await at.said()).some((one) => KEPT('Leer').test(one)) && unchanged(at, 'Leer.famd', theirs), text(await at.said()))
  }
  if (how === 'owner-quit') {
    const first = await endAndRestore(at)
    ok('owner-quit: closing asks, and the next start offers the stroke', first.asked && first.question.includes('Leer') && first.offered, text(first))
    ok('owner-quit: it is not put into the file of the PDF', unchanged(at, 'Leer.famd', theirs))
  }
  await pdfMoves(at, 'Leer')
  if (how === 'owner-other') {
    ok('owner-other: then it is another note, and the stroke is kept for a copy', await at.says(KEPT('Leer'), 60_000), text([await found(at), await at.said()]))
    ok('owner-other: that note has nothing of it', !(await found(at))['Leer.famd'], text(await found(at)))
    const end = await endAndRestore(at)
    ok('owner-other: which the next start makes', same(copiesOf(end.files, 'Leer').map((list) => list.length), [1]) && !end.files['Leer.famd'] && unchanged(at, 'Papier.famd', theirs), text(end))
    return
  }
  if (how === 'owner-quit') {
    const again = await endAndRestore(at)
    ok('owner-quit: still there at the start after that', again.offered, text(again))
  }
  ok(`${how}: once the PDF has its own name the stroke is in the note, once`, await at.comes('Leer', 1, 45_000) && !copiesOf(await found(at), 'Leer').length, text([await found(at), await at.said()]))
  ok(`${how}: and the PDF has its own handwriting`, unchanged(at, 'Papier.famd', theirs))
})
/** The app knows already that this note cannot be written on: the stroke is not begun, as on an open board, and one sentence says why. */
await run('owner-press', async (at) => {
  const theirs = pdfComes(at, 'Leer')
  await until(() => at.page().evaluate(async () => (await window.fanotes.famdOwner('Leer.md'))?.says), 'the app sees the PDF', 15_000)
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Leer'); await at.mode('Stift'); await at.ready()
  const spot = await at.place(2)
  await sleep(1000)
  await at.during(at.choose, 'Feder', { when: 'late', press: () => quick(at, spot) })
  ok('owner-press: the sentence says why', await at.says(/gehört zu ihm/u, 5000), text(await at.said()))
  await sleep(8000)
  ok('owner-press: no stroke waits that could never be saved', !(await at.said()).some((one) => NOT_SAVED('Leer').test(one)), text(await at.said()))
  ok('owner-press: nobody has it', unchanged(at, 'Leer.famd', theirs) && (await at.strokes('Feder')).length === 1, text(await found(at)))
  const end = await endAndRestore(at)
  ok('owner-press: closing asks nothing', !end.asked && !end.offered, text(end))
})
/** Another note has the name, and whose its handwriting is nobody can say: a save would keep a conflict copy first. For strokes that never go in there is none. */
await run('owner-unclear', async (at) => {
  const number = await at.begin()
  await waits(at, 'Heft', 2)
  const theirs = pdfComes(at, 'Heft', { sure: false })
  arrives(at, 'Heft.md', '# Heft\n\nEine ganz andere Notiz.\n\n<!-- fanotes-ink:heft-9 -->\n')
  at.disk(null)
  ok('owner-unclear: it is said that the page is kept', await at.says(KEPT('Heft'), 60_000), text([await found(at), await at.said()]))
  ok('owner-unclear: the other handwriting keeps every byte, and no copy of it is made', unchanged(at, 'Heft.famd', theirs) && !conflicts(at, 'Heft').length, fs.readdirSync(at.profile.vault).join())
  const end = await endAndRestore(at)
  ok('owner-unclear: the old page comes back whole, as one copy', same(copiesOf(end.files, 'Heft').map((list) => list.length), [number + 1]) && unchanged(at, 'Heft.famd', theirs), text(end))
})
/** The first stroke on a turned PDF writes the frame of its page as well: not into the file of another PDF. `side`: a stroke on a blank page beside it. */
for (const how of ['owner-frame', 'owner-frame-side']) await run(how, async (at) => {
  arrives(at, 'Blatt.pdf', makePdf(['[0 0 595 842] /Rotate 90'], 'Blatt'))
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Blatt')
  let spot = null
  // The app is told the frame of a turned PDF while it is open with the keyboard.
  await at.mode('Tastatur'); await sleep(1500)
  if (how === 'owner-frame-side') {
    if (!await at.page().locator('.pdf-note-tools button[aria-label="Leere Seiten daneben"]').count()) {
      await at.page().locator('.pdf-note-more button, button.pdf-note-more').first().click()
      await at.page().locator('.ftb-row', { hasText: 'Leere Seiten daneben' }).first().click()
    } else await at.page().locator('.pdf-note-tools button[aria-label="Leere Seiten daneben"]').first().click()
    await at.page().locator('[data-pdf-side-page]').first().waitFor()
  }
  await at.mode('Stift'); await at.ready()
  if (how === 'owner-frame-side') { const box = await at.page().locator('[data-pdf-side-page]').first().boundingBox(); spot = { x: Math.round(box.x + box.width * 0.3), y: Math.round(box.y + 260) } }
  spot ??= await at.place(2)
  // Before the first save: that one writes the frame.
  await at.during(at.choose, 'Feder', { when: 'late', press: () => { swap(at, 'Blatt', { pdf: makePdf(['[0 0 595 842]'], 'Ein anderes Blatt'), strokes: [] }); return quick(at, spot) } })
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT('Blatt'), 60_000), text(await at.said()))
  ok(`${how}: nothing is written for the other PDF`, !fs.existsSync(at.inVault('Blatt.famd')) && !fs.existsSync(at.inVault('.fanotes/pdf-side/Blatt.pdf.famd')), fs.readdirSync(at.profile.vault).join())
  await endAndRestore(at)
})
/** Nobody can say whose the handwriting is, and the note is the one it was: strokes made in the gap go in, after one copy of what was there. */
for (const how of ['owner-copy', 'owner-copy-both']) await run(how, async (at) => {
  // `owner-copy-both`: the file has the words of the note and says as well that it was made on the PDF. Then it stays the question whose it is.
  const before = pdfComes(at, 'Heft', how === 'owner-copy' ? { sure: false } : { words: fs.readFileSync(at.inVault('Heft.md'), 'utf8') })
  await until(() => at.page().evaluate(async () => (await window.fanotes.readFamdInk('Heft.md'))?.drawingJson.includes('des-pdfs') || ['unclear', 'contradiction'].includes((await window.fanotes.famdOwner('Heft.md'))?.outcome)), 'the app sees the PDF', 15_000)
  await at.open('Feder'); await at.mode('Stift')
  await at.open('Heft'); await at.mode('Stift'); await at.ready()
  const number = (await at.strokes('Heft')).length
  for (const [round, target] of ['Feder', 'Text', 'Feder'].entries()) {
    await at.during(at.choose, target, { when: 'late', row: 2 + round * 2 })
    ok(`${how}: stroke ${round + 1} is in the note within 3 s`, await at.comes('Heft', number + round + 1, IN_TIME), text([await found(at), await at.said()]))
    await at.open('Heft'); await at.ready()
  }
  ok(`${how}: one copy has what was there before, however many strokes follow`, conflicts(at, 'Heft').length === 1 && unchanged(at, conflicts(at, 'Heft')[0], before), conflicts(at, 'Heft').join())
  ok(`${how}: nothing is said`, !(await at.said()).some((one) => WAITS.test(one) || KEPT('Heft').test(one)), text(await at.said()))
  if (how === 'owner-copy') return
  // The save has said that what the file holds now is this window's: the next one who has to keep a copy finds nothing new in it.
  await pdfMoves(at, 'Heft')
  await sleep(1500)
  ok('owner-copy-both: the PDF gets a name of its own, and that makes no second copy', fs.existsSync(at.inVault('Papier.pdf')) && conflicts(at, 'Heft').length === 1, fs.readdirSync(at.profile.vault).join())
})
/** Another copy of the very same PDF, with somebody else's handwriting, comes between the first look and the write: asked again under the lock of the file. */
await run('owner-lock', async (at) => {
  const number = await at.begin('Blatt')
  const pdf = fs.readFileSync(at.inVault('Blatt.pdf'))
  at.disk({ delay: true, only: 'record' })
  await at.during(at.choose, 'Feder', { when: 'late', row: 2 })
  await until(() => { try { return /\.json/u.test(fs.readFileSync(path.join(at.profile.configHome, 'ink-held.log'), 'utf8')) } catch { return false } }, 'the save is past its first look', 10_000)
  swap(at, 'Blatt', { pdf })
  at.disk(null)
  ok('owner-lock: it is said that the page is kept', await at.says(KEPT('Blatt'), 60_000), text([await found(at), await at.said()]))
  ok('owner-lock: the other handwriting stays as it is', same((await found(at))['Blatt.famd'], [800]), text(await found(at)))
  const end = await endAndRestore(at)
  ok('owner-lock: the old page comes back whole, as one copy', same(copiesOf(end.files, 'Blatt').map((list) => list.length), [number + 1]), text(end))
})
/**
 * Only the PDF is replaced, while a save of a stroke on it hangs: its handwriting file is still the old one. `edit`: a new version of
 * the same PDF. `shown`: nothing hangs, the window
 * still shows the old PDF. `reopened`: it shows the other one. `wait`: a stroke waits for its next try, and the other PDF is opened.
 * `touch`, `rewrite`: the handwriting file got another date, or was written anew with the same page, while the save hangs.
 */
for (const how of ['pdf-only-gap', 'pdf-only-open', 'pdf-only-edit', 'pdf-only-shown', 'pdf-only-reopened', 'pdf-only-wait', 'pdf-only-touch', 'pdf-only-rewrite']) await run(how, async (at) => {
  const named = (bytes) => Buffer.from(bytes.toString('latin1').replace('/Root 1 0 R', '/Root 1 0 R /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>]'), 'latin1')
  if (how === 'pdf-only-edit') fs.writeFileSync(at.inVault('Blatt.pdf'), named(makePdf(['[0 0 595 842]'], 'Blatt')))
  const number = await at.begin('Blatt')
  const [before, other] = [(await found(at))['Blatt.famd'], makePdf(['[0 0 595 842]'], 'Etwas ganz anderes')]
  const quiet = async () => !(await at.said()).some((one) => WAITS.test(one) || KEPT('Blatt').test(one))
  if (how === 'pdf-only-reopened') {
    await goTo(at, 'Feder')
    arrives(at, 'Blatt.pdf', other)
    await sleep(2000)
    await goTo(at, 'Blatt'); await at.ready(); await at.draw(4)
    ok('pdf-only-reopened: a stroke on the PDF that is seen is in its file, and nothing is said', await at.comes('Blatt', number + 1, IN_TIME) && await quiet(), text([await found(at), await at.said()]))
    return
  }
  if (how === 'pdf-only-wait') await waits(at, 'Blatt', 3, { gap: true })
  else if (how !== 'pdf-only-shown') at.disk({ delay: true, only: 'record' })
  if (how === 'pdf-only-wait') { arrives(at, 'Blatt.pdf', other); await goTo(at, 'Blatt'); await sleep(2000) }
  else if (how === 'pdf-only-shown') { arrives(at, 'Blatt.pdf', other); await sleep(3000); await at.draw(4) }
  else if (how === 'pdf-only-gap' || how === 'pdf-only-touch') await at.during(at.choose, 'Feder', { when: 'late', row: 3 })
  else await at.draw(3)
  if (!/wait|shown/u.test(how)) await until(() => { try { return /\.json/u.test(fs.readFileSync(path.join(at.profile.configHome, 'ink-held.log'), 'utf8')) } catch { return false } }, 'the save hangs', 10_000)
  if (!/wait|shown/u.test(how)) arrives(at, 'Blatt.pdf', how === 'pdf-only-edit' ? named(makePdf(['[0 0 595 842]'], 'Blatt, verbessert')) : other)
  if (how === 'pdf-only-touch') fs.utimesSync(at.inVault('Blatt.famd'), new Date(), new Date())
  if (how === 'pdf-only-rewrite') {
    const { markdown, payload } = parseFamd(fs.readFileSync(at.inVault('Blatt.famd'), 'utf8'))
    arrives(at, 'Blatt.famd', serializeFamd(markdown, { ...payload, updatedAt: NEWER }))
  }
  at.disk(null)
  if (how === 'pdf-only-edit') {
    ok('pdf-only-edit: a new version of the same PDF gets the stroke, and nothing is said', await at.comes('Blatt', number + 1, 10_000) && await quiet(), text([await found(at), await at.said()]))
    return
  }
  ok(`${how}: it is said that the page is kept`, await at.says(KEPT('Blatt'), 60_000), text([await found(at), await at.said()]))
  ok(`${how}: the handwriting beside the other PDF gets nothing`, same((await found(at))['Blatt.famd'], before), text(await found(at)))
  const end = await endAndRestore(at)
  ok(`${how}: the old page comes back whole, as one copy`, end.asked && same(copiesOf(end.files, 'Blatt').map((list) => list.length), [number + 1]) && same(end.files['Blatt.famd'], before) && unchanged(at, 'Blatt.pdf', other), text({ ...end, question: '' }))
})
/** The handwriting file cannot be read for a while: that says nothing about the note. `other`: another note has its name by then. */
for (const how of ['owner-unread', 'owner-unread-other']) await run(how, async (at) => {
  if (process.getuid?.() === 0) throw new Error('this case needs a user whom a file can refuse')
  const other = how === 'owner-unread-other'
  const number = await at.begin()
  await waits(at, 'Heft', 2)
  if (other) swap(at, 'Heft')
  const bytes = fs.readFileSync(at.inVault('Heft.famd'))
  fs.chmodSync(at.inVault('Heft.famd'), 0o000)
  at.disk(null)
  await sleep(9000)
  await goTo(at, 'Heft'); await sleep(3000); await goTo(at, 'Feder'); await sleep(5000)
  ok(`${how}: nothing is decided about the page while the file cannot be read`, !(await at.said()).some((one) => KEPT('Heft').test(one)), text(await at.said()))
  fs.chmodSync(at.inVault('Heft.famd'), 0o600)
  ok(`${how}: and nothing was written`, unchanged(at, 'Heft.famd', bytes))
  if (!other) {
    ok('owner-unread: then the stroke is in its note, once', await at.comes('Heft', number + 1, 45_000) && !copiesOf(await found(at), 'Heft').length, text([await found(at), await at.said()]))
    return
  }
  ok('owner-unread-other: then the page is kept', await at.says(KEPT('Heft'), 60_000), text(await at.said()))
  ok('owner-unread-other: and the other note has its own stroke only', same((await found(at))['Heft.famd'], [800]), text(await found(at)))
  const end = await endAndRestore(at)
  ok('owner-unread-other: the old page comes back whole, as one copy', same(copiesOf(end.files, 'Heft').map((list) => list.length), [number + 1]), text(end))
})

/** A book in a window of its own (`book`) or beside the note (`pane-book`) has the rules of any board. */
const openBook = async (at, { pane }) => {
  if (pane) {
    fs.mkdirSync(at.inVault('Mathe'))
    fs.renameSync(at.inVault('Blatt.pdf'), at.inVault('Mathe/Blatt.pdf'))
    if (fs.existsSync(at.inVault('Blatt.famd'))) fs.renameSync(at.inVault('Blatt.famd'), at.inVault('Mathe/Blatt.famd'))
    fs.writeFileSync(at.inVault('Mathe/Notiz.md'), '# Notiz\n\nNotiz beginnt so.\n')
    await at.page().evaluate(() => window.fanotes.writeSubjectBooks([{ subjectPath: 'Mathe', bookPath: 'Mathe/Blatt.pdf', lastPage: 1 }]))
    await at.start()
    await at.page().locator('.file-tree__row', { hasText: 'Mathe' }).first().waitFor({ timeout: 20_000 })
    if (!await at.page().locator('.file-tree__entry-button').filter({ hasText: 'Notiz' }).count()) await at.page().locator('.file-tree__row', { hasText: 'Mathe' }).first().click()
    await at.open('Notiz')
    await at.page().locator('.subject-book-control button[aria-label="Buch"]').first().click()
    if (!await at.page().locator('.subject-book-pane').first().waitFor({ timeout: 4000 }).then(() => true, () => false)) await at.page().locator('.subject-book-placements button[title="Rechts"]').first().click()
  }
  const context = at.page().context()
  const opened = pane ? null : context.waitForEvent('page', { timeout: 20_000 })
  if (!pane) await at.page().evaluate(() => { void window.fanotes.openSubjectBookPopout('Blatt.pdf') })
  const window_ = pane ? at.page() : await opened
  if (!pane) {
    await window_.waitForLoadState('domcontentloaded')
    await window_.evaluate(() => { window.__said = []; new MutationObserver(() => { for (const node of document.querySelectorAll('.toast, .lw-draw-notice')) { const said = node.textContent.trim(); if (said && !window.__said.includes(said)) window.__said.push(said) } }).observe(document.body, { subtree: true, childList: true, characterData: true }) })
  }
  const root_ = window_.locator('.subject-book-pane').first()
  await waitPdfRendered(window_)
  await root_.locator('button[title="Notizen im Buch"]').click({ timeout: 20_000 })
  await root_.locator('.lw-drawing-board.is-input-active .lw-canvas-surface').first().waitFor({ timeout: 20_000 })
  await still(async () => JSON.stringify(await root_.locator('.unified-paper, [data-pdf-page]').first().boundingBox()), 800, 10_000)
  const cdp = await context.newCDPSession(window_)
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  return {
    stem: pane ? 'Mathe/Blatt' : 'Blatt',
    window: window_,
    said: () => window_.evaluate(() => window.__said).catch(() => ['the window is closed']),
    says: (words, timeout) => until(async () => (await window_.evaluate(() => window.__said).catch(() => [])).some((one) => words.test(one)), `a message like ${words}`, timeout, 100).then(() => true, () => false),
    draw: async (row) => {
      const box = await root_.locator('.subject-book-pane-body').first().boundingBox(), x = Math.round(box.x + box.width / 2 - 60), y = Math.round(box.y + 200 + row * 40)
      await pen('mousePressed', x, y); for (let step = 1; step <= 20; step += 1) await pen('mouseMoved', x + step * 5, y); await pen('mouseReleased', x + 100, y)
    },
  }
}
/** Closes the book's own window with the question it asks. */
const closeBook = async (at, book) => {
  await at.page().evaluate(() => { void window.fanotes.closeSubjectBookPopout() })
  const asked = await Promise.race([book.window.locator(DIALOG).first().waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false), until(() => book.window.isClosed(), 'closed', 15_000).then(() => false, () => false)])
  const question = asked ? (await book.window.locator(DIALOG).first().innerText()).replace(/\s+/gu, ' ') : ''
  if (asked) await book.window.locator(DIALOG).first().getByRole('button', { name: /^Ohne Speichern/u }).click().catch(() => undefined)
  await until(() => book.window.isClosed(), 'the window of the book is closed', 20_000)
  return question
}
for (const pane of [false, true]) for (const kind of ['plain', 'replaced', 'bare']) await run(`${pane ? 'pane-' : ''}book-${kind}`, async (at) => {
  const how = at.label
  if (kind !== 'bare') arrives(at, 'Blatt.famd', serializeFamd('', ink('Blatt')))
  const book = await openBook(at, { pane }), { stem } = book
  let mine = kind === 'bare' ? 1 : 2
  // `bare`: the first stroke of the book is refused by the disk, so its page has never been in a file.
  if (kind === 'bare') { at.disk({ fail: true }); await book.draw(0); ok(`${how}: (its save fails)`, await book.says(/nicht automatisch gespeichert|noch nicht gespeichert/u, 15_000), text(await book.said())) }
  else { await book.draw(0); ok(`${how}: a stroke on the book is saved`, await at.comes(stem, mine), text([await found(at), await book.said()])) }
  if (kind !== 'plain') swap(at, stem, { pdf: makePdf(['[0 0 595 842]'], 'Ein anderes Blatt') })
  at.disk(null)
  if (kind !== 'bare') { await book.draw(3); mine += 1 }
  if (kind === 'plain') {
    ok(`${how}: the next one as well`, await at.comes(stem, mine), text(await found(at)))
    if (!pane) ok(`${how}: its window closes without a question`, !await closeBook(at, book))
    const end = await endAndRestore(at)
    ok(`${how}: closing asks nothing, there is no copy`, !end.asked && !end.offered && !copiesOf(end.files, stem).length && end.files[`${stem}.famd`].length === mine, text(end))
    return
  }
  ok(`${how}: the window says that the page is kept`, await book.says(KEPT('Blatt'), 40_000), text(await book.said()))
  await sleep(1500)
  ok(`${how}: the other book has its own stroke only`, same((await found(at))[`${stem}.famd`], [800]), text(await found(at)))
  const reason = (question) => Object.values(WHY).some((one) => question.includes(one))
  if (!pane) { const question = await closeBook(at, book); ok(`${how}: its window asks before it closes, and says why`, question.includes('Blatt') && reason(question), question) }
  const end = await endAndRestore(at)
  if (pane) ok(`${how}: closing the app asks, and says why`, end.question.includes('Blatt') && reason(end.question), end.question)
  ok(`${how}: the next start brings the page back whole, as one copy`, end.offered && same(copiesOf(end.files, stem).map((list) => list.length), [mine]) && same(end.files[`${stem}.famd`], [800]), text([end.offered, end.files, end.question]))
})
/** The window of the book hangs as it is closed, while the main window has a page of its own that is kept. */
await run('book-hung', async (at) => {
  const number = await at.begin()
  arrives(at, 'Blatt.famd', serializeFamd('', ink('Blatt')))
  const book = await openBook(at, { pane: false })
  await book.draw(0)
  ok('book-hung: (a stroke on the book is saved)', await at.comes('Blatt', 2), text(await found(at)))
  await waits(at, 'Heft', 2)
  swap(at, 'Heft')
  at.disk(null)
  ok('book-hung: (the page of the main window is kept)', await at.says(KEPT('Heft'), 60_000), text(await at.said()))
  at.disk({ fail: true })
  await book.draw(3)
  ok('book-hung: (the next stroke on the book is refused)', await book.says(/gespeichert/u, 20_000), text(await book.said()))
  await book.window.evaluate(() => { setTimeout(() => { for (;;); }, 0) })
  await at.page().evaluate(() => { void window.fanotes.closeSubjectBookPopout() })
  await until(() => book.window.isClosed(), 'the window that hangs is closed', 30_000)
  const end = await endAndRestore(at)
  ok('book-hung: the main window still asks for its page', end.asked && end.question.includes('Heft') && end.question.includes(WHY.replaced), end.question)
  ok('book-hung: the page of the main window comes back, once', end.offered && same(copiesOf(end.files, 'Heft').map((list) => list.length), [number + 1]) && same(end.files['Heft.famd'], [800]), text(end))
  ok('book-hung: and the stroke on the book, once', end.files['Blatt.famd'].length + copiesOf(end.files, 'Blatt').flat().length === 3 && near(end.files['Blatt.famd'], 50) === 1, text(end.files))
})

/** With a real sync server and a second device: it writes on in the text of the open note, and draws; the strokes made here join, none is a copy. */
await run('real-sync', async (at) => {
  globalThis.window = Object.assign(Object.create(null), { setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined, fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' } })
  const { createServer } = await import('vite')
  const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
  const [{ SyncApi }, { SyncEngine }] = [await vite.ssrLoadModule('/src/lib/sync/api.ts'), await vite.ssrLoadModule('/src/lib/sync/engine.ts')]
  const files = new Map(), states = new Map(), secrets = new Map()
  const put = (map) => (id, json) => { if (json === null) map.delete(id); else map.set(id, json) }
  const tablet = new SyncEngine(new SyncApi(at.site.origin))
  tablet.attach({
    vaultId: async () => 'vault-press-tablet',
    scan: async () => [...files].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })),
    read: async (file) => { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    write: async (file, bytes, mtimeMs) => { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    remove: async (file) => { files.delete(file) },
    readState: async (id) => states.get(id) ?? null, writeState: async (id, json) => put(states)(id, json),
    readSecrets: async (slot = 'account') => secrets.get(slot) ?? null, writeSecrets: async (json, slot = 'account') => put(secrets)(slot, json),
  }, { platform: 'android', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  const syncs = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); if (state.status !== 'idle') throw new Error(`tablet: ${state.error}`) }
  const textOf = (file) => new TextDecoder().decode(files.get(file)?.bytes)
  const strokesOf = (file) => (files.has(file) ? parseFamd(textOf(file)).payload?.ink?.strokes ?? [] : [])
  const TABLET = '#d03030'
  const [user, password] = [`press.${Date.now().toString(36)}`, 'korrektes pferd batterie']
  try {
    await tablet.start()
    await tablet.createAccount({ username: user, password })
    tablet.vaultSyncChanged()
    await syncs()
    const { page } = { page: at.page() }
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
    await page.keyboard.press('Control+,')
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
    await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
    const form = page.locator('form.sync-form').first()
    await form.locator('input[type=text]').first().fill(user)
    await form.locator('input[type=password]').first().fill(password)
    await form.locator('button[type=submit]').click()
    await until(() => page.locator('button', { hasText: 'Abmelden' }).count(), 'signed in', 90_000).catch(async (error) => { throw new Error(`${error.message}: ${(await page.locator('#settings-sync-account, .settings-modal').first().innerText().catch(() => '')).replace(/\s+/gu, ' ').slice(0, 400)}`) })
    const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
    if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
    await page.keyboard.press('Escape')
    await page.locator('.settings-nav').waitFor({ state: 'detached' })
    await until(async () => { await syncs(); return ['Leer.md', 'Heft.md', 'Heft.famd', 'Feder.famd'].every((file) => files.has(file)) }, 'the other device has the notes', 120_000, 1000)
    await at.open('Feder'); await at.mode('Stift')
    for (const [stem, drawn] of [['Leer', 0], ['Heft', 1], ['Leer', 1]]) {
      const name = `real-sync: ${stem} ${stem === 'Leer' && !drawn ? 'without handwriting' : 'with handwriting'}`
      await at.open(stem); await at.mode('Stift'); await at.ready()
      if (drawn) {
        // From its first stroke here the page has the size of this window. Two devices that change it from another one make two versions, as ever.
        const had = (await at.strokes(stem)).length
        await at.draw(0)
        await until(async () => { await syncs(); return strokesOf(`${stem}.famd`).length === had + 1 }, 'the first stroke is on the tablet', 60_000, 1000)
      }
      const old = (await at.strokes(stem)).length, mine = (await at.strokes(stem)).filter((one) => one.color !== TABLET).length, word = `ergänzt-${stem}-${old}`
      const body = textOf(`${stem}.md`).replace(/^(# .*\n)/u, `$1\nVom Tablet ${word}.\n`)
      const change = (file, source) => files.set(file, { bytes: new TextEncoder().encode(source), mtimeMs: Date.now() })
      if (drawn) { const { payload } = parseFamd(textOf(`${stem}.famd`)); payload.updatedAt = new Date().toISOString(); payload.ink = { ...payload.ink, updatedAt: payload.updatedAt, strokes: [...payload.ink.strokes, { ...line(`tablet-${stem}`, 0.7), color: TABLET }] }; change(`${stem}.famd`, serializeFamd(body, payload)) }
      change(`${stem}.md`, body)
      await syncs()
      // Its handwriting waits until the note is left: here a pen can be writing on it.
      await until(() => fs.readFileSync(at.inVault(`${stem}.md`), 'utf8').includes(word), 'the text of the tablet is here', 90_000, 100)
      await until(() => page.evaluate((word) => document.querySelector('.paper-view .cm-content')?.textContent.includes(word), word), 'the open tab shows the new text', 20_000)
      await at.ready()
      await at.during(at.choose, 'Feder', { when: 'late', row: 3 })
      const ours = async () => (await at.strokes(stem)).filter((one) => one.color !== TABLET).length
      ok(`${name}: the stroke is in its note within 3 s`, await until(async () => await ours() === mine + 1, 'the stroke', IN_TIME, 100).then(() => true, () => false), text([await found(at), await at.said()]))
      ok(`${name}: and both devices have every stroke once, and the text`, await until(async () => { await page.evaluate(() => { window.dispatchEvent(new Event('focus')) }); await syncs(); return strokesOf(`${stem}.famd`).length === old + drawn + 1 && (await at.strokes(stem)).length === old + drawn + 1 && textOf(`${stem}.md`).includes(word) && fs.readFileSync(at.inVault(`${stem}.md`), 'utf8').includes(word) }, 'the same on both', 90_000, 1000).then(() => true, () => false), text([strokesOf(`${stem}.famd`).length, [...files.keys()]]))
    }
    ok('real-sync: nothing is said about handwriting', !(await at.said()).some((one) => WAITS.test(one) || /FaNotes behält/u.test(one)), text(await at.said()))
    const stray = (names) => names.filter((name) => / \(/u.test(name))
    ok('real-sync: no copy here or there', !stray(fs.readdirSync(at.profile.vault)).length && !stray([...files.keys()]).length, text([fs.readdirSync(at.profile.vault), [...files.keys()]]))
  } finally { tablet.dispose(); await vite.close(); delete globalThis.window }
}, { server: true, settings: { syncAutomatic: true, syncDeviceName: 'Laptop' } })
ok('every case that was asked for exists', wanted.every((one) => known.has(one)), wanted.filter((one) => !known.has(one)).join())
console.log(failed() ? `FAIL press while a note changes: ${failed()} of ${count()}` : `press while a note changes: ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
