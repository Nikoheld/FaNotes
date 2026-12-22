// Handwriting is found by the search in notes nobody opened, in the real desktop app with its default settings:
//  1. While the user does nothing, the app reads the pages of all notes. The notes keep their bytes and times, and no
//     file is added to the vault.
//  2. While the user writes or types, nothing is read.
//  3. After a restart nothing is read again, and the words are still found.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'
import { buildConvertPage } from './lib/convert-page-fixture.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'

const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = reporter.ok
const at = '2026-12-01T00:00:00.000Z'
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', name), 'utf8'))
const profile = createProfile('search-handwriting-', { recognitionLanguage: 'de' })
const template = buildConvertPage(60).strokes[0]
const full = (strokes) => strokes.map((stroke) => ({ ...template, ...stroke, points: stroke.points.map((point) => ({ ...template.points[0], ...point })) }))
const write = (name, text) => {
  const file = path.join(profile.vault, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  fs.utimesSync(file, 1_764_547_200, 1_764_547_200)
}
const famd = (title, page) => serializeFamd('', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title, paperStyle: 'plain', sourceWidth: page.width, sourceHeight: page.height, createdAt: at, updatedAt: at, strokes: full(page.strokes) },
  paperStyle: 'plain',
  textFields: [],
})
const german = benchPages('held', fixture('recognition-bench-ink.json'), fixture('ink-recognition-cases.json')).filter((page) => /^held-german/u.test(page.id)).slice(0, 4)
write('Start.md', '# Start\n\nGetippter Text.\n')
write('Seite 1.famd', famd('Seite 1', german[0]))
write('Fach/Seite 2.md', '# Seite 2\n')
write('Fach/Seite 2.famd', famd('Seite 2', german[1]))
write('Fach/Tief/Seite 3.famd', famd('Seite 3', german[2]))
write('Seite 4.famd', famd('Seite 4', german[3]))
const notes = ['Seite 1.famd', 'Fach/Seite 2.md', 'Fach/Tief/Seite 3.famd', 'Seite 4.famd']
/** The user's files; `.fanotes` is the app's own folder. */
const vaultFiles = () => fs.readdirSync(profile.vault, { recursive: true })
  .filter((name) => !name.startsWith('.fanotes') && fs.statSync(path.join(profile.vault, name)).isFile()).sort()
  .map((name) => [name, fs.statSync(path.join(profile.vault, name)).mtimeMs, fs.readFileSync(path.join(profile.vault, name), 'latin1')])
const readings = path.join(profile.userData, 'ink-readings')
const readingFiles = () => (fs.existsSync(readings) ? fs.readdirSync(readings).filter((name) => name.endsWith('.txt')).sort().map((name) => [name, fs.statSync(path.join(readings, name)).mtimeMs]) : [])
const until = async (what, seconds) => {
  for (let tries = 0; tries < seconds * 5; tries += 1) { if (await what()) return true; await sleep(200) }
  return false
}
const words = (page) => [...new Set(page.truth.match(/\p{L}{4,}/gu))]
const found = async (page) => {
  const counts = []
  for (const [index, sheet] of german.entries()) {
    let hits = 0
    for (const word of words(sheet)) if ((await page.evaluate((text) => window.fanotes.search(text), word)).some((hit) => hit.relativePath === notes[index])) hits += 1
    counts.push(hits)
  }
  return counts
}
const enough = (counts) => counts.every((hits, index) => hits >= words(german[index]).length * 0.8)

let app = launch(profile)
let browser
let page
/** `busy`: a key twice a second at the start, so no page is read meanwhile, however slow the machine is. */
const start = async (busy = false) => {
  const connected = await connect(app)
  browser = connected.browser
  page = connected.page
  if (busy) await page.evaluate(() => { window.busyKeys = setInterval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' })), 500) })
  await dismissNotices(page)
}
try {
  const before = vaultFiles()
  await start(true)
  const early = await found(page)
  check('at first the handwriting is not found', early.every((hits) => hits === 0), `${early.join(' ')}, ${readingFiles().length} read`)
  await page.evaluate(() => clearInterval(window.busyKeys))
  check('a first page is read while nothing happens', await until(() => readingFiles().length > 0, 120))

  // Input every half second: at most the page that was just ending comes in.
  await page.mouse.move(700, 500)
  const atInput = readingFiles().length
  for (let tries = 0; tries < 24; tries += 1) { await page.keyboard.press('Shift'); await sleep(500) }
  check('while the user is busy nothing is read', atInput < german.length && readingFiles().length <= atInput + 1, `${atInput} then ${readingFiles().length}`)

  check('all pages are read', await until(() => readingFiles().length === german.length, 120), `${readingFiles().length}/${german.length}`)
  const counts = await found(page)
  check('their words are found', enough(counts), counts.map((hits, index) => `${hits}/${words(german[index]).length}`).join(' '))
  check('the notes keep their bytes and times', JSON.stringify(vaultFiles()) === JSON.stringify(before))
  const [hit] = (await page.evaluate((text) => window.fanotes.search(text), words(german[2]).at(-1))).filter((item) => item.relativePath === notes[2])
  check('a hit points to its line on the page', hit?.inkAnchor?.y > 0, JSON.stringify(hit?.inkAnchor))

  const read = JSON.stringify(readingFiles())
  await quit(app, page)
  await stop(app, browser)
  app = launch(profile)
  await start()
  check('after a restart the words are found at once', enough(await found(page)))
  await sleep(50_000)
  check('and nothing is read again', JSON.stringify(readingFiles()) === read)
  // The note on screen gets its page statistics, read or not.
  const kept = (files) => files.map(([name, , bytes]) => { const { markdown, payload } = parseFamd(Buffer.from(bytes, 'latin1').toString('utf8')); return [name, markdown, { ...payload, pageStats: null }] })
  const flat = ([name, markdown, payload]) => ({ name, markdown, ...payload, ...payload.ink, ink: null })
  const [was, is] = [kept(before), kept(vaultFiles())].map((files) => files.map(flat))
  const changed = is.flatMap((file, index) => Object.keys({ ...file, ...was[index] }).filter((key) => JSON.stringify(file[key]) !== JSON.stringify(was[index]?.[key]))
    .map((key) => `${file.name} ${key}: ${JSON.stringify(was[index]?.[key])?.slice(0, 80)} > ${JSON.stringify(file[key])?.slice(0, 80)}`))
  check('the notes keep their ink and text', is.length === was.length && !changed.length, changed.join('; ').slice(0, 900))
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(reporter.failed() ? 1 : 0)
