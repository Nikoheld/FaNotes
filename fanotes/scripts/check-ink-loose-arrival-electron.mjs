// Real Electron: while the note of an archive is open with the pen, a loose `.famd` of its name arrives in the vault (an older
// FaNotes on another device still writes one, the sync brings it). The next stroke is saved into that file. 2026-12-24: it was
// written over it, and the strokes it held were in no file any more. Now every stroke of both is in the vault afterwards:
//   again    the same file comes again and again while the pen writes on: everything in one note, no copy, nothing gone from the page
//   other    a loose file with another text: kept as one visible copy, however often it comes
//   taken    the importer takes the loose file in while the note stays open, and the pen writes on
//   rename   the note is renamed while it is open, then the file comes under the new name
//   text     a loose `.md` comes while the note is typed in: neither text is gone
//   pdf      the same for the ink on a PDF
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
// Run: node scripts/check-ink-loose-arrival-electron.mjs   (LOOSE_ARRIVAL_CASES=again,pdf for some of them)
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { convertFixtureVault } from './lib/fanote-fixture.mjs'

const require = createRequire(import.meta.url)
const inXvfb = Boolean(process.env.DISPLAY)
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !inXvfb && !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`ink loose arrival electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink loose arrival electron: skipped (no playwright-core)'); process.exit(77) }
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1500, previewIdleMs: 600_000 })

const reporter = createReporter()
const AT = '2026-12-01T10:00:00.000Z'
const LATER = '2026-12-02T10:00:00.000Z'
const OWN = '#1d3557'
const THEIRS = '#16a34a'
const COUNT = 40
const line = (color, x, y, length = 30) => ({ color, baseWidth: 3, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length }, (_, k) => ({ x: (x + k * 3) / 900, y: (y + Math.sin(k / 4) * 2) / 1273, t: k * 8, pressure: 0.5 })) })
const own = Array.from({ length: COUNT }, (_, k) => line(OWN, 60 + (k % 5) * 160, 500 + Math.floor(k / 5) * 40))
const theirs = [line(THEIRS, 100, 1000, 21), line(THEIRS, 400, 1050, 22)]
const famdText = (body, strokes, at) => serializeFamd(body, { ...emptyFamdPayload(at), ink: { schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: at, strokes } }, 'v1')
const TEXT = '# Heft\n\nEigener Text.\n\n<!-- fanotes-ink:heft -->\n'

/** Every note a person can see in the vault: `{ name, text, own, drawn, theirs }`. */
const notesOf = async (vault) => {
  const notes = []
  for (const name of fs.readdirSync(vault).filter((file) => !file.startsWith('.')).sort()) {
    const file = path.join(vault, name)
    let [text, famd] = ['', null]
    if (name.endsWith('.fanote')) {
      const entries = await (await store.readFanoteFile(file)).archive.readAll()
      text = Buffer.from(entries.get('note.md') ?? '').toString('utf8')
      famd = entries.has('note.famd') ? Buffer.from(entries.get('note.famd')).toString('utf8') : null
    } else if (name.endsWith('.famd')) famd = fs.readFileSync(file, 'utf8')
    else if (name.endsWith('.md')) text = fs.readFileSync(file, 'utf8')
    const strokes = famd ? parseFamd(famd).payload?.ink?.strokes ?? [] : []
    const old = strokes.filter((item) => item.color === OWN && item.points.length === 30).length
    const green = new Set(strokes.filter((item) => item.color === THEIRS).map((item) => item.points.length)).size
    notes.push({ name, text, own: old, theirs: green, drawn: strokes.length - old - strokes.filter((item) => item.color === THEIRS).length, twice: strokes.filter((item) => item.color === THEIRS).length - green })
  }
  return notes
}
const say = (notes) => notes.filter(({ name }) => !name.startsWith('Start')).map((note) => `${note.name} ${note.own}+${note.drawn}, theirs ${note.theirs}${note.twice ? ` TWICE ${note.twice}` : ''}`).join('; ')

const session = async (name, { pdf = false } = {}) => {
  const profile = createProfile(`loose-${name}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: true, shapeSnapSensitivity: 0, beautifyHandwriting: false })
  const at = (file) => path.join(profile.vault, file)
  if (pdf) fs.writeFileSync(at('Heft.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
  else fs.writeFileSync(at('Heft.md'), TEXT)
  fs.writeFileSync(at('Heft.famd'), famdText(pdf ? '' : TEXT, own, AT))
  fs.writeFileSync(at('Start.md'), '# Start\n')
  await convertFixtureVault(profile.vault)
  const self = { profile, at, drawn: 0 }
  self.start = async () => {
    self.app = launch(profile)
    Object.assign(self, await connect(self.app))
    await dismissNotices(self.page)
    await self.page.evaluate(() => { document.hasFocus = () => true; window.__beautifyTest = true })
  }
  self.pen = async (page = self.page) => {
    await sleep(800)
    if (!await page.locator('.unified-note-view.is-inking, .pdf-note-view.is-inking').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await until(() => page.evaluate((count) => (window.__beautifyStrokes?.() ?? []).length >= count, COUNT), 'the handwriting on the board', 25_000)
    await sleep(500)
  }
  self.draw = async (page = self.page) => {
    const before = await page.evaluate(() => window.__beautifyStrokes().length)
    const canvas = await page.locator('.unified-note-view').first().boundingBox()
    const [x, y] = [canvas.x + 260 + (self.drawn % 6) * 60, canvas.y + 90 + (self.drawn % 4) * 22]
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let k = 1; k <= 10; k += 1) await page.mouse.move(x + k * 4, y + (k % 3))
    await page.mouse.up()
    self.drawn += 1
    await until(() => page.evaluate((count) => window.__beautifyStrokes().length > count, before), 'the stroke on the board')
  }
  self.arrive = (text, strokes = theirs, file = 'Heft.famd') => {
    fs.writeFileSync(at(file), famdText(text, strokes, LATER))
    const when = new Date(Date.now() - 3_600_000)
    fs.utimesSync(at(file), when, when)
  }
  self.end = async () => { await quit(self.app, self.page); await stop(self.app, self.browser); self.app = null }
  /** After the note was left, the app was started once more and the importer had its time. */
  self.settled = async (ready) => {
    await openFile(self.page, 'Start')
    await sleep(3000)
    await self.end()
    await sleep(16_000)
    await self.start()
    await until(async () => ready(await notesOf(profile.vault)), 'the importer', 60_000, 1000).catch(() => {})
    await sleep(1500)
    return notesOf(profile.vault)
  }
  self.close = async () => { if (self.app) await stop(self.app, self.browser).catch(() => {}); profile.dispose() }
  return self
}
const noLoose = (notes) => notes.every(({ name }) => name.endsWith('.fanote'))
const all = (notes, drawn) => { const note = notes.find(({ name }) => name === 'Heft.fanote'); return Boolean(note && note.own === COUNT && note.drawn === drawn && note.theirs === theirs.length && !note.twice) }

const cases = {
  again: async (s) => {
    await openFile(s.page, 'Heft'); await s.pen()
    await s.draw()
    for (let round = 0; round < 5; round += 1) { s.arrive(TEXT); await sleep(400); await s.draw(); await sleep(3500) }
    const notes = await s.settled(noLoose)
    reporter.ok('again: every stroke of both in the one note', all(notes, s.drawn), `${s.drawn} drawn; ${say(notes)}`)
    reporter.ok('again: no copy', notes.length === 2, say(notes))
    await openFile(s.page, 'Heft'); await s.pen()
    const shown = await s.page.evaluate(() => window.__beautifyStrokes().length)
    reporter.ok('again: all of it on the page', shown === COUNT + s.drawn + theirs.length, `${shown}`)
  },
  other: async (s) => {
    await openFile(s.page, 'Heft'); await s.pen()
    await s.draw()
    for (let round = 0; round < 4; round += 1) { s.arrive('# Heft\n\nGanz anderer Text.\n'); await sleep(400); await s.draw(); await sleep(3500) }
    const notes = await s.settled(noLoose)
    const note = notes.find(({ name }) => name === 'Heft.fanote')
    reporter.ok('other: the note has all of its own strokes', note?.own === COUNT && note.drawn === s.drawn, `${s.drawn} drawn; ${say(notes)}`)
    const copies = notes.filter(({ name }) => /Konflikt/u.test(name))
    reporter.ok('other: the arrived strokes are in one visible copy', copies.length === 1 && copies[0].theirs === theirs.length, say(notes))
  },
  taken: async (s) => {
    await openFile(s.page, 'Heft'); await s.pen()
    s.arrive(TEXT)
    await until(() => !fs.existsSync(s.at('Heft.famd')), 'the importer beside the open note', 90_000, 500).catch(() => {})
    const taken = !fs.existsSync(s.at('Heft.famd'))
    await s.draw(); await sleep(2500); await s.draw(); await sleep(2500)
    const notes = await s.settled(noLoose)
    reporter.ok('taken: every stroke of both in the one note', taken && all(notes, s.drawn) && notes.length === 2, `imported beside the open note: ${taken}; ${s.drawn} drawn; ${say(notes)}`)
  },
  rename: async (s) => {
    await openFile(s.page, 'Heft'); await s.pen()
    await s.draw(); await sleep(2500)
    await s.page.evaluate(() => window.fanotes.renameEntry('Heft.md', 'Neu'))
    await sleep(2500)
    await openFile(s.page, 'Neu'); await s.pen()
    s.arrive(TEXT, theirs, 'Neu.famd'); await sleep(400)
    await s.draw(); await sleep(3500)
    const notes = (await s.settled(noLoose)).map((note) => ({ ...note, name: note.name.replace(/^Neu/u, 'Heft') }))
    reporter.ok('rename: every stroke of both in the renamed note', all(notes, s.drawn) && notes.length === 2, `${s.drawn} drawn; ${say(notes)}`)
  },
  text: async (s) => {
    await openFile(s.page, 'Heft')
    const editor = s.page.locator('.cm-content').first()
    await until(() => editor.count(), 'the editor')
    await editor.click(); await s.page.keyboard.press('Control+End'); await s.page.keyboard.type(' Hier getippt.')
    await sleep(300)
    fs.writeFileSync(s.at('Heft.md'), TEXT.replace('Eigener Text.', 'Eigener Text vom anderen Geraet.'))
    await s.page.keyboard.type(' Und weiter.'); await sleep(4000)
    const texts = (await s.settled(noLoose)).map(({ text }) => text).join('\n')
    reporter.ok('text: what was typed and what arrived are both in the vault', /Hier getippt\./u.test(texts) && /Und weiter\./u.test(texts) && /vom anderen Geraet/u.test(texts), JSON.stringify(texts.slice(0, 400)))
  },
  pdf: async (s) => {
    await openFile(s.page, 'Heft'); await s.pen()
    await s.draw(); await sleep(2500)
    s.arrive(''); await sleep(400)
    await s.draw(); await sleep(3500)
    const notes = await s.settled(noLoose)
    const sum = (key) => notes.reduce((most, note) => Math.max(most, note[key]), 0)
    reporter.ok('pdf: every stroke of both is in the vault', sum('own') === COUNT && sum('drawn') === s.drawn && sum('theirs') === theirs.length, `${s.drawn} drawn; ${say(notes)}`)
  },
}
const wanted = (process.env.LOOSE_ARRIVAL_CASES || Object.keys(cases).join(',')).split(',')
for (const name of wanted) {
  const s = await session(name, { pdf: name === 'pdf' })
  try { await s.start(); await cases[name](s) } catch (error) {
    reporter.ok(`${name}: ran to its end`, false, String(error?.stack ?? error).slice(0, 500))
    await s.page?.screenshot({ path: path.join(process.env.TMPDIR || '/tmp', `loose-arrival-${name}.png`) }).catch(() => {})
  } finally { await s.close() }
}
console.log(`ink loose arrival electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
