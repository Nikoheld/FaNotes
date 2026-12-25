// Real Electron: "Seite konvertieren" on a big handwriting page must not freeze the app.
//
//  1. Cancel: a conversion started on a big page stops at once when "Abbrechen" is pressed (no text appears, the button is
//     back, the page ink is untouched), and the app was not blocked meanwhile.
//  2. Note switch: leaving the note while it converts ends the conversion; nothing lands in the other note.
//  3. Full conversion of a page of CONVERT_STROKES strokes (family CONVERT_FAMILY: dense | traced): progress is shown, the
//     text is right, and the longest block of the renderer's main thread stays small. A block is measured as the longest gap
//     between two turns of the event loop (a 4 ms timer chain), so it is what pen input would have waited for.
//     The limit scales with how slow this machine is (a fixed reference loop), so a busy CI runner does not fail it.
//
//   CONVERT_STROKES=1000   strokes of the page (CI default 600)
//   CONVERT_FAMILY=dense   dense: 20 strokes per line like real handwriting; traced: ~300 tiny strokes per line
//   CONVERT_MODE=text      recognition mode setting (text | auto)
//   CONVERT_MEASURE=1      only measure and print (CONVERT_REPORT=<file> writes the numbers), no assertions (baseline runs)
//   CONVERT_LIMIT_MS=250   limit for the longest block on a reference-speed machine
//  4. The same page again reads nothing twice.  5. Crossed-out words that were left out are named, and one press reads them.
//  6. In automatic mode a page of sentences becomes text and a page of formulas a formula (CONVERT_AUTO_ONLY=1: only this).
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'
import { buildConvertPage } from './lib/convert-page-fixture.mjs'
import { installBlockMonitor, readBlockMonitor, referenceLoopMs, resetBlockMonitor } from './lib/convert-page-probe.mjs'
import { markedPages } from './lib/ink-marks-pages.mjs'
import { benchPages, Page } from './lib/recognition-bench-pages.mjs'
import { diffProcesses, snapshotProcesses } from './lib/process-cpu.mjs'

const require = createRequire(import.meta.url)
/** A page on which the app finds all three crossed-out words. */
const STRUCK_PAGE = 'crossed-out words/tst_UPV_W33/0'
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`convert page responsive: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('convert page responsive: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const measureOnly = process.env.CONVERT_MEASURE === '1'
// CONVERT_FULL_ONLY=1: only the whole-page conversion (also runs on a build without progress and Cancel).
const fullOnly = process.env.CONVERT_FULL_ONLY === '1'
const autoOnly = process.env.CONVERT_AUTO_ONLY === '1'
const check = (name, pass, detail = '') => { if (measureOnly) console.log(`${pass ? 'ok  ' : 'note'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 200)}` : ''}`); else reporter.ok(name, pass, detail) }
const at = '2026-12-01T00:00:00.000Z'
const target = Number(process.env.CONVERT_STROKES) || 600
const family = process.env.CONVERT_FAMILY || 'dense'
const limitBase = Number(process.env.CONVERT_LIMIT_MS) || 250
const sheet = buildConvertPage(target, family)

const profile = createProfile('convert-page-', {
  experimentalHandwritingToText: true,
  experimentalHandwritingToTextSeenVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  recognitionLanguage: 'de',
  recognitionMode: process.env.CONVERT_MODE || (autoOnly ? 'auto' : 'text'),
})
const writeNote = (name, strokes, width, height) => {
  const file = path.join(profile.vault, `${name}.famd`)
  fs.writeFileSync(file, serializeFamd(`# ${name}\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: width, sourceHeight: height, createdAt: at, updatedAt: at, strokes },
    paperStyle: 'plain',
    textFields: [],
  }))
  return file
}
const notePath = writeNote('Seite', sheet.strokes, sheet.sourceWidth, sheet.sourceHeight)
const small = buildConvertPage(40, 'dense')
const otherPath = writeNote('Zweite', small.strokes, small.sourceWidth, small.sourceHeight)
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', name), 'utf8'))
const struck = markedPages(fixture('recognition-bench-ink.json'), fixture('ink-recognition-cases.json')).find((entry) => entry.id === STRUCK_PAGE)
const struckPath = writeNote('Gestrichen', struck.strokes.map((stroke) => ({ ...small.strokes[0], ...stroke })), struck.width, struck.height)
const benchInk = fixture('recognition-bench-ink.json')
const full = (strokes) => strokes.map((stroke) => ({ ...small.strokes[0], ...stroke, points: stroke.points.map((point) => ({ ...small.strokes[0].points[0], ...point })) }))
const sentences = benchPages('held', benchInk, fixture('ink-recognition-cases.json')).find((entry) => entry.id === 'held-german-0')
const sentencesPath = writeNote('Klartext', full(sentences.strokes), sentences.width, sentences.height)
const equations = new Page(77)
for (const [index, line] of ['3x + 5 = 20', '3x = 15', 'x = 5'].entries()) equations.write(benchInk.writers.tst_UJI_W12, line, { x: 90, y: 160 + index * 70, size: 15 })
const formulas = equations.done('formulas', 'formula', 'de')
writeNote('Gleichung', full(formulas.strokes), formulas.width, formulas.height)
const { parseFamd } = require('../electron/famd.cjs')
// The app may rewrite the file when it opens it; what must never change is the ink.
const inkOf = () => JSON.stringify(parseFamd(fs.readFileSync(notePath, 'utf8')).payload.ink.strokes)
const originalInk = inkOf()

const app = launch(profile)
let browser = null
const report = { target, family, strokes: sheet.strokes.length, lines: sheet.lines }
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  const openNote = async (name) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 120_000 })
    await sleep(2000)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
  }
  /**
   * A resting user's page is read for the search, and a page already read converts in a moment. A key twice a second
   * keeps that reader away between the conversions, so each of them has the whole page to read.
   */
  const busy = (on) => page.evaluate((value) => {
    clearInterval(window.busyKeys)
    if (value) window.busyKeys = setInterval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' })), 500)
  }, on)
  /** Opens the tools menu (not part of what is measured) and presses "Seite konvertieren". */
  const startConversion = async ({ measure = false } = {}) => {
    await page.locator('button[aria-label="Mehr Werkzeuge"]').first().click()
    const item = page.locator('[role="menuitem"]:has-text("Seite konvertieren"), button:has-text("Seite konvertieren")').first()
    await item.waitFor({ state: 'visible', timeout: 20_000 })
    await sleep(600)
    await busy(false)
    if (measure) { await resetBlockMonitor(page); report.cpuBefore = snapshotProcesses(app.child.pid); report.t0 = Date.now() }
    await item.click()
  }
  const panelText = () => page.evaluate(() => document.querySelector('.lw-conversion-panel textarea')?.value ?? '')
  const progress = () => page.evaluate(() => document.querySelector('[data-testid="conversion-progress"]')?.textContent ?? null)
  await openNote('Seite')
  await busy(true)
  report.referenceLoopMs = Math.round(await referenceLoopMs(page) * 10) / 10
  const slowdown = Math.max(1, report.referenceLoopMs / 30)
  const limit = Math.round(limitBase * slowdown)
  await installBlockMonitor(page)
  await sleep(1500)

  if (!autoOnly) {
  // ── 1. Cancel ──
  if (!fullOnly) {
  await startConversion({ measure: true })
  let seen = null
  for (let tries = 0; tries < 400 && !seen; tries += 1) {
    const text = await progress()
    if (text && /\d+\/\d+/u.test(text)) seen = text
    else await sleep(100)
  }
  check('progress ("n/m Zeilen gelesen") is shown while the page converts', Boolean(seen), seen)
  const cancelStarted = Date.now()
  await page.locator('.lw-conversion-progress button').click({ timeout: 20_000 }).catch(() => {})
  const stopped = await page.waitForFunction(() => !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 5_000 }).then(() => true, () => false)
  report.cancelMs = Date.now() - cancelStarted
  await busy(true)
  check('Abbrechen ends the conversion at once', stopped && report.cancelMs < 2_000, `${report.cancelMs} ms`)
  await sleep(4_000)
  check('a cancelled conversion shows no text', (await panelText()) === '', JSON.stringify((await panelText()).slice(0, 60)))
  const cancelBlock = await readBlockMonitor(page)
  report.cancelBlock = cancelBlock
  check(`the app was not blocked while converting and cancelling (longest ${cancelBlock.max} ms, limit ${limit} ms)`, cancelBlock.max <= limit, JSON.stringify(cancelBlock.worst) + JSON.stringify(cancelBlock.loaf))

  // ── 1b. Closing the card ends the conversion too ──
  const cardShown = () => page.evaluate(() => Boolean(document.querySelector('.lw-conversion-panel')))
  await startConversion()
  for (let tries = 0; tries < 400 && !(await progress()); tries += 1) await sleep(100)
  const during = await progress()
  await page.locator('.lw-conversion-panel button[aria-label="Konvertierung schließen"]').click({ timeout: 20_000 })
  await busy(true)
  await sleep(300)
  const closed = !(await cardShown())
  // Longer than the whole page takes to read.
  let reopened = false
  for (let tries = 0; tries < 100 * slowdown && !reopened; tries += 1) { await sleep(100); reopened = await cardShown() }
  check('the card closed during the reading stays closed', Boolean(during) && closed && !reopened, JSON.stringify({ during, closed, reopened }))
  check('and the ink is unchanged', inkOf() === originalInk)
  if (reopened) await page.locator('.lw-conversion-panel button[aria-label="Konvertierung schließen"]').click()

  // ── 1c. Leaving the pen ends it as well ──
  await startConversion()
  for (let tries = 0; tries < 400 && !(await progress()); tries += 1) await sleep(100)
  const beforeLeaving = await progress()
  await page.keyboard.press('Control+d')
  await busy(true)
  await page.waitForFunction(() => !document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
  await sleep(10_000 * slowdown)
  await page.keyboard.press('Control+d')
  await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
  await sleep(700)
  check('no card comes back after typing in between', Boolean(beforeLeaving) && !(await cardShown()), beforeLeaving)

  // ── 2. Leaving the note ends the conversion ──
  await startConversion()
  for (let tries = 0; tries < 400 && !(await progress()); tries += 1) await sleep(100)
  check('a new conversion starts right after the card was closed', Boolean(await progress()))
  await page.locator('.file-tree__row', { hasText: 'Zweite' }).first().click()
  await busy(true)
  await page.waitForFunction(() => !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 10_000 }).catch(() => {})
  await sleep(5_000)
  const otherText = await panelText()
  const notices = await page.evaluate(() => [...document.querySelectorAll('.lw-draw-notice')].map((node) => node.textContent))
  check('after switching notes no conversion result or error shows up in the other note', otherText === '' && !notices.some((text) => /Handschrift konnte nicht|Konvertierung/u.test(text ?? '')), JSON.stringify({ otherText: otherText.slice(0, 40), notices }))
  check('the converted note kept all its ink', inkOf() === originalInk)
  await page.locator('.file-tree__row', { hasText: 'Seite' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await sleep(1200)
  }

  }

  // ── 3. The whole page ──
  await startConversion({ measure: true })
  const started = report.t0
  const cpuBefore = report.cpuBefore
  delete report.cpuBefore
  const peak = {}
  let text = ''
  let sawProgress = false
  const deadline = Date.now() + (Number(process.env.CONVERT_TIMEOUT_MS) || 900_000)
  while (Date.now() < deadline) {
    const sample = snapshotProcesses(app.child.pid)
    for (const [kind, value] of Object.entries(sample)) peak[kind] = Math.max(peak[kind] ?? 0, value.threads)
    if (await progress()) sawProgress = true
    text = await panelText()
    if (text) break
    await sleep(400)
  }
  report.convertMs = Date.now() - started
  report.cpu = diffProcesses(cpuBefore, snapshotProcesses(app.child.pid))
  report.peakThreads = peak
  report.monitor = await readBlockMonitor(page)
  report.text = text
  report.textLines = text ? text.split('\n').length : 0
  console.log(JSON.stringify({ ...report, text: undefined, textSample: text.slice(0, 120) }))
  if (process.env.CONVERT_REPORT) fs.writeFileSync(process.env.CONVERT_REPORT, JSON.stringify(report, null, 2))
  check('the page converted to text', text.length > 10, text.length)
  if (!fullOnly) check('progress was shown during the conversion', sawProgress)
  const expected = family === 'dense' ? /Williams/u : /\p{L}{3}/u
  const good = text.split('\n').filter((entry) => expected.test(entry)).length
  check('the text reads like the ink (most lines recognized)', good >= Math.floor(sheet.lines * 0.8), `${good}/${sheet.lines} lines`)
  check(`the longest block of the main thread is small (${report.monitor.max} ms, limit ${limit} ms)`, report.monitor.max <= limit, JSON.stringify(report.monitor.worst) + JSON.stringify(report.monitor.loaf))
  check('the page ink was not changed by the conversion', inkOf() === originalInk)

  // ── 4. Converting the same page again reads nothing twice ──
  if (!fullOnly) {
  await startConversion({ measure: true })
  const againStarted = report.t0
  delete report.cpuBefore
  await sleep(400)
  for (let tries = 0; tries < 1200 && await progress(); tries += 1) await sleep(100)
  report.againMs = Date.now() - againStarted
  report.againMonitor = await readBlockMonitor(page)
  check(`the same page converts again from what was read before (${report.againMs} ms, first time ${report.convertMs} ms)`, report.againMs < Math.max(4_000 * slowdown, report.convertMs * 0.4))
  check('and the text is the same', (await panelText()) === text)

  // ── 5. What was left out is said, and one press reads it too ──
  const waitForText = async (before) => {
    await page.waitForFunction((old) => { const value = document.querySelector('.lw-conversion-panel textarea')?.value; return Boolean(value) && value !== old && !document.querySelector('[data-testid="conversion-progress"]') }, before, { timeout: 120_000 }).catch(() => {})
    return panelText()
  }
  const inkBefore = JSON.stringify(parseFamd(fs.readFileSync(struckPath, 'utf8')).payload.ink.strokes.map((stroke) => stroke.id))
  await openNote('Gestrichen')
  await startConversion()
  const without = await waitForText('')
  const note = page.locator('[data-testid="conversion-left-out-words"]')
  const said = await note.innerText({ timeout: 5_000 }).catch(() => '')
  check('the panel says how many crossed-out words it left out', /3 durchgestrichene Wörter ausgelassen/u.test(said), said)
  if (process.env.CONVERT_SHOTS) await page.screenshot({ path: path.join(process.env.CONVERT_SHOTS, 'conversion-left-out.png') })
  // A correction typed before the press stays, whatever is read too or left out again.
  const field = page.locator('.lw-conversion-panel textarea')
  const corrected = without.replace('war warm', 'war WARM')
  await field.fill(corrected)
  await note.locator('button').click({ timeout: 5_000 }).catch(() => {})
  const everything = await waitForText(corrected)
  const saidNow = await note.innerText({ timeout: 5_000 }).catch(() => '')
  check('one press reads them too and keeps the correction', everything.length > corrected.length && everything.includes('WARM') && /mitgelesen/u.test(saidNow), JSON.stringify({ corrected, everything, saidNow }))
  if (process.env.CONVERT_SHOTS) await page.screenshot({ path: path.join(process.env.CONVERT_SHOTS, 'conversion-read-too.png') })
  await note.locator('button').click({ timeout: 5_000 }).catch(() => {})
  const back = await waitForText(everything)
  check('another press leaves them out again and keeps the correction', back === corrected, back)

  // A cancelled run leaves the card as it was, and the next press still works.
  const label = await note.innerText()
  const cancelled = await page.evaluate(async () => {
    document.querySelector('[data-testid="conversion-left-out-words"] button').click()
    for (let tries = 0; tries < 2000; tries += 1) {
      const button = document.querySelector('[data-testid="conversion-progress"] button')
      if (button) { button.click(); return true }
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    return false
  })
  await sleep(1500)
  check('cancelling leaves the text and the note as they were', cancelled && await panelText() === back && await note.innerText() === label, JSON.stringify({ cancelled, now: await panelText() }))
  await note.locator('button').click({ timeout: 5_000 }).catch(() => {})
  const readToo = await waitForText(back)
  await note.locator('button').click({ timeout: 5_000 }).catch(() => {})
  const final = await waitForText(readToo)
  check('after a cancelled run both presses still work', readToo.length > back.length && readToo.includes('WARM') && final === back, JSON.stringify({ readToo, final }))

  // Picking another reading for a character changes that place only.
  await note.locator('button').click({ timeout: 5_000 }).catch(() => {})
  const readAgain = await waitForText(final)
  const pickAt = async (index, before) => {
    const token = page.locator('.lw-token').filter({ has: page.locator('.lw-token-alternatives') }).nth(index)
    await token.hover() // the other readings open under the character
    const other = token.locator('.lw-token-alternatives button:not(.is-active)').first()
    const char = await other.innerText()
    await other.click({ timeout: 10_000 })
    return { char, text: await waitForText(before) }
  }
  const differences = (a, b) => { const [x, y] = [[...a], [...b]]; return x.length === y.length ? x.filter((char, at) => char !== y[at]).length : -1 }
  const one = await pickAt(0, readAgain)
  check('a picked character keeps the correction and the words read too', differences(readAgain, one.text) === 1 && one.text.includes('WARM'), JSON.stringify({ readAgain, one }))
  const two = await pickAt(4, one.text)
  check('a second pick keeps the first', differences(readAgain, two.text) === 2 && differences(one.text, two.text) === 1, JSON.stringify(two))
  // Both picks were in a crossed-out word: the user corrected it, so it is not taken away again.
  await note.locator('button').click({ timeout: 5_000 }).catch(() => {})
  const stays = await page.locator('.lw-draw-notice', { hasText: 'Dein korrigierter Text bleibt, wie er ist' }).first().waitFor({ timeout: 60_000 }).then(() => true, () => false)
  check('a crossed-out word the user corrected stays, and a notice says so', stays && await panelText() === two.text, JSON.stringify({ stays, now: await panelText() }))

  // After inserting, the reading belongs to the note: nothing is left to read too.
  await page.locator('.lw-conversion-panel .lw-primary-action').click()
  for (let tries = 0; tries < 100 && !fs.readFileSync(struckPath, 'utf8').includes('WARM'); tries += 1) await sleep(200)
  await sleep(500)
  check('the text is in the note and the note about left-out words is gone', fs.readFileSync(struckPath, 'utf8').includes('WARM') && await note.count() === 0, await note.count())
  if (process.env.CONVERT_SHOTS) await page.screenshot({ path: path.join(process.env.CONVERT_SHOTS, 'conversion-inserted.png') })
  check('the crossed-out ink is still on the page', JSON.stringify(parseFamd(fs.readFileSync(struckPath, 'utf8')).payload.ink.strokes.map((stroke) => stroke.id)) === inkBefore)

  // A pen stroke ends while the words are read too: it empties the card, and the reading of the page before it must not fill it.
  await startConversion()
  await note.waitFor({ timeout: 60_000 })
  await page.mouse.move(520, 700)
  await page.mouse.down()
  await page.mouse.move(580, 720, { steps: 6 })
  await page.evaluate(() => {
    window.__strokeEnd = null
    window.addEventListener('pointerup', () => { window.__strokeEnd = Boolean(document.querySelector('[data-testid="conversion-progress"]')) }, { capture: true, once: true })
    document.querySelector('[data-testid="conversion-left-out-words"] button').click()
  })
  await page.mouse.up()
  const during = await page.evaluate(() => window.__strokeEnd)
  const notice = await page.locator('.lw-draw-notice', { hasText: 'Die Seite oder der Text hat sich geändert. Konvertiere noch einmal.' }).first().waitFor({ timeout: 60_000 }).then(() => true, () => false)
  await page.waitForFunction(() => !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 60_000 })
  await sleep(1500)
  const left = { during, text: await page.evaluate(() => document.querySelector('.lw-conversion-panel textarea')?.value ?? ''), row: await note.count() }
  check('a pen stroke while the words are read too leaves the card empty', left.during && left.text === '' && left.row === 0, JSON.stringify(left))
  check('and a notice says to convert again', notice)
  for (let tries = 0; tries < 50 && parseFamd(fs.readFileSync(struckPath, 'utf8')).payload.ink.strokes.length !== JSON.parse(inkBefore).length + 1; tries += 1) await sleep(200)
  check('and the stroke is on the page', parseFamd(fs.readFileSync(struckPath, 'utf8')).payload.ink.strokes.length === JSON.parse(inkBefore).length + 1)
  }
  }

  // ── 6. Automatic mode: sentences stay text, formulas stay formulas ──
  if (!fullOnly) {
  const inkIds = () => JSON.stringify(parseFamd(fs.readFileSync(sentencesPath, 'utf8')).payload.ink.strokes.map((stroke) => [stroke.id, stroke.points.length]))
  const sentencesInk = inkIds()
  const result = async () => {
    await page.waitForFunction(() => document.querySelector('.lw-conversion-panel textarea')?.value && !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 300_000 }).catch(() => {})
    return { text: await panelText(), kind: await page.evaluate(() => document.querySelector('.lw-auto-detection strong')?.textContent ?? '') }
  }
  const mode = (name) => page.locator('.lw-conversion-panel .lw-mode-switch button', { hasText: name }).click()
  const shot = async (name) => {
    if (!process.env.CONVERT_SHOTS) return
    // The note opens in the middle of its sheet: show the top of the ink.
    await page.evaluate(() => {
      const view = document.querySelector('.paper-view')
      view.scrollTop += document.querySelector('.unified-paper canvas').getBoundingClientRect().top - view.getBoundingClientRect().top
    })
    await sleep(700)
    await page.screenshot({ path: path.join(process.env.CONVERT_SHOTS, name) })
  }
  await openNote('Klartext')
  await shot('page.png')
  await startConversion()
  await page.locator('.lw-conversion-panel').waitFor({ timeout: 30_000 })
  const autoStarted = Date.now()
  // Started in text mode (the profile of this check): changing the mode converts again, also before the glyph recognizer was ever loaded.
  if (!autoOnly) { await result(); await mode('Automatisch') }
  const prose = await result()
  report.autoMs = Date.now() - autoStarted
  await shot('automatic-sentences.png')
  const words = sentences.truth.match(/\p{L}{3,}/gu)
  const found = words.filter((word) => prose.text.toLowerCase().includes(word.toLowerCase())).length
  check('automatic mode reads a page of sentences as text', /Text$/u.test(prose.kind) && found >= words.length * 0.8, JSON.stringify({ kind: prose.kind, words: `${found}/${words.length}`, ms: report.autoMs, text: prose.text.slice(0, 90) }))
  await mode('Mathematik')
  const forced = await result()
  check('choosing Mathematik by hand still reads the page as a formula', forced.text.length > 0 && forced.text !== prose.text, JSON.stringify(forced.text.slice(0, 80)))
  await mode('Text')
  const chosen = await result()
  check('choosing Text by hand gives the text', words.filter((word) => chosen.text.toLowerCase().includes(word.toLowerCase())).length >= words.length * 0.8, JSON.stringify(chosen.text.slice(0, 80)))
  check('the ink of the page of sentences did not change', inkIds() === sentencesInk)
  await openNote('Gleichung')
  await startConversion()
  await page.locator('.lw-conversion-panel').waitFor({ timeout: 30_000 })
  await result()
  await mode('Automatisch')
  const formula = await result()
  await shot('automatic-formulas.png')
  check('automatic mode still reads a page of formulas as a formula', /Mathematik$/u.test(formula.kind) && formula.text.length > 0, JSON.stringify(formula))
  }
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(!measureOnly && reporter.failed() ? 1 : 0)
