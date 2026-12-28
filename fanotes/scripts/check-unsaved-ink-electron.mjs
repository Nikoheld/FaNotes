// The real desktop app (Electron under Xvfb, temp profile, made-up notes): a board that shows ink writes it, keeps it for the
// recovery of unsaved work, or says that it cannot. Each case was a way to lose strokes without a word.
//   pane-quit     drawn in the second pane, the disk refuses, the app is closed: it asks, and the next start brings the stroke back
//   pane-soon     drawn in the second pane, the app is closed at once: the stroke is in the file
//   pane-away     drawn in the second pane, the disk refuses, the first pane is clicked: a message, and the stroke is saved once it can be
//   pane-back     left like that and come back to while the disk still refuses: the stroke is on the page, and one more with it is saved once
//   pane-shut     the same, and the second pane is closed; then the app: it asks, and the next start brings the stroke back
//   pane-first    the first stroke of a note, drawn in the second pane, and its tab is closed at once: the text stays, the stroke is there
//   pane-gone     the same with the pane shut first, so that the save ends when the note has no tab any more
//   pane-damaged  the second note's handwriting is damaged: it says so, and nothing is written over it
//   late-damaged  drawn before the page of a note was read, and that page is damaged: the stroke is kept
//   picture       a stroke waits for an export of the page that never ends: it is saved
// CASE=pane-quit,picture runs some. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, openFileTab, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`unsaved ink: skipped (${skip})`); process.exit(77) }

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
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
const run = async (label, body) => {
  if (wanted.length && !wanted.includes(label)) return
  const profile = createProfile(`unsaved-ink-${label}-`, { diagnosticsNoticeSeen: true })
  const inVault = (name) => path.join(profile.vault, name)
  const orders = path.join(profile.configHome, 'ink-writes.json')
  const disk = (order) => (order ? fs.writeFileSync(orders, JSON.stringify(order)) : fs.rmSync(orders, { force: true }))
  for (const [stem, y] of [['Mathe', 0.2], ['Physik', 0.25], ['Musik', 0.3]]) {
    fs.writeFileSync(inVault(`${stem}.md`), `${text(stem)}<!-- fanotes-ink:${stem.toLowerCase()}-1 -->\n`)
    fs.writeFileSync(inVault(`${stem}.famd`), serializeFamd(text(stem), ink(y)))
  }
  fs.writeFileSync(inVault('Leer.md'), text('Leer'))
  // Handwriting from before the `.famd`: only a record in the vault, and that one is damaged.
  fs.writeFileSync(inVault('Kaputt.md'), `${text('Kaputt')}<!-- fanotes-ink:kaputt-1 -->\n`)
  const record = inVault('.fanotes/assets/kaputt-1.json')
  fs.mkdirSync(path.dirname(record), { recursive: true })
  fs.writeFileSync(record, DAMAGED)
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
    await page.locator(`.file-tree__entry-button[data-path="${right}.md"]`).first().click({ modifiers: ['Shift'] })
    await page.locator('.split-pane .cm-content').first().waitFor()
    await page.locator('.split-pane .cm-content').first().click()
    await page.locator('button[aria-label="Stift"]').first().click()
  }
  const paneBoard = () => page.locator('.split-pane .lw-drawing-board.is-input-active').first()
  /** A pen stroke in the middle of `area`, `row` lines further down. */
  const draw = async (area, row = 0) => {
    const box = await page.locator(area).first().boundingBox()
    const [x, y] = [box.x + Math.min(200, box.width / 3), box.y + 260 + row * 40]
    const pointer = (type, dx) => cdp.send('Input.dispatchMouseEvent', { type, x: x + dx, y: y + dx / 20, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
    await pointer('mousePressed', 0)
    for (let step = 1; step <= 20; step += 1) { await pointer('mouseMoved', step * 6); await sleep(6) }
    await pointer('mouseReleased', 120)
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
  const comes = (stem, strokes, timeout = 15_000) => until(() => strokesIn(stem) === strokes, `${strokes} strokes in ${stem}`, timeout).then(() => true, () => false)
  try {
    await start()
    await body({ label, page: () => page, open, inPane, paneBoard, draw, disk, says, said, close, gone, asksAndBringsBack, comes, strokesIn, strokesOf, record, read: (stem) => fs.readFileSync(inVault(`${stem}.md`), 'utf8') })
    ok(`${label}: no other note has changed`, strokesIn('Musik') === 1 && strokesIn('Mathe') === (label === 'picture' ? 2 : 1), `Musik ${strokesIn('Musik')}, Mathe ${strokesIn('Mathe')}`)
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
await run('pane-quit', async ({ inPane, paneBoard, draw, disk, strokesIn, asksAndBringsBack }) => {
  await inPane('Mathe', 'Physik')
  await paneBoard().waitFor()
  await sleep(800)
  disk({ fail: true })
  await draw(PANE)
  await sleep(1200)
  ok('pane-quit: the disk refused the stroke', strokesIn('Physik') === 1, `${strokesIn('Physik')}`)
  await asksAndBringsBack('Physik', 2)
})
await run('pane-soon', async ({ inPane, paneBoard, draw, close, gone, strokesIn }) => {
  await inPane('Mathe', 'Physik')
  await paneBoard().waitFor()
  await sleep(800)
  await draw(PANE)
  await close()
  ok('pane-soon: the app closes without a question', await gone(20_000))
  ok('pane-soon: the stroke is in the file', strokesIn('Physik') === 2, `${strokesIn('Physik')} of 2`)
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
  await draw(PANE, 2)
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
await run('pane-first', async ({ page, inPane, paneBoard, draw, disk, read, comes }) => {
  await inPane('Mathe', 'Leer')
  await paneBoard().waitFor()
  await sleep(800)
  disk({ delay: 700 })
  await draw(PANE)
  await page().locator('.note-tab-main').filter({ hasText: 'Leer' }).first().click({ button: 'middle' })
  await page().locator(PANE).waitFor({ state: 'detached' })
  ok('pane-first: the stroke is in the file', await comes('Leer', 1))
  await sleep(1500)
  ok('pane-first: the text of the note is untouched', read('Leer').startsWith(text('Leer').trimEnd()), JSON.stringify(read('Leer')))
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
await run('pane-gone', async ({ page, inPane, paneBoard, draw, disk, read, comes }) => {
  await inPane('Mathe', 'Leer')
  await paneBoard().waitFor()
  await sleep(800)
  disk({ delay: 3000 })
  await draw(PANE)
  await page().locator('button[aria-label="Teilung schließen"]').first().click()
  await page().locator('.note-tab-main').filter({ hasText: 'Leer' }).first().click({ button: 'middle' })
  await until(async () => await page().locator('.note-tab').filter({ hasText: 'Leer' }).count() === 0, 'the tab is closed')
  ok('pane-gone: the tab has closed before the stroke was saved', await comes('Leer', 1, 1) === false)
  ok('pane-gone: the stroke is in the file', await comes('Leer', 1))
  disk(null)
  await sleep(1500)
  ok('pane-gone: the text of the note is untouched', read('Leer').startsWith(text('Leer').trimEnd()), JSON.stringify(read('Leer')))
})

console.log(`\n${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
