// A stroke drawn while the page of the note is still being read is never lost (2026-12-26: a change of the sync asked for the
// page again and took the place of the read under way; its answer was dropped because of the stroke, the board waited for its
// page for good, saved nothing, said nothing, and the app closed without a question).
//   synced   the sync changes the note while it opens: the stroke and the ink of both devices are in the file, undo works
//   switch   the same, and another note is opened before the page is there: nothing is lost, nothing lands in the other note
//   quit     the app is closed before the page is there: it asks, and after the next start old ink and stroke are in the note
//   fails    the page cannot be read at all: a message says so, nothing is written, closing asks, the next start brings the stroke back
//   again    the page can be read again later: the stroke is saved by itself
//   trashed  the open note is deleted (gone: by the sync): the note that takes its place gets its page, takes the pen and can be left
//   preview  FaNotes is in the background and makes the picture of the open note: a stroke drawn meanwhile was dropped without a word
// It keeps its place, order, pressure and time, goes into its own note, and an eraser never works later (preview-away, preview-close: another note, the end of the app).
// LATE_ONLY=synced,quit runs some. Real Electron under Xvfb, temp profile, made-up notes. Needs `vite build` (dist/), xvfb-run, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink-page-late: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')

process.env.FANOTES_TEST_INK_WRITES = '1'
const require = createRequire(import.meta.url)
const { parseFamd, serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { convertFixtureVault } = await import('./lib/fanote-fixture.mjs')
const { ok, failed, count } = createReporter()
const only = new Set((process.env.LATE_ONLY || '').split(',').filter(Boolean))
const AT = '2026-11-01T08:00:00.000Z'
const DIALOG = '.dialog-frame:has(#fanotes-unsaved-title), [aria-labelledby="fanotes-unsaved-title"]'
const RECOVERY = '.dialog-frame:has(#fanotes-unsaved-recovery-title), [aria-labelledby="fanotes-unsaved-recovery-title"]'
const line = (id, y) => ({
  id, color: '#2a9d8f', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.03 * k, y, t: k * 8, pressure: 0.5 })),
})
const note = (name, text, strokes, at = AT) => serializeFamd(`# ${name}\n\n${text}\n`, {
  ...emptyFamdPayload(), updatedAt: at, paperStyle: 'plain',
  ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 2546, createdAt: AT, updatedAt: at, strokes },
})

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 1_000, previewRetryMs: 2_000 })
const run = async (label, body, archives = false) => {
  if (only.size && !only.has(label)) return
  const profile = createProfile(`ink-late-${label}-`, { experimentalFanoteFormat: archives, shapeSnapSensitivity: 0, autosaveDelay: 300 })
  const file = (name) => path.join(profile.vault, `${name}.famd`)
  const order = path.join(profile.configHome, 'ink-writes.json')
  const reads = (how) => { if (how) fs.writeFileSync(order, JSON.stringify({ companion: how, read: how, of: 'Blatt' })); else fs.rmSync(order, { force: true }) }
  const text = async (name) => {
    if (!archives || fs.existsSync(file(name))) return fs.readFileSync(file(name), 'utf8')
    return new TextDecoder().decode(await (await store.readFanoteFile(path.join(profile.vault, `${name}.fanote`))).archive.read('note.famd'))
  }
  const ink = async (name) => {
    const ids = (parseFamd(await text(name)).payload?.ink?.strokes ?? []).map((stroke) => stroke.id ?? '')
    const known = ids.filter((id) => /^(?:alt|sync|zwei)-/u.test(id)).sort()
    return { known: known.join(' '), own: ids.length - known.length }
  }
  const says = async (name) => JSON.stringify(await ink(name))
  fs.writeFileSync(file('Start'), note('Start', 'Hier beginnt es.', []))
  fs.writeFileSync(file('Blatt'), note('Blatt', 'Erste Zeile.', [line('alt-1', 0.6), line('alt-2', 0.65)]))
  fs.writeFileSync(file('Zweites'), note('Zweites', 'Anderes.', [line('zwei-1', 0.6)]))
  if (archives) await convertFixtureVault(profile.vault)
  let app = null
  let browser = null
  let page = null
  const start = async () => {
    app = launch(profile)
    ;({ browser, page } = await connect(app))
    await dismissNotices(page)
    await page.evaluate(() => {
      window.__beautifyTest = true
      window.__inkSaveTrace = []
      window.__inkDropTrace = []
    })
  }
  const shown = (text) => until(() => page.evaluate((wanted) => document.querySelector('.paper-view')?.textContent.includes(wanted), text), `"${text}" is shown`, 30_000)
  /** The note is opened with the pen on, and its page does not come. */
  const open = async (how) => {
    await openFile(page, 'Start')
    await shown('Hier beginnt es.')
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
    await page.locator('button[data-ink-tool="write"]').first().click()
    await sleep(1500)
    // Each note opens in the mode it was left in. Only now: the app has opened a note by itself at the start.
    await page.evaluate(() => localStorage.setItem('fanotes.docInputMode.v1', JSON.stringify(Object.fromEntries(['Start', 'Blatt', 'Zweites'].flatMap((name) => [`${name}.famd`, `${name}.md`].map((file) => [file, true]))))))
    reads(how)
    await openFile(page, 'Blatt')
    await shown('Erste Zeile.')
    await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  }
  /** Another device's version, as the sync brings it: renamed into place, and the window is told. */
  const arrives = async () => {
    const next = path.join(profile.temporary, 'arriving')
    fs.writeFileSync(next, note('Blatt', 'Erste Zeile.\n\nNeu vom Sync.', [line('alt-1', 0.6), line('alt-2', 0.65), line('sync-1', 0.7)], '2026-12-01T08:00:00.000Z'))
    fs.renameSync(next, file('Blatt'))
    await page.evaluate(() => window.__injectRemoteChange({ written: ['Blatt.famd'], removed: [] }))
    await shown('Neu vom Sync.')
  }
  /** One pen stroke of 240 px with a changing pressure, `row` lines further down. The samples it was made of (window px). */
  const stroke = async (row = 0) => {
    const cdp = await page.context().newCDPSession(page)
    const view = await page.locator('.unified-note-view').first().boundingBox()
    const x = view.x + 180
    const y = view.y + 230 + row * 40
    const samples = []
    const pen = (type, dx, force) => {
      if (type !== 'mouseReleased') samples.push({ x: x + dx, y: y + dx / 40, force })
      return cdp.send('Input.dispatchMouseEvent', { type, x: x + dx, y: y + dx / 40, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force })
    }
    const began = Date.now()
    await pen('mousePressed', 0, 0.3)
    for (let step = 1; step <= 20; step += 1) { await pen('mouseMoved', step * 12, 0.3 + step * 0.02); await sleep(12) }
    await pen('mouseReleased', 240, 0)
    return { samples, took: Date.now() - began }
  }
  /** How far (px) the own strokes on the board, in their order, are from where the pen was, and whether pressure and time are theirs. */
  const compare = async (drawn) => {
    const got = await page.evaluate(() => {
      const sheet = document.querySelector('.paper-view .unified-paper').getBoundingClientRect()
      return window.__beautifyStrokes().filter((item) => !/^(?:alt|sync|zwei)-/u.test(item.id ?? '')).map((item) => item.points.map((point) => ({ x: sheet.left + point.x * sheet.width, y: sheet.top + point.y * sheet.height, pressure: point.pressure, t: point.t })))
    })
    const last = got.slice(-drawn.length)
    return drawn.map(({ samples, took }, index) => {
      const points = last[index] ?? []
      if (!points.length) return { off: 9999 }
      const off = Math.max(...samples.map((sample) => Math.min(...points.map((point) => Math.hypot(point.x - sample.x, point.y - sample.y)))))
      return { off: Math.round(off * 100) / 100, points: points.length, rises: points.at(-1).pressure - points[0].pressure > 0.2, time: Math.round(points.at(-1).t - points[0].t), took }
    })
  }
  const board = () => page.evaluate(() => window.__beautifyStrokes?.().length ?? null).catch(() => null)
  const state = async () => `file ${await says('Blatt').catch(() => 'gone')}, board ${await board()}, saves ${await page.evaluate(() => window.__inkSaveTrace.length).catch(() => '?')}, presses ${JSON.stringify(await page.evaluate(() => window.__inkDropTrace?.slice(-6)).catch(() => null))}, notices ${JSON.stringify(await page.locator('.toast, .lw-draw-notice').allInnerTexts().catch(() => []))}`
  const lands = async (what, known, own = 1, timeout = 30_000) => {
    const right = async () => { const now = await ink('Blatt'); return now.known === known && now.own === own }
    const done = await until(right, what, timeout).then(() => true, () => false)
    ok(`${label}: ${what}`, done, done ? '' : await state())
  }
  const ended = (timeout = 20_000) => until(() => app.child.exitCode !== null || app.child.signalCode !== null, 'the app is gone', timeout).then(() => true, () => false)
  /** Closing asks, the user leaves without saving, and the next start puts the stroke back. */
  const closeAndComeBack = async (known) => {
    app.ending = true
    const began = Date.now()
    await page.evaluate(() => { void window.fanotes.requestClose() }).catch(() => undefined)
    const asked = await page.locator(DIALOG).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false)
    ok(`${label}: closing asks instead of leaving the stroke behind`, asked, asked ? `after ${Date.now() - began} ms` : `the app ${app.child.exitCode === null ? 'is still there' : 'closed by itself'}`)
    if (asked) {
      const text = (await page.locator(DIALOG).first().innerText()).replace(/\s+/gu, ' ')
      ok(`${label}: the question names the note and says that the stroke is kept`, text.includes('Blatt') && text.includes('auf diesem Gerät gesichert'), text)
      await page.locator(DIALOG).first().getByRole('button', { name: 'Ohne Speichern beenden', exact: true }).click().catch(() => undefined)
      ok(`${label}: the app can be left`, await ended())
    }
    await stop(app, browser)
    ok(`${label}: the old ink is untouched`, (await ink('Blatt')).known === known, await says('Blatt'))
    reads(null)
    await start()
    const offered = await page.locator(RECOVERY).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false)
    ok(`${label}: the next start offers the stroke`, offered)
    if (offered) {
      await page.locator(RECOVERY).first().getByRole('button', { name: 'Wiederherstellen', exact: true }).click()
      await page.locator(RECOVERY).first().waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined)
    }
    const names = () => fs.readdirSync(profile.vault).filter((name) => /^Blatt.*\.famd$/u.test(name)).map((name) => name.slice(0, -5))
    const back = await until(async () => (await Promise.all(names().map(ink))).some((found) => found.own === 1), 'the stroke is back', 15_000).then(() => true, () => false)
    ok(`${label}: after the next start the stroke is there and so is the old ink`, back && (await ink('Blatt')).known === known, (await Promise.all(names().map(async (name) => `${name} ${await says(name)}`))).join(', '))
  }
  const OLD = 'alt-1 alt-2'
  const BOTH = 'alt-1 alt-2 sync-1'
  try {
    await start()
    const mine = await body({ OLD, BOTH, open, arrives, stroke, compare, close: () => { app.ending = true; return ended(30_000) }, lands, closeAndComeBack, reads, ink, says, shown, state, page: () => page, file })
    // Nothing of one note may be in another.
    ok(`${label}: the other notes have only their own ink`, await says('Zweites') === `{"known":"zwei-1","own":${mine ?? 0}}` && await says('Start') === '{"known":"","own":0}', `${await says('Zweites')} ${await says('Start')}`)
    if (app.child.exitCode === null) {
      await quit(app, page)
      ok(`${label}: with everything saved the app closes without a question`, app.child.exitCode !== null)
    }
  } catch (error) {
    ok(label, false, `${error.message} | ${await state().catch(() => '')}`)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

await run('synced', async ({ BOTH, open, arrives, stroke, lands, page }) => {
  await open(6000)
  await arrives()
  await stroke()
  await lands('the stroke is in the file, with the ink of both devices', BOTH)
  await page().keyboard.press('Control+z')
  await lands('undo takes back the stroke and nothing else', BOTH, 0, 15_000)
  await page().keyboard.press('Control+y')
  await lands('redo brings it back', BOTH, 1, 15_000)
})
await run('switch', async ({ BOTH, open, arrives, stroke, lands, shown, page }) => {
  await open(6000)
  await arrives()
  await stroke()
  await openFile(page(), 'Zweites')
  await shown('Anderes.')
  await lands('the stroke is in the note it was drawn in', BOTH, 1, 20_000)
})
await run('quit', async ({ BOTH, open, arrives, stroke, closeAndComeBack }) => {
  await open(90_000)
  await arrives()
  await stroke()
  await sleep(1500)
  await closeAndComeBack(BOTH)
})
await run('fails', async ({ OLD, open, stroke, closeAndComeBack, page, says }) => {
  await open('fail')
  await stroke()
  const told = await until(() => page().locator('.lw-draw-notice, .toast').allInnerTexts().then((texts) => texts.some((text) => text.includes('Handschrift wird noch geladen'))), 'a message', 20_000).then(() => true, () => false)
  ok('fails: a message says that the handwriting is not there yet', told)
  ok('fails: a page nobody could read is not written over', await says('Blatt') === `{"known":"${OLD}","own":0}`, await says('Blatt'))
  // The note cannot be left with a stroke that is written nowhere: the click on another one is answered.
  await openFile(page(), 'Zweites')
  const why = await until(() => page().locator('.toast').allInnerTexts().then((texts) => texts.some((text) => text.includes('Handschrift wird noch geladen'))), 'the answer', 20_000).then(() => true, () => false)
  ok('fails: the note stays open, and a message says why', why && await page().evaluate(() => document.querySelector('.paper-view').textContent.includes('Erste Zeile.')))
  await closeAndComeBack(OLD)
})
// Nothing of the note that takes the place was read before: its page is asked for only now.
for (const how of ['trashed', 'gone']) await run(how, async ({ open, stroke, shown, ink, says, state, page, file }) => {
  await open(null)
  // Only the two notes have a tab: 'Zweites' is the one that takes the place.
  const names = () => page().evaluate(() => [...document.querySelectorAll('.note-tab')].map((tab) => tab.textContent.trim()).sort().join())
  const choose = async (name, text) => {
    await page().locator(`.file-tree__entry-button[data-path="${name}.famd"]`).first().dblclick()
    await shown(text)
    await sleep(1500)
  }
  await choose('Zweites', 'Anderes.')
  await choose('Start', 'Hier beginnt es.')
  await page().keyboard.press('Control+w')
  await until(async () => !(await names()).includes('Start'), 'the tab "Start" is closed', 15_000)
  await choose('Blatt', 'Erste Zeile.')
  ok(`${how}: the two notes are open`, await names() === 'Blatt,Zweites', await names())
  if (how === 'trashed') {
    await page().locator('.file-tree__entry-button[data-path="Blatt.famd"]').first().click({ button: 'right' })
    await page().locator('.file-tree__context-menu button', { hasText: 'In Papierkorb' }).first().click()
    const confirm = page().locator('[role="alertdialog"] button, [role="dialog"] button').filter({ hasText: /Papierkorb|Löschen|Verschieben/u }).first()
    if (await confirm.waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.click()
  } else {
    fs.rmSync(file('Blatt'))
    await page().evaluate(() => window.__injectRemoteChange({ written: [], removed: ['Blatt.famd'] }))
  }
  await shown('Anderes.')
  await page().waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  const there = await until(() => page().evaluate(() => window.__beautifyStrokes?.().length === 1), 'its page', 8_000).then(() => true, () => false)
  ok(`${how}: the note that takes the place has its ink`, there, there ? '' : await state())
  await stroke()
  const saved = await until(async () => (await ink('Zweites')).own === 1, 'the stroke', 20_000).then(() => true, () => false)
  ok(`${how}: a stroke on it is saved in it, beside its own ink`, saved && await says('Zweites') === '{"known":"zwei-1","own":1}', await says('Zweites'))
  await openFile(page(), 'Start')
  ok(`${how}: another note can be opened`, await shown('Hier beginnt es.').then(() => true, () => false))
  ok(`${how}: the deleted note does not come back`, !fs.existsSync(file('Blatt')))
  return 1
})
await run('again', async ({ OLD, open, stroke, lands, reads, says, page }) => {
  await open('fail')
  await stroke()
  await sleep(12_000)
  ok('again: a message says that the handwriting is still being loaded', (await page().locator('.lw-draw-notice').allInnerTexts()).some((text) => text.includes('wird noch geladen')))
  ok('again: nothing is written while the page cannot be read', await says('Blatt') === `{"known":"${OLD}","own":0}`, await says('Blatt'))
  reads(null)
  await lands('once it can be read the stroke is saved with the old ink', OLD, 1, 20_000)
  const told = await page().locator('.lw-draw-notice').allInnerTexts()
  ok('again: the message that the handwriting is still being loaded is gone', !told.some((text) => text.includes('wird noch geladen')), told.join(' | '))
})

/**
 * The picture of the open note, held where it waits for the fonts. `work` runs meanwhile. `free` false: this picture never ends.
 * Says whether the press met the picture at all: without that a case proves nothing.
 */
const inPicture = async (page, work, free = true) => {
  await page.evaluate(() => {
    window.__inkDropTrace = []
    window.__pictures = 0
    const held = new Promise((resolve) => { window.__letGo = resolve })
    Object.defineProperty(document.fonts, 'ready', { configurable: true, get: () => { window.__pictures += 1; return held } })
    document.hasFocus = () => false
  })
  await until(() => page.evaluate(() => window.__pictures > 0), 'the picture of the note is being made', 60_000)
  const result = await work()
  const met = await page.evaluate((letGo) => {
    delete document.fonts.ready
    document.hasFocus = () => true
    if (letGo) window.__letGo()
    return window.__inkDropTrace.includes('sheet-borrowed')
  }, free)
  ok('the press met the picture', met)
  return { result }
}
const good = (list) => list.every(({ off, rises, time, took }) => off < 0.5 && rises && time > 150 && time < took + 120)
await run('preview', async ({ OLD, open, stroke, compare, lands, page, says }) => {
  await open(null)
  await sleep(2500)
  console.log(`preview: the window ${await page().evaluate(() => document.hasFocus()) ? 'has' : 'does not have'} the focus by itself`)
  await page().evaluate(() => { document.hasFocus = () => true })
  const live = await stroke()
  await lands('the first stroke is saved', OLD, 1)
  const measure = await compare([live])
  ok('preview: a stroke on the free sheet lies where the pen was', good(measure), JSON.stringify(measure))

  const one = await inPicture(page(), () => stroke(1))
  await lands('a stroke drawn while the picture is made is in the file', OLD, 2)
  const single = await compare([one.result])
  ok('preview: it lies where the pen was, with its pressure and time', good(single), JSON.stringify(single))

  await page().keyboard.press('Control+=')
  await page().keyboard.press('Control+=')
  await sleep(600)
  await page().evaluate(() => { document.querySelector('.unified-note-view').scrollTop += 700 })
  await sleep(600)
  const several = await inPicture(page(), async () => [await stroke(0), await stroke(2), await stroke(1)])
  await lands('three strokes during one picture are in the file', OLD, 5)
  const three = await compare(several.result)
  ok('preview: zoomed and scrolled down they lie where the pen was, in their order', good(three), JSON.stringify(three))

  await inPicture(page(), async () => { await stroke(4); await page().locator('button[data-ink-tool="eraser"]').first().click() })
  await lands('the eraser picked before the picture is done: the stroke is still a stroke and nothing is erased', OLD, 6)
  await inPicture(page(), () => stroke(4))
  await sleep(3000)
  ok('preview: a press of the eraser during a picture erases nothing later', await says('Blatt') === `{"known":"${OLD}","own":6}`, await says('Blatt'))
  await page().locator('button[data-ink-tool="write"]').first().click()
  // The picture is only made of a changed note.
  await stroke(5)
  await lands('writing goes on', OLD, 7)
  await inPicture(page(), () => stroke(6), false)
  await lands('a picture that never ends gives the sheet back, and the stroke is saved', OLD, 8)
}, true)
// The window goes on to another note, or closes, before the kept stroke is on the sheet.
for (const how of ['away', 'close']) await run(`preview-${how}`, async ({ OLD, open, stroke, lands, shown, page, close }) => {
  await open(null)
  await sleep(2500)
  await page().evaluate(() => { document.hasFocus = () => true })
  await stroke()
  await lands('the first stroke is saved', OLD, 1)
  await inPicture(page(), async () => {
    await stroke(1)
    if (how === 'close') return page().evaluate(() => { void window.fanotes.requestClose() })
    await openFile(page(), 'Zweites')
    return sleep(700)
  }).catch((error) => { if (how !== 'close' || !/closed/u.test(error.message)) throw error })
  if (how === 'away') await shown('Anderes.')
  else ok('preview-close: the app closes', await close())
  await lands('the stroke is in the note it was drawn in', OLD, 2)
}, true)

console.log(`\n${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
