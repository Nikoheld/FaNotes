// The real desktop app (Electron under Xvfb, temp profile, made-up notes): writing with the pen never costs the text of a
// note, closing the app knows the board of the second pane as well as that of the open note, and a board that shows ink
// writes it, keeps it for the recovery of unsaved work, or says that it cannot.
//   pane-soon     drawn in the second pane, the app is closed at once: the stroke is in the file
//   pane-pen      the same while the pen is still on the page
//   pane-quit     the same while the disk refuses: the app asks, and the next start brings the stroke back
//   pane-away     drawn in the second pane, the disk refuses, the first pane is clicked: a message, and the stroke is saved once it can be
//   pane-back     left like that and come back to while the disk still refuses: the stroke is on the page, and one more with it is saved once
//   pane-shut     the same, and the second pane is closed; then the app: it asks, and the next start brings the stroke back
//   pane-damaged  the second note's handwriting is damaged: it says so, and nothing is written over it
//   late-damaged  drawn before the page of a note was read, and that page is damaged: the stroke is kept
//   picture       a stroke waits for an export of the page that never ends: it is saved
//   text-pane     the first stroke of a note, its tab is closed at once: the text stays, the stroke is there
//   text-gone     the same with the pane shut first and a slow disk: the save ends when the note has no tab any more
//   text-main     a slow disk and the open note, its tab closed; text-main-all, text-pane-all: by "Close all"
//   text-fanote   text-gone for a `.fanote`; text-famd: for a `.famd`, whose text is in the file of the ink
//   version-md    typed twice, then a save that leaves only the mark of the ink: both typed parts are in the version history,
//                 whatever its 12 hours say, and typing on makes no further versions; version-famd, version-fanote: the same
//   pane-reset    a stroke in the second pane, the disk refuses, the app data is reset: the reset stops and the stroke is saved later
//   text-pdf      text-main for a PDF, whose text is in its `.famd` (a guard: it held before as well)
//   text-lost     the `.md` of a note is gone when its ink is saved: the text in the `.famd`, the last copy, stays
// A PDF with "Leere Seiten daneben", whose board is saved into two files; A is drawn on both while the disk refuses, then the note is left:
//   side-away     both strokes are saved by themselves once the disk takes them
//   side-late     come back to before that, one more stroke on each: all four are there, also after the late retry
//   side-hang     come back to while the save of A still hangs, which then fails: the same
//   side-gap      drawn in the moment the board is made again with what was saved late: these strokes are there as well
//   side-off      the side pages are switched off before the retry: what was beside the PDF is never written onto it
//   side-turn     the pages are turned before the retry: the strokes are where they were drawn
//   side-shut     the app is closed while they wait: it asks, and the next start brings both back
//   side-open     the same with the note still open
// The file of those side pages is there and cannot be read. It is never written over, the app says so, and what is drawn beside the PDF is kept:
//   side-cut      cut off: the note can be left and come back to; the app asks at closing, and the next start puts the strokes into a copy
//   side-broken   zeros, empty, a broken header, a newer version: once the file is whole again, the new stroke joins it
//   side-blank    (a guard) a file without pages, and no file: written as before, without a message
// CASE=pane-quit,text-main runs some. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, openFileTab, quit, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'
import { convertFixtureVault, readNoteBytes } from './lib/fanote-fixture.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`unsaved ink: skipped (${skip})`); process.exit(77) }

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd, stripFamdPayload } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim()
process.env.FANOTES_TEST_INK_WRITES = '1'

const AT = '2026-12-01T08:00:00.000Z'
const text = (stem) => `# ${stem}\n\n${stem} beginnt so.\n`
const ink = (y) => ({ ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Tinte', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [{ id: `alt-${y}`, tool: 'pen', color: '#111111', width: 3, opacity: 1, points: Array.from({ length: 12 }, (_, at) => ({ x: 0.15 + at * 0.01, y, pressure: 0.5, time: at * 8 })) }] } })
const DIALOG = '.dialog-frame:has(#fanotes-unsaved-title), [aria-labelledby="fanotes-unsaved-title"]'
const RECOVERY = '.dialog-frame:has(#fanotes-unsaved-recovery-title), [aria-labelledby="fanotes-unsaved-recovery-title"]'
const DAMAGED = '{"schemaVersion":1,"strokes":[{"id":"kaputt"'

const wanted = (process.env.CASE ?? '').split(',').filter(Boolean)
const run = async (label, body, { archive = false, famd = false, pdf = false } = {}) => {
  if (wanted.length && !wanted.includes(label)) return
  const profile = createProfile(`unsaved-ink-${label}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: archive })
  const inVault = (name) => path.join(profile.vault, name)
  // The text of the next note comes when the check says so (electron-test-stub.cjs).
  const reads = path.join(profile.configHome, 'read-delay')
  process.env.FANOTES_TEST_READ_DELAY = reads
  const holdRead = (order) => fs.writeFileSync(reads, order)
  const orders = path.join(profile.configHome, 'ink-writes.json')
  const disk = (order) => (order ? fs.writeFileSync(orders, JSON.stringify(order)) : fs.rmSync(orders, { force: true }))
  for (const [stem, y] of [['Mathe', 0.2], ['Physik', 0.25], ['Musik', 0.3]]) {
    fs.writeFileSync(inVault(`${stem}.md`), `${text(stem)}<!-- fanotes-ink:${stem.toLowerCase()}-1 -->\n`)
    fs.writeFileSync(inVault(`${stem}.famd`), serializeFamd(text(stem), ink(y)))
  }
  if (pdf) fs.writeFileSync(inVault('Leer.pdf'), await plainPdf())
  if (famd || pdf) fs.writeFileSync(inVault('Leer.famd'), serializeFamd(text('Leer'), emptyFamdPayload(AT)))
  else fs.writeFileSync(inVault('Leer.md'), text('Leer'))
  // Handwriting from before the `.famd`: only a record in the vault, and that one is damaged.
  const record = inVault('.fanotes/assets/kaputt-1.json')
  if (!archive) {
    fs.writeFileSync(inVault('Kaputt.md'), `${text('Kaputt')}<!-- fanotes-ink:kaputt-1 -->\n`)
    fs.mkdirSync(path.dirname(record), { recursive: true })
    fs.writeFileSync(record, DAMAGED)
  }
  if (archive) await convertFixtureVault(profile.vault)
  /** Text and strokes of the note without handwriting, wherever its files are. */
  const noteNow = async () => {
    const bytes = async (name) => (await readNoteBytes(profile.vault, name).catch(() => null))?.toString('utf8') ?? ''
    const companion = await bytes('Leer.famd')
    return { text: stripFamdPayload(famd || pdf ? companion : await bytes('Leer.md')), strokes: companion ? parseFamd(companion).payload?.ink?.strokes?.length ?? 0 : 0 }
  }
  const strokesBeside = (name = 'Leer.pdf') => { try { return parseFamd(fs.readFileSync(inVault(`.fanotes/pdf-side/${name}.famd`), 'utf8')).payload.ink.ink.flatMap((entry) => entry.ink.strokes) } catch { return [] } }
  const onPdf = () => { try { return parseFamd(fs.readFileSync(inVault('Leer.famd'), 'utf8')).payload.ink?.strokes ?? [] } catch { return [] } }
  const refusals = () => { try { return fs.readFileSync(path.join(profile.configHome, 'ink-failed.log'), 'utf8').split('\n').length - 1 } catch { return 0 } }
  const strokesIn = (stem) => { try { return parseFamd(fs.readFileSync(inVault(`${stem}.famd`), 'utf8')).payload.ink.strokes.length } catch { return -1 } }
  /** Strokes in every note whose name begins like that (a recovered one can be a copy beside it). */
  const strokesOf = (stem) => fs.readdirSync(profile.vault).filter((name) => name.startsWith(stem) && name.endsWith('.famd')).map((name) => strokesIn(name.slice(0, -5)))
  let app = null
  let browser = null
  let page = null
  let cdp = null
  const start = async () => {
    app = launch(profile)
    ;({ browser, page } = await connect(app))
    page.setDefaultTimeout(15_000)
    await dismissNotices(page)
    cdp = await page.context().newCDPSession(page)
    // Every message, also one that goes away by itself.
    await page.evaluate(() => {
      window.__said = []
      const look = () => { for (const node of document.querySelectorAll('.toast, .lw-draw-notice')) { const said = node.textContent.trim(); if (said && !window.__said.includes(said)) window.__said.push(said) } }
      look()
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
  }
  const said = () => page.evaluate(() => window.__said).catch(() => [])
  const says = (words, timeout = 15_000) => until(async () => (await said()).some((line) => words.test(line)), `a message like ${words}`, timeout, 100).then(() => true, () => false)
  const open = async (stem) => {
    await openFileTab(page, stem)
    await page.locator('.note-tab.active').filter({ hasText: stem }).first().waitFor()
    if (pdf && stem === 'Leer') await waitPdfRendered(page)
    else await page.locator('.cm-content').first().waitFor()
  }
  /** The first note on the left, the second one in the pane beside it, with the pen on that one. */
  const inPane = async (left, right) => {
    await open(left)
    await page.locator('.file-tree__entry-button').filter({ hasText: right }).first().click({ modifiers: ['Shift'] })
    await page.locator('.split-pane .cm-content').first().waitFor()
    await page.locator('.split-pane .cm-content').first().click()
    await page.locator('button[aria-label="Stift"]').first().click()
  }
  const paneBoard = () => page.locator('.split-pane .lw-drawing-board.is-input-active').first()
  /** A pen stroke in the middle of `area`, `row` lines further down. */
  const draw = async (area, { row = 0, lift = true, beside = false } = {}) => {
    const box = await page.locator(area).first().boundingBox()
    const [x, y] = [beside ? box.x + box.width * 0.6 : box.x + Math.min(200, box.width / 3), box.y + 260 + row * 40]
    const pointer = (type, dx) => cdp.send('Input.dispatchMouseEvent', { type, x: x + dx, y: y + dx / 20, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
    await pointer('mousePressed', 0)
    for (let step = 1; step <= 20; step += 1) { await pointer('mouseMoved', step * 6); await sleep(6) }
    if (lift) await pointer('mouseReleased', 120)
  }
  const gone = (timeout) => until(() => app.child.exitCode !== null || app.child.signalCode !== null, 'the app is gone', timeout).then(() => true, () => false)
  const close = () => { app.ending = true; return page.evaluate(() => { void window.fanotes.requestClose() }).catch(() => undefined) }
  /** Closing asks for the note `stem`; the app is left without saving, and the next start brings the stroke back. */
  const asksAndBringsBack = async (stem, strokes, beside = 0) => {
    await close()
    const asked = await Promise.race([
      page.locator(DIALOG).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false),
      gone(30_000).then(() => false),
    ])
    ok(`${label}: closing the app asks`, asked, asked ? '' : `the app ${await gone(5_000) ? 'closed by itself' : 'is still there'}`)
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
    const back = await until(() => strokesOf(stem).includes(strokes), 'the stroke is back', offered ? 15_000 : 1).then(() => true, () => false)
    ok(`${label}: after that the stroke is in the note`, back, `strokes: ${strokesOf(stem).join(', ')}`)
    if (beside) ok(`${label}: and those beside the PDF as well`, await until(() => strokesBeside().length === beside, 'the strokes beside the PDF', 5_000).then(() => true, () => false), `${strokesBeside().length} of ${beside}`)
  }
  const comes = (stem, strokes, timeout = 15_000) => until(() => strokesIn(stem) === strokes, `${strokes} strokes in ${stem}`, timeout).then(() => true, () => false)
  try {
    await start()
    await body({ label, archive, pdf, inVault, page: () => page, open, inPane, paneBoard, draw, disk, says, said, close, gone, asksAndBringsBack, comes, strokesIn, strokesOf, record, noteNow, historyDir: inVault('.fanotes/history'), strokesBeside, onPdf, refusals, holdRead })
    if (!archive) ok(`${label}: no other note has changed`, strokesIn('Musik') === 1 && strokesIn('Mathe') === (label === 'picture' ? 2 : 1), `Musik ${strokesIn('Musik')}, Mathe ${strokesIn('Mathe')}`)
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

const PANE = '.split-pane'
const resetApp = async (page) => {
  await page.locator('button:has-text("Einstellungen")').first().click()
  await page.locator('.settings-nav nav button', { hasText: 'Erweitert' }).first().click()
  await page.locator('#settings-reset button').click()
  await page.getByRole('button', { name: 'Endgültig zurücksetzen', exact: true }).click()
}
const penInPane = async ({ inPane, paneBoard }, note) => {
  await inPane('Mathe', note)
  await paneBoard().waitFor()
  await sleep(800)
}
await run('pane-soon', async (at) => {
  await penInPane(at, 'Physik')
  await at.draw(PANE)
  await at.close()
  ok('pane-soon: the app closes without a question', await at.gone(20_000))
  ok('pane-soon: the stroke is in the file', at.strokesIn('Physik') === 2, `${at.strokesIn('Physik')} of 2`)
})
await run('pane-pen', async (at) => {
  await penInPane(at, 'Physik')
  await at.draw(PANE, { lift: false })
  await at.close()
  ok('pane-pen: the app closes without a question', await at.gone(20_000))
  ok('pane-pen: the stroke under the pen is in the file', at.strokesIn('Physik') === 2, `${at.strokesIn('Physik')} of 2`)
})
await run('pane-quit', async (at) => {
  await penInPane(at, 'Physik')
  at.disk({ fail: true })
  await at.draw(PANE)
  await sleep(1200)
  ok('pane-quit: the disk refused the stroke', at.strokesIn('Physik') === 1, `${at.strokesIn('Physik')}`)
  await at.asksAndBringsBack('Physik', 2)
})
await run('pane-away', async ({ page, inPane, paneBoard, draw, disk, says, said, comes }) => {
  await inPane('Mathe', 'Physik')
  await paneBoard().waitFor()
  await sleep(800)
  disk({ fail: true })
  await draw(PANE)
  await page().locator('.note-tab.active .note-tab-main').first().click()
  await paneBoard().waitFor({ state: 'detached' })
  ok('pane-away: a message says that the handwriting is not saved', await says(/Handschrift.*(?:nicht|noch).*gespeichert/u, 12_000), JSON.stringify(await said()))
  disk(null)
  ok('pane-away: once the disk takes it the stroke is saved by itself', await comes('Physik', 2, 20_000))
})
await run('pane-back', async ({ page, inPane, paneBoard, draw, disk, says, comes, strokesIn }) => {
  await inPane('Mathe', 'Physik')
  await paneBoard().waitFor()
  await sleep(800)
  disk({ fail: true })
  await draw(PANE)
  await page().locator('.note-tab.active .note-tab-main').first().click()
  await paneBoard().waitFor({ state: 'detached' })
  await says(/noch nicht gespeichert/u)
  await page().locator(PANE).first().click({ position: { x: 300, y: 300 } })
  await paneBoard().waitFor()
  await sleep(1000)
  await draw(PANE, { row: 2 })
  await sleep(1000)
  ok('pane-back: the disk refused both strokes', strokesIn('Physik') === 1)
  disk(null)
  const both = await comes('Physik', 3, 40_000)
  await sleep(5000)
  ok('pane-back: both strokes are in the file, each once', both && strokesIn('Physik') === 3, `${strokesIn('Physik')} of 3`)
})
await run('pane-shut', async ({ page, inPane, paneBoard, draw, disk, strokesIn, asksAndBringsBack }) => {
  await inPane('Mathe', 'Physik')
  await paneBoard().waitFor()
  await sleep(800)
  disk({ fail: true })
  await draw(PANE)
  await page().locator('button[aria-label="Teilung schließen"]').first().click()
  await page().locator(PANE).waitFor({ state: 'detached' }).catch(() => undefined)
  await sleep(1200)
  ok('pane-shut: the disk refused the stroke', strokesIn('Physik') === 1)
  await asksAndBringsBack('Physik', 2)
})
await run('pane-damaged', async ({ inPane, says, said, draw, record, strokesOf }) => {
  await inPane('Mathe', 'Kaputt')
  ok('pane-damaged: a message says that the handwriting cannot be read', await says(/(?:Zeichnung|Handschrift).*nicht gelesen/u, 12_000), JSON.stringify(await said()))
  await draw(PANE)
  await sleep(1500)
  ok('pane-damaged: nothing is written over it', fs.readFileSync(record, 'utf8') === DAMAGED && strokesOf('Kaputt').length === 0)
})
await run('late-damaged', async ({ page, open, draw, disk, says, said, asksAndBringsBack, record }) => {
  await open('Mathe')
  await page().locator('button[aria-label="Stift"]').first().click()
  await page().locator('.lw-drawing-board.is-input-active').first().waitFor()
  await page().evaluate(() => localStorage.setItem('fanotes.docInputMode.v1', JSON.stringify({ 'Mathe.md': true, 'Kaputt.md': true })))
  disk({ companion: 14_000, of: 'Kaputt' })
  await openFile(page(), 'Kaputt')
  await page().locator('.cm-content', { hasText: 'Kaputt beginnt so.' }).first().waitFor({ timeout: 25_000 })
  await page().locator('.lw-drawing-board.is-input-active').first().waitFor()
  await draw('.paper-view')
  ok('late-damaged: a message says that the page cannot be read', await says(/Zeichnung.*nicht gelesen/u, 30_000), JSON.stringify(await said()))
  // Saving again cannot help here: whoever is refused has to hear what does.
  await open('Mathe')
  await resetApp(page())
  await page().locator('.reset-error').waitFor({ timeout: 30_000 })
  const refused = await page().locator('.reset-error').innerText()
  ok('late-damaged: resetting the app stops, names the note and says that quitting helps', /„Kaputt“.*Beende FaNotes/u.test(refused), refused)
  await page().keyboard.press('Escape')
  await asksAndBringsBack('Kaputt', 1)
  ok('late-damaged: the damaged page is untouched', fs.readFileSync(record, 'utf8') === DAMAGED)
})
await run('picture', async ({ page, open, draw, disk, comes, strokesIn }) => {
  await open('Mathe')
  await page().locator('button[aria-label="Stift"]').first().click()
  await page().locator('.lw-drawing-board.is-input-active').first().waitFor()
  await sleep(800)
  disk({ fail: true })
  await draw('.paper-view')
  await sleep(1000)
  // The export of the page waits for the fonts, for good.
  await page().evaluate(() => {
    window.__pictures = 0
    Object.defineProperty(document.fonts, 'ready', { configurable: true, get: () => { window.__pictures += 1; return new Promise(() => undefined) } })
  })
  await page().keyboard.press('Control+Shift+X')
  await page().locator('.note-export-dialog').getByRole('button', { name: 'Exportieren', exact: true }).click()
  await until(() => page().evaluate(() => window.__pictures > 0), 'the export has begun', 15_000, 20)
  ok('picture: an export has begun while a stroke is unsaved', strokesIn('Mathe') === 1)
  disk(null)
  ok('picture: the stroke is saved although the export never ends', await comes('Mathe', 2, 35_000), `${strokesIn('Mathe')} of 2`)
})

/** The tab of the note is closed while its first ink is on the way to the disk: `how` closes it. */
const textStays = (how, { inFront = false, delay = 0, late = false } = {}) => async (at) => {
  if (inFront) {
    await at.open('Mathe')
    await at.open('Leer')
    await at.page().locator('button[aria-label="Stift"]').first().click()
    await at.page().locator('.lw-drawing-board.is-input-active').first().waitFor()
    await sleep(800)
  } else await penInPane(at, 'Leer')
  if (delay) at.disk({ delay })
  await at.draw(inFront ? '.paper-view' : PANE)
  if (how === 'all') await at.page().locator('.tabs-close-all').first().click()
  else {
    if (how === 'shut') await at.page().locator('button[aria-label="Teilung schließen"]').first().click()
    await at.page().locator('.note-tab-main').filter({ hasText: 'Leer' }).first().click({ button: 'middle' })
  }
  await until(async () => await at.page().locator('.note-tab').filter({ hasText: 'Leer' }).count() === 0, 'the tab is closed', 30_000)
  if (late) ok(`${at.label}: the tab has closed before the stroke was saved`, (await at.noteNow()).strokes === 0)
  const marked = await until(async () => { const now = await at.noteNow(); return now.strokes === 1 && (at.pdf || now.text.includes('fanotes-ink:')) }, 'the stroke and its mark', 30_000).then(() => true, () => false)
  at.disk(null)
  // The text would be replaced a moment after the ink.
  await sleep(1500)
  const now = await at.noteNow()
  ok(`${at.label}: the stroke is in the note${at.pdf ? '' : ', and its mark in the text'}`, marked && now.strokes === 1, JSON.stringify(now))
  ok(`${at.label}: the text of the note is untouched`, now.text.startsWith(text('Leer').trimEnd()), JSON.stringify(now.text))
}
const LATE = { delay: 3000, late: true }
await run('text-pane', textStays('tab'))
await run('text-gone', textStays('shut', LATE))
await run('text-main', textStays('tab', { inFront: true, delay: 700 }))
await run('text-main-all', textStays('all', { inFront: true, delay: 700 }))
await run('text-pane-all', textStays('all', { delay: 700 }))
await run('text-fanote', textStays('shut', LATE), { archive: true })
await run('text-famd', textStays('shut', LATE), { famd: true })
await run('text-pdf', textStays('tab', { inFront: true, delay: 700 }), { pdf: true })
await run('text-lost', async ({ page, open, inVault, strokesIn }) => {
  await open('Mathe')
  fs.rmSync(inVault('Physik.md'))
  const drawn = parseFamd(fs.readFileSync(inVault('Physik.famd'), 'utf8')).payload.ink
  await page().evaluate(([id, drawingJson]) => window.fanotes.saveDrawing({ id, title: 'Tinte', drawingJson, noteRelativePath: 'Physik.md' }), ['physik-1', JSON.stringify({ ...drawn, strokes: [...drawn.strokes, { ...drawn.strokes[0], id: 'neu' }] })])
  const kept = stripFamdPayload(fs.readFileSync(inVault('Physik.famd'), 'utf8'))
  ok('text-lost: the ink is saved', strokesIn('Physik') === 2, `${strokesIn('Physik')}`)
  ok('text-lost: the last copy of the text stays', kept.includes('Physik beginnt so.'), JSON.stringify(kept))
})
await run('pane-reset', async (at) => {
  const page = at.page()
  await penInPane(at, 'Physik')
  at.disk({ fail: true })
  await at.draw(PANE)
  await resetApp(page)
  const stopped = await Promise.race([
    page.locator('.reset-error').waitFor({ timeout: 30_000 }).then(() => true, () => false),
    at.gone(30_000).then(() => false),
  ])
  ok('pane-reset: the reset stops while the stroke cannot be saved', stopped && await page.locator('.reset-error').innerText().then((words) => /Der Reset wurde abgebrochen/u.test(words), () => false))
  at.disk(null)
  ok('pane-reset: the stroke is saved once the disk takes it', await at.comes('Physik', 2, 20_000), `${at.strokesIn('Physik')} of 2`)
})

const ACTIVE = '.lw-drawing-board.is-input-active'
/** The board of the PDF takes the pen: it stands, and its page is on it. */
const penReady = async (page) => {
  await page.locator('[data-pdf-side-page]').first().waitFor()
  await page.locator(ACTIVE).first().waitFor()
  await page.waitForFunction(() => {
    const surface = document.querySelector('.lw-drawing-board .lw-canvas-surface')
    return surface && getComputedStyle(surface).visibility === 'visible' && !document.querySelector('.paper-view[data-camera-restoring]')
  })
  await sleep(600)
}
/** A tool of the PDF, on its bar or in the menu beside it. */
const pdfTool = async (page, label) => {
  const tool = page.locator(`.pdf-note-tools button[aria-label="${label}"]`).first()
  if (!await tool.count()) {
    await page.locator('.pdf-note-more button, button.pdf-note-more').first().click()
    await page.locator('.ftb-row', { hasText: label }).first().click()
  } else await tool.click()
}
const drawBoth = async (at, row = 0) => {
  await at.draw('.paper-view', { row })
  await at.draw('.paper-view', { row, beside: true })
}
/** The PDF with its side pages takes the pen. */
const openBeside = async (at) => {
  await at.open('Leer')
  await pdfTool(at.page(), 'Leere Seiten daneben')
  await at.page().locator('[data-pdf-side-page]').first().waitFor()
  if (!await at.page().locator(ACTIVE).count()) await at.page().locator('button[aria-label="Stift"]').first().click()
  await penReady(at.page())
}
/**
 * A stroke on the PDF and one beside it, made while the next note is on its way, and the disk refuses them (`order`: what it does
 * instead). A switch waits for the save of the note it leaves; without that wait its board goes with both unsaved.
 */
const drawnAndLeft = async (at, order = { fail: true }) => {
  await openBeside(at)
  await at.page().evaluate(() => { window.__inkSwitchWithoutWait = true })
  at.holdRead('hold Physik')
  await openFile(at.page(), 'Physik')
  await sleep(500)
  at.disk(order)
  await drawBoth(at)
  at.holdRead('0')
  await at.page().locator('.note-tab.active').filter({ hasText: 'Physik' }).first().waitFor()
  await at.page().evaluate(() => { window.__inkSwitchWithoutWait = false })
  if (order.fail) ok(`${at.label}: a message says that the handwriting is not saved`, await at.says(/noch nicht gespeichert/u), JSON.stringify(await at.said()))
}
/** A try to save the page has just failed: the next one is seconds away. */
const justRefused = async (at) => {
  const before = at.refusals()
  await until(() => at.refusals() > before, 'one more try has failed', 40_000, 20)
  // Both parts of the page have their turn.
  await sleep(400)
}
/** `aside`: two boards of one PDF can have measured its column differently; then both pages are kept, one as a file of its own. */
const allThere = async (at, pdf, beside, what, { aside = false } = {}) => {
  const onPdf = () => (aside ? at.strokesOf('Leer').reduce((sum, strokes) => sum + strokes, 0) : at.onPdf().length)
  const there = () => onPdf() === pdf && at.strokesBeside().length === beside
  await until(there, what, 40_000).catch(() => undefined)
  // The late retry, or a board that writes what it began with, would come now.
  await sleep(5000)
  ok(`${at.label}: ${what}`, there(), `on the PDF ${onPdf()} of ${pdf}, beside it ${at.strokesBeside().length} of ${beside}`)
  const files = fs.readdirSync(at.inVault('.')).filter((name) => name.startsWith('Leer')).sort()
  if (!aside) ok(`${at.label}: no version was put aside`, files.join() === 'Leer.famd,Leer.pdf', files.join())
  const lies = (stroke) => Math.max(...stroke.points.map((point) => point.x)) - Math.min(...stroke.points.map((point) => point.x)) > 0.05
  ok(`${at.label}: each lies on its page as it was drawn`, [...at.onPdf(), ...at.strokesBeside()].every((stroke) => lies(stroke) && stroke.points.every((point) => point.x > 0 && point.x < 1 && point.y > 0 && point.y < 1)))
}
await run('side-away', async (at) => {
  await drawnAndLeft(at)
  ok('side-away: the disk refused both strokes', at.onPdf().length + at.strokesBeside().length === 0)
  at.disk(null)
  await allThere(at, 1, 1, 'both strokes are saved by themselves')
}, { pdf: true })
const SECOND = { pdf: { beside: false }, beside: { beside: true } }
for (const [where, option] of Object.entries(SECOND)) await run(`side-late-${where}`, async (at) => {
  await drawnAndLeft(at)
  await at.open('Leer')
  await penReady(at.page())
  await justRefused(at)
  at.disk(null)
  await at.draw('.paper-view', { row: 2, ...option })
  await allThere(at, option.beside ? 1 : 2, option.beside ? 2 : 1, 'the strokes from before and the new one are there')
}, { pdf: true })
await run('side-hang', async (at) => {
  await drawnAndLeft(at, { delay: true })
  await at.open('Leer')
  await penReady(at.page())
  at.disk({ fail: true })
  await at.says(/noch nicht gespeichert/u)
  at.disk(null)
  await drawBoth(at, 2)
  await allThere(at, 2, 2, 'the strokes from before and the new ones are kept', { aside: true })
}, { pdf: true })
await run('side-gap', async (at) => {
  await drawnAndLeft(at)
  await at.open('Leer')
  await penReady(at.page())
  await justRefused(at)
  // Saved now, and the page is brought to the open board; reading it takes long.
  at.disk({ read: 1500 })
  const board = at.page().locator(ACTIVE).first()
  await board.evaluate((node) => { node.dataset.before = '1' })
  const taken = await at.page().locator('.lw-drawing-board[data-before]').waitFor({ state: 'detached', timeout: 15_000 }).then(() => true, () => false)
  await at.draw('.paper-view', { row: 2 })
  await at.draw('.paper-view', { row: 2, beside: true })
  at.disk(null)
  ok('side-gap: the board has been made again', taken)
  await allThere(at, 2, 2, 'strokes made just as the board is made again are there')
}, { pdf: true })
await run('side-off', async (at) => {
  await drawnAndLeft(at)
  await at.open('Leer')
  await penReady(at.page())
  await justRefused(at)
  await at.page().locator('button[aria-label="Tastatur"]').first().click()
  await pdfTool(at.page(), 'Leere Seiten daneben')
  await at.page().locator('[data-pdf-side-page]').first().waitFor({ state: 'detached' })
  at.disk(null)
  await allThere(at, 1, 1, 'what was beside the PDF is saved there, not on the PDF')
}, { pdf: true })
await run('side-turn', async (at) => {
  await drawnAndLeft(at)
  await at.open('Leer')
  await penReady(at.page())
  await justRefused(at)
  await at.page().locator('button[aria-label="Tastatur"]').first().click()
  await pdfTool(at.page(), 'Seite drehen')
  await at.page().locator('button[aria-label="Stift"]').first().click()
  await penReady(at.page())
  at.disk(null)
  await allThere(at, 1, 1, 'both strokes are saved')
}, { pdf: true })
await run('side-shut', async (at) => {
  await drawnAndLeft(at)
  await at.asksAndBringsBack('Leer', 1, 1)
}, { pdf: true })
await run('side-open', async (at) => {
  await openBeside(at)
  at.disk({ fail: true })
  await drawBoth(at)
  await sleep(1200)
  await at.asksAndBringsBack('Leer', 1, 1)
}, { pdf: true })

const sideFile = (strokes) => serializeFamd('', { updatedAt: AT, ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'Leer.pdf', updatedAt: AT, ink: strokes.length ? [{ page: 1, width: 595, height: 842, ink: { schemaVersion: 1, paperStyle: 'blank', sourceWidth: 820, sourceHeight: 1160, strokes } }] : [] }, worksheets: [] }, 'v1')
const OLD = { id: 'frueher', color: '#111111', brush: 'pen', opacity: 1, baseWidth: 3, points: Array.from({ length: 12 }, (_, at) => ({ x: 0.2 + at * 0.02, y: 0.8, pressure: 0.5, t: at * 8 })) }
const GOOD = sideFile([OLD])
const NOT_READABLE = /Seiten neben .* (ist beschädigt|brauchen eine neuere)/u
/** Puts `text` in the place of the side pages while another note is open, and opens the PDF again. */
const withSideFile = async (at, text, first) => {
  const file = at.inVault('.fanotes/pdf-side/Leer.pdf.famd')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!first) await at.open('Mathe')
  if (text === null) fs.rmSync(file, { force: true })
  else fs.writeFileSync(file, text)
  await at.page().evaluate(() => { window.__said = [] })
  if (first) await openBeside(at)
  else { await at.open('Leer'); await penReady(at.page()) }
  return file
}
/** One stroke on the PDF and one beside it; the one on the PDF is saved. */
const bothDrawn = async (at, row = 0) => {
  const before = at.onPdf().length
  await drawBoth(at, row)
  await until(() => at.onPdf().length === before + 1, 'the stroke on the PDF is saved', 15_000)
  await sleep(1500)
}
await run('side-cut', async (at) => {
  const cut = GOOD.slice(0, Math.round(GOOD.length * 0.6))
  const file = await withSideFile(at, cut, true)
  ok('side-cut: the app says that the file is damaged', await at.says(/ist beschädigt/u), JSON.stringify(await at.said()))
  await bothDrawn(at)
  ok('side-cut: nothing is written over it', fs.readFileSync(file, 'utf8') === cut)
  ok('side-cut: and says that the new stroke is kept', await at.says(/FaNotes behält es/u), JSON.stringify(await at.said()))
  await at.open('Mathe')
  await at.open('Leer')
  await penReady(at.page())
  await bothDrawn(at, 2)
  ok('side-cut: nothing is written over it after the note was left and opened again', fs.readFileSync(file, 'utf8') === cut)
  await at.asksAndBringsBack('Leer', 2)
  const copies = () => fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith('Leer (')).map((name) => at.strokesBeside(name.slice(0, -5)).length)
  await until(() => copies().includes(2), 'the copy has both strokes', 10_000).catch(() => undefined)
  ok('side-cut: both strokes beside the PDF are in one copy of the note', copies().join() === '2', `strokes beside the copies: ${copies().join()}`)
  ok('side-cut: and the damaged file is as it was', fs.readFileSync(file, 'utf8') === cut)
}, { pdf: true })
await run('side-broken', async (at) => {
  let first = true
  for (const [what, text, words] of [
    ['zeros', '\0'.repeat(GOOD.length), /ist beschädigt/u],
    ['empty', '', /ist beschädigt/u],
    ['a broken header', GOOD.replace('chars=', 'chrs='), /ist beschädigt/u],
    ['a newer version', GOOD.replace('"schemaVersion":1,"kind"', '"schemaVersion":2,"kind"'), /neuere FaNotes-Version/u],
  ]) {
    const file = await withSideFile(at, text, first)
    first = false
    ok(`side-broken, ${what}: the app says so`, await at.says(words), JSON.stringify(await at.said()))
    await bothDrawn(at)
    ok(`side-broken, ${what}: nothing is written over it`, fs.readFileSync(file, 'utf8') === text)
    fs.writeFileSync(file, GOOD)
    await until(() => at.strokesBeside().length === 2, 'the new stroke joins the old one', 40_000).catch(() => undefined)
    ok(`side-broken, ${what}: whole again, the file has its old stroke and the new one`, at.strokesBeside().length === 2 && at.strokesBeside().some((stroke) => stroke.id === OLD.id), `${at.strokesBeside().length} of 2`)
  }
}, { pdf: true })
await run('side-blank', async (at) => {
  for (const [what, text] of [['a file without pages', sideFile([])], ['no file', null]]) {
    await withSideFile(at, text, text !== null)
    await drawBoth(at)
    ok(`side-blank, ${what}: the stroke beside the PDF is saved`, await until(() => at.strokesBeside().length === 1, 'saved', 15_000).then(() => true, () => false), `${at.strokesBeside().length} of 1`)
    ok(`side-blank, ${what}: without a message`, !(await at.said()).some((line) => NOT_READABLE.test(line) || /nicht gespeichert|behält es/u.test(line)), JSON.stringify(await at.said()))
  }
}, { pdf: true })

const versionKept = (note) => async (at) => {
  const page = at.page()
  const versions = () => page.evaluate((name) => window.fanotes.listNoteHistory(name).then((list) => Promise.all(list.map((entry) => window.fanotes.readNoteHistory(name, entry.id).then((version) => version.content)))), note)
  const type = async (words) => {
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(` ${words}`, { delay: 8 })
    await until(async () => (await at.noteNow()).text.includes(words) || at.archive, `${words} is saved`)
    if (at.archive) await until(() => page.evaluate(([name, wanted]) => window.fanotes.readFile(name).then((text) => text.includes(wanted)), [note, words]), `${words} is saved`)
  }
  await at.open('Leer')
  await type('Morgens.')
  await type('Mittags.')
  ok(`${at.label}: ordinary typing makes no version for each save`, (await versions()).length === 1, `${(await versions()).length}`)
  await page.evaluate((name) => window.fanotes.writeFile(name, '<!-- fanotes-ink:leer-1 -->\n'), note)
  const kept = await versions()
  ok(`${at.label}: both typed parts are in the history`, kept.some((version) => version.includes('Leer beginnt so.') && version.includes('Morgens.') && version.includes('Mittags.')), JSON.stringify(kept.map((version) => version.slice(0, 80))))
  for (const words of ['Neu', 'Neu angefangen', 'Neu angefangen und weiter']) await page.evaluate(([name, line]) => window.fanotes.writeFile(name, `${line}\n`), [note, words])
  ok(`${at.label}: writing on makes no further versions`, (await versions()).length === kept.length, `${(await versions()).length} of ${kept.length}`)
}
await run('version-md', versionKept('Leer.md'))
await run('version-famd', versionKept('Leer.famd'), { famd: true })
await run('version-fanote', versionKept('Leer.md'), { archive: true })

console.log(`\n${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
