// Real Electron: "Seite konvertieren" on two made-up school pages in automatic mode, as a student does it.
//
//  1. A task over the whole width, below it questions at the left and answers at the right, some in boxes: the text comes in
//     reading order, the fractions are written as 12/(v+3), and no line mixes the two sides.
//  2. A derivation beside a triangle: exponents, a root over a fraction, and the triangle is no text.
// Reading changes no ink. The corrected text goes into the note as before.
//   CONVERT_SHOTS=<folder>   screenshots
//   FANOTES_FORMULA_MODEL=<folder>   with the optional formula model installed; then also: cancelling while it reads
// Fail-before: on origin/main of 2026-12-29 the order, the fractions, the exponents and the figure checks fail.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'
import { buildConvertPage } from './lib/convert-page-fixture.mjs'
import { schoolPages } from './lib/school-bench-pages.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`convert school page: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('convert school page: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const shots = process.env.CONVERT_SHOTS

const profile = createProfile('convert-school-', {
  experimentalHandwritingToText: true,
  experimentalHandwritingToTextSeenVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  recognitionLanguage: 'de',
  recognitionMode: 'auto',
})
const at = '2026-12-01T00:00:00.000Z'
const pattern = buildConvertPage(40, 'dense').strokes[0]
const pages = schoolPages('tune', JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'recognition-bench-ink.json'), 'utf8')))
const writeNote = (name, id, keep = () => true) => {
  const page = pages.find((entry) => entry.id === id)
  const strokes = page.strokes.filter((_, index) => keep(page.strokeLines[index])).map((stroke) => ({ ...pattern, ...stroke, points: stroke.points.map((point) => ({ ...pattern.points[0], ...point })) }))
  const file = path.join(profile.vault, `${name}.famd`)
  fs.writeFileSync(file, serializeFamd(`# ${name}\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: page.width, sourceHeight: page.height, createdAt: at, updatedAt: at, strokes },
    paperStyle: 'plain',
    textFields: [],
  }))
  return { file, page, ink: () => JSON.stringify(parseFamd(fs.readFileSync(file, 'utf8')).payload.ink.strokes) }
}
const task = writeNote('Aufgabe', 'tune-exercise-c')
const steps = writeNote('Herleitung', 'tune-derivation-d')
// The same derivation without a word of text beside it.
const formulas = writeNote('Formelblatt', 'tune-derivation-d', (line) => line >= 3)
// Rows of their own, for leaving in the middle: readings of the same ink are kept.
const left = writeNote('Wechsel', 'tune-derivation-a', (line) => line >= 3)
const closed = writeNote('Schluss', 'tune-derivation-c', (line) => line >= 3)
// Leaving a note writes how long its page was open; everything else has to stay.
const content = (file) => { const { payload, ...rest } = parseFamd(fs.readFileSync(file, 'utf8')); return JSON.stringify([{ ...payload, pageStats: null }, rest]) }
const withModel = Boolean(process.env.FANOTES_FORMULA_MODEL)

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }) }
  await page.evaluate(() => {
    window.__longTasks = []
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__longTasks.push(Math.round(entry.duration)) }).observe({ type: 'longtask' })
  })
  const start = async (name) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 120_000 })
    await sleep(2000)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    await page.locator('button[aria-label="Mehr Werkzeuge"]').first().click()
    const item = page.locator('[role="menuitem"]:has-text("Seite konvertieren"), button:has-text("Seite konvertieren")').first()
    await item.waitFor({ state: 'visible', timeout: 20_000 })
    await item.click()
  }
  const convert = async (name) => {
    await start(name)
    await page.waitForFunction(() => document.querySelector('.lw-conversion-panel textarea')?.value && !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 240_000 }).catch(() => {})
    return page.evaluate(() => ({ text: document.querySelector('.lw-conversion-panel textarea')?.value ?? '', kind: document.querySelector('.lw-auto-detection strong')?.textContent ?? '', card: document.querySelector('.lw-conversion-panel')?.textContent ?? '' }))
  }

  const taskInk = task.ink()
  const first = await convert('Aufgabe')
  await shot('school-task.png')
  console.log(first.text)
  // The formula model writes `v - 3`, the word model `v-3`: blanks around operators do not count.
  const tight = (text) => text.replace(/ ?([-+=±]) ?/gu, '$1')
  const lines = first.text.split('\n')
  const line = (words) => lines.findIndex((entry) => words.test(entry))
  const order = [/Boot/u, /skizzieren/iu, /Tempo am/iu, /vergleichen/iu, /nehmen/iu, /Weg durch/iu, /^hinab\W.*\+ ?3$/iu].map(line)
  reporter.ok('the task, then the questions, then the answers', order.every((value, index) => value >= 0 && (!index || value > order[index - 1])), JSON.stringify(order))
  reporter.ok('no line mixes the two sides', !lines.some((entry) => /skizzieren|ufer|vergleichen|nehmen/iu.test(entry) && /durch|strom|- ?3|\+ ?3|\/\(/iu.test(entry)))
  reporter.ok('the fractions of the box are written in one row', /\/\(.{1,2}-3\)-12\/\(.{1,2}\+3\)=./u.test(tight(first.text)))
  reporter.ok('reading the task changed no ink', task.ink() === taskInk)

  /** Starts converting a page of formulas and waits until the model is reading: from the first row on it is. */
  const startReading = async (name) => {
    await start(name)
    await page.waitForFunction(() => /^[1-3]\//u.test(document.querySelector('[data-testid="conversion-progress"]')?.textContent.trim() ?? ''), null, { timeout: 60_000 })
  }
  if (withModel) {
    // Before the same rows are read below.
    const note = fs.readFileSync(formulas.file)
    await startReading('Formelblatt')
    const pressed = Date.now()
    await page.locator('.lw-conversion-progress button').click()
    await page.waitForFunction(() => !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 10_000 })
    reporter.ok('cancelling while the formula model reads ends the conversion', Date.now() - pressed < 2_000, `${Date.now() - pressed} ms`)
    await sleep(2500)
    reporter.ok('then no text comes, and the note is byte for byte the same', !await page.evaluate(() => document.querySelector('.lw-conversion-panel textarea')?.value) && fs.readFileSync(formulas.file).equals(note))

    const [one, other] = [content(left.file), content(steps.file)]
    await startReading('Wechsel')
    await page.locator('.file-tree__row', { hasText: 'Herleitung' }).first().click()
    await page.waitForFunction(() => !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 10_000 })
    await sleep(6000)
    const text = await page.evaluate(() => document.querySelector('.lw-conversion-panel textarea')?.value ?? '')
    reporter.ok('going to another note while the model reads: no text comes there', !text, text)
    reporter.ok('and ink and text of both notes stay as they were', content(left.file) === one && content(steps.file) === other)
  }

  const stepsInk = steps.ink()
  const second = await convert('Herleitung')
  await shot('school-derivation.png')
  console.log(second.text)
  reporter.ok('it is text, not one long formula', /Text$/u.test(second.kind), second.kind)
  reporter.ok('exponents and brackets of a step', /\(g\+2\)²=2A\+4-c²/u.test(tight(second.text)))
  reporter.ok('a root over a fraction', /\(-4±√\(.+\)\)\/2$/mu.test(tight(second.text)))
  reporter.ok('the triangle and its names are no text', second.text.split('\n').length === steps.page.lines.length, second.text.split('\n').length)
  reporter.ok('the card says that a drawing was left out', /Zeichnung/u.test(second.card), second.card.slice(0, 200))
  reporter.ok('reading the derivation changed no ink', steps.ink() === stepsInk)

  const formulasInk = formulas.ink()
  const third = await convert('Formelblatt')
  await shot('school-formulas.png')
  console.log(third.kind, third.text)
  reporter.ok('a page of steps only is read as well', /\(g\+2\)²=2A\+4-c²/u.test(tight(third.text)) && /√\(/u.test(third.text), third.kind)
  reporter.ok('reading the formulas changed no ink', formulas.ink() === formulasInk)
  console.log('longest tasks of the window (ms):', (await page.evaluate(() => window.__longTasks)).sort((a, b) => b - a).slice(0, 6).join(', '))
  await convert('Herleitung')

  // The corrected text goes into the note, the ink stays unless the user asks for "Ersetzen".
  const field = page.locator('.lw-conversion-panel textarea')
  await field.fill(second.text.replace('Dreieck', 'DREIECK'))
  await page.locator('.lw-conversion-panel .lw-primary-action').click()
  for (let tries = 0; tries < 100 && !fs.readFileSync(steps.file, 'utf8').includes('DREIECK'); tries += 1) await sleep(200)
  await sleep(500)
  const saved = fs.readFileSync(steps.file, 'utf8')
  reporter.ok('the corrected text is in the note', saved.includes('DREIECK') && /√\(/u.test(saved))
  const ids = (json) => JSON.stringify(JSON.parse(json).map((stroke) => stroke.id))
  reporter.ok('and all the ink is still there', ids(steps.ink()) === ids(stepsInk))
  await shot('school-inserted.png')
  if (withModel) {
    const note = content(closed.file)
    await startReading('Schluss')
    await quit(app, page)
    const helpers = () => fs.readdirSync('/proc').filter((pid) => { try { return /^\d+$/u.test(pid) && fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(profile.userData) } catch { return false } })
    for (let tries = 0; tries < 50 && helpers().length; tries += 1) await sleep(100)
    reporter.ok('closing the app while the model reads: ink and text stay as they were, no process is left', content(closed.file) === note && !helpers().length, helpers().join())
  }
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(reporter.failed() ? 1 : 0)
