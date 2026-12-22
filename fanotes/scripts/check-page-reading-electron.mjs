// The search reads a handwritten page as text, in the real desktop app:
//  1. A note that is only opened is found by its handwritten words, at their place on the page; its file keeps the same
//     bytes and time. Opened again it is not read again.
//  2. After writing, the reading goes into the note once, when the window lost the focus. Words the user corrected in the
//     margin stay, in the note and in the search.
//  3. A deleted note gives no hits, and the readings may be deleted.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, root, sleep, stop } from './lib/desktop-flow.mjs'
import { buildConvertPage } from './lib/convert-page-fixture.mjs'
import { benchPages, Page } from './lib/recognition-bench-pages.mjs'

const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = reporter.ok
const at = '2026-12-01T00:00:00.000Z'
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', name), 'utf8'))
const profile = createProfile('page-reading-', {
  experimentalHandwritingToText: true,
  experimentalHandwritingToTextSeenVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  recognitionLanguage: 'de',
  recognitionMode: 'auto',
})
const template = buildConvertPage(60).strokes[0]
const full = (strokes) => strokes.map((stroke) => ({ ...template, ...stroke, points: stroke.points.map((point) => ({ ...template.points[0], ...point })) }))
const fileOf = (name) => path.join(profile.vault, `${name}.famd`)
const writeNote = (name, page, transcript) => {
  fs.writeFileSync(fileOf(name), serializeFamd(`# ${name}\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: page.width, sourceHeight: page.height, createdAt: at, updatedAt: at, strokes: full(page.strokes), ...(transcript ? { searchTranscript: transcript, transcriptMode: 'text-and-math', transcriptUpdatedAt: at } : {}) },
    paperStyle: 'plain',
    textFields: [],
  }))
  fs.utimesSync(fileOf(name), 1_764_547_200, 1_764_547_200)
}
const ink = fixture('recognition-bench-ink.json')
const pages = benchPages('held', ink, fixture('ink-recognition-cases.json'))
const german = pages.filter((page) => /^held-german/u.test(page.id))
const old = '0.1000\t\\in \\sum^{Z} = \\subseteq'
writeNote('Lesen', german[0], old)
writeNote('Schreiben', german[1], old)
const equations = new Page(77)
for (const [index, line] of ['3x + 5 = 20', '3x = 15', 'x = 5'].entries()) equations.write(ink.writers.tst_UJI_W12, line, { x: 90, y: 160 + index * 70, size: 15 })
writeNote('Gleichung', equations.done('formulas', 'formula', 'de'))
const stateOf = (name) => ({ bytes: fs.readFileSync(fileOf(name), 'utf8'), at: fs.statSync(fileOf(name)).mtimeMs })
const inkOf = (name) => parseFamd(fs.readFileSync(fileOf(name), 'utf8')).payload.ink
const readings = path.join(profile.userData, 'ink-readings')
const readingFiles = () => (fs.existsSync(readings) ? fs.readdirSync(readings).filter((name) => name.endsWith('.txt')) : [])
const until = async (what, seconds) => {
  for (let tries = 0; tries < seconds * 5; tries += 1) { if (await what()) return true; await sleep(200) }
  return false
}
const words = (page) => [...new Set(page.truth.match(/\p{L}{4,}/gu))]

const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  // The debugger keeps the page focused; the check decides instead.
  const focus = (value) => page.evaluate((on) => { document.hasFocus = () => on; window.dispatchEvent(new Event(on ? 'focus' : 'blur')) }, value)
  await focus(true)
  const search = (query) => page.evaluate((text) => window.fanotes.search(text), query)
  const openNote = async (name) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 120_000 })
    await sleep(1500)
  }
  const found = async (name, list) => {
    const hits = []
    for (const word of list) if ((await search(word)).some((hit) => hit.relativePath === `${name}.famd`)) hits.push(word)
    return hits
  }

  // ── 1. Only opened ──
  const before = stateOf('Lesen')
  const wanted = words(german[0])
  check('before it is read, the handwriting is not found', (await found('Lesen', wanted)).length === 0)
  await openNote('Lesen')
  const started = Date.now()
  check('the page is read while the note is only open', await until(async () => (await found('Lesen', wanted)).length >= wanted.length * 0.8, 90), `${Date.now() - started} ms`)
  const hits = await found('Lesen', wanted)
  check('its words are found', hits.length >= wanted.length * 0.8, `${hits.length}/${wanted.length}`)
  const anchors = [await search(hits[0]), await search(hits.at(-1))].map((list) => list.find((hit) => hit.relativePath === 'Lesen.famd')?.inkAnchor?.y)
  check('a hit points to its line', anchors[0] < anchors[1], JSON.stringify({ words: [hits[0], hits.at(-1)], anchors }))
  await focus(false)
  await sleep(3_000)
  await focus(true)
  await openNote('Gleichung')
  await sleep(1_000)
  const after = stateOf('Lesen')
  // Page statistics are written into every note that is looked at, read or not.
  const kept = ({ bytes }) => { const { markdown, payload } = parseFamd(bytes); return JSON.stringify({ markdown, ...payload, pageStats: null }) }
  check('the note keeps its ink, its text and its transcript', kept(after) === kept(before))
  await until(() => readingFiles().length >= 3, 90)
  const times = () => JSON.stringify(readingFiles().map((name) => [name, fs.statSync(path.join(readings, name)).mtimeMs]))
  const readTimes = times()
  await openNote('Lesen')
  await sleep(9_000)
  check('opened again, the page is not read again', times() === readTimes)

  // ── 2. Written ──
  await openNote('Schreiben')
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) await page.keyboard.press('Control+d')
  await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
  const stroke = async (dy) => {
    const box = await page.locator('.unified-paper canvas.lw-tablet-canvas-live').first().boundingBox()
    const x = Math.max(420, box.x + 120)
    await page.mouse.move(x, 700 + dy)
    await page.mouse.down()
    await page.mouse.move(x + 60, 705 + dy, { steps: 6 })
    await page.mouse.up()
  }
  const count = inkOf('Schreiben').strokes.length
  await stroke(0)
  check('the stroke is saved', await until(() => inkOf('Schreiben').strokes.length === count + 1, 20))
  await until(() => readingFiles().length >= 4, 60)
  await sleep(1_500)
  check('the note keeps its transcript while the window has the focus', inkOf('Schreiben').searchTranscript === old)
  await focus(false)
  const own = words(german[1])
  const inNote = () => own.filter((word) => (inkOf('Schreiben').searchTranscript ?? '').includes(word))
  check('without the focus the reading goes into the note', await until(() => inNote().length >= own.length * 0.8, 40), `${inNote().length}/${own.length}`)
  await sleep(2_000)
  const settled = stateOf('Schreiben')
  await sleep(8_000)
  check('with one save', stateOf('Schreiben').at === settled.at)
  await focus(true)

  // The user corrects a word in the margin and writes on.
  const from = inNote()[0]
  await page.evaluate(() => { window.__f = []; for (const t of ['focusin', 'focusout', 'pointerdown', 'click']) document.addEventListener(t, (e) => window.__f.push([t, Math.round(performance.now()), e.target.tagName, String(e.target.className).slice(0, 40), document.hasFocus()]), true) })
  await page.locator('.lw-margin-transcript button', { hasText: from }).first().click()
  await sleep(1500)
  console.log('DEBUG', from, JSON.stringify(await page.evaluate(() => [window.__f, document.querySelector('.lw-margin-transcript')?.outerHTML.slice(0, 900)])))
  await page.screenshot({ path: '/srv/agents/fanotes/.site-redesign-tools/tmp/r18-ink-scratch/margin.png' })
  await page.locator('.lw-margin-transcript input').first().fill('Zebrafink')
  await page.keyboard.press('Enter')
  await stroke(40)
  check('the correction is saved', await until(() => inkOf('Schreiben').searchTranscript.includes('Zebrafink') && inkOf('Schreiben').strokes.length === count + 2, 20))
  const files = readingFiles().length
  await until(() => readingFiles().length > files, 60)
  await focus(false)
  await sleep(6_000)
  const lines = inkOf('Schreiben').searchTranscript.split('\n')
  const corrected = lines.filter((line) => line.includes('Zebrafink'))
  check('a new reading keeps the corrected word', corrected.length === 1 && !corrected[0].includes(from), JSON.stringify(corrected))
  check('and reads the other lines', inNote().length >= own.length * 0.7, `${inNote().length}/${own.length}`)
  check('the search finds the corrected word', (await found('Schreiben', ['Zebrafink'])).length === 1)
  await focus(true)

  // A page of formulas the user writes on.
  await openNote('Gleichung')
  const steps = inkOf('Gleichung').strokes.length
  await stroke(80)
  check('a stroke on the page of formulas is saved', await until(() => inkOf('Gleichung').strokes.length === steps + 1, 20))
  await focus(false)
  const formula = () => readingFiles().map((name) => fs.readFileSync(path.join(readings, name), 'utf8')).find((text) => /\\/u.test(text) && text.split('\n').length > 3)
  check('it keeps the formula reading beside the text', await until(() => Boolean(formula()), 60), JSON.stringify(formula()))
  await focus(true)

  // ── 3. Deleted ──
  fs.rmSync(readings, { recursive: true })
  check('without the readings the search still works', (await found('Lesen', wanted)).length === hits.length)
  fs.rmSync(fileOf('Lesen'))
  check('a deleted note gives no hits', await until(async () => (await found('Lesen', [hits[0]])).length === 0, 20))
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(reporter.failed() ? 1 : 0)
