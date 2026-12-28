// The real desktop app (Electron under Xvfb, temp profile, made-up notes): writing with the pen never costs the text of a
// note, and closing the app knows the board of the second pane as well as that of the open note.
//   pane-soon     drawn in the second pane, the app is closed at once: the stroke is in the file
//   pane-pen      the same while the pen is still on the page
//   pane-quit     the same while the disk refuses: the app asks, and the next start brings the stroke back
//   text-pane     the first stroke of a note, its tab is closed at once: the text stays, the stroke is there
//   text-gone     the same with the pane shut first and a slow disk: the save ends when the note has no tab any more
//   text-main     a slow disk and the open note, its tab closed; text-main-all, text-pane-all: by "Close all"
//   text-fanote   text-gone for a `.fanote`; text-famd: for a `.famd`, whose text is in the file of the ink
// CASE=pane-quit,text-main runs some. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFileTab, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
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

const wanted = (process.env.CASE ?? '').split(',').filter(Boolean)
const run = async (label, body, { archive = false, famd = false } = {}) => {
  if (wanted.length && !wanted.includes(label)) return
  const profile = createProfile(`unsaved-ink-${label}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: archive })
  const inVault = (name) => path.join(profile.vault, name)
  const orders = path.join(profile.configHome, 'ink-writes.json')
  const disk = (order) => (order ? fs.writeFileSync(orders, JSON.stringify(order)) : fs.rmSync(orders, { force: true }))
  for (const [stem, y] of [['Mathe', 0.2], ['Physik', 0.25], ['Musik', 0.3]]) {
    fs.writeFileSync(inVault(`${stem}.md`), `${text(stem)}<!-- fanotes-ink:${stem.toLowerCase()}-1 -->\n`)
    fs.writeFileSync(inVault(`${stem}.famd`), serializeFamd(text(stem), ink(y)))
  }
  if (famd) fs.writeFileSync(inVault('Leer.famd'), serializeFamd(text('Leer'), emptyFamdPayload(AT)))
  else fs.writeFileSync(inVault('Leer.md'), text('Leer'))
  if (archive) await convertFixtureVault(profile.vault)
  /** Text and strokes of the note without handwriting, wherever its files are. */
  const noteNow = async () => {
    const bytes = async (name) => (await readNoteBytes(profile.vault, name).catch(() => null))?.toString('utf8') ?? ''
    const companion = await bytes('Leer.famd')
    return { text: stripFamdPayload(famd ? companion : await bytes('Leer.md')), strokes: companion ? parseFamd(companion).payload?.ink?.strokes?.length ?? 0 : 0 }
  }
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
    await page.locator('.cm-content').first().waitFor()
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
  const draw = async (area, { row = 0, lift = true } = {}) => {
    const box = await page.locator(area).first().boundingBox()
    const [x, y] = [box.x + Math.min(200, box.width / 3), box.y + 260 + row * 40]
    const pointer = (type, dx) => cdp.send('Input.dispatchMouseEvent', { type, x: x + dx, y: y + dx / 20, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
    await pointer('mousePressed', 0)
    for (let step = 1; step <= 20; step += 1) { await pointer('mouseMoved', step * 6); await sleep(6) }
    if (lift) await pointer('mouseReleased', 120)
  }
  const gone = (timeout) => until(() => app.child.exitCode !== null || app.child.signalCode !== null, 'the app is gone', timeout).then(() => true, () => false)
  const close = () => { app.ending = true; return page.evaluate(() => { void window.fanotes.requestClose() }).catch(() => undefined) }
  /** Closing asks for the note `stem`; the app is left without saving, and the next start brings the stroke back. */
  const asksAndBringsBack = async (stem, strokes) => {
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
  }
  try {
    await start()
    await body({ label, page: () => page, open, inPane, paneBoard, draw, disk, says, said, close, gone, asksAndBringsBack, strokesIn, noteNow })
    if (!archive) ok(`${label}: no other note has changed`, strokesIn('Musik') === 1 && strokesIn('Mathe') === 1, `Musik ${strokesIn('Musik')}, Mathe ${strokesIn('Mathe')}`)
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
  const marked = await until(async () => { const now = await at.noteNow(); return now.strokes === 1 && now.text.includes('fanotes-ink:') }, 'the stroke and its mark', 30_000).then(() => true, () => false)
  at.disk(null)
  // The text would be replaced a moment after the ink.
  await sleep(1500)
  const now = await at.noteNow()
  ok(`${at.label}: the stroke is in the note, and its mark in the text`, marked && now.strokes === 1, JSON.stringify(now))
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

console.log(`\n${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
