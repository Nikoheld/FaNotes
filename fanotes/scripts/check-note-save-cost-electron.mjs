// What a save and the opening of a note ask of the disk, counted and not timed: whose the handwriting of a name is
// (docs/FANOTE_FORMAT.md 11.6) must not make every note slower, the more the bigger its folder is. The real app counts the listings
// of the folder and the reads of loose handwriting in each call to its main process (FANOTES_TEST_COUNT, electron-test-stub.cjs).
// COST_FILES=<number> puts that many notes into the folder and prints how long a save takes as well.
// COST_REPORT=1 only prints the counts, COST_APP=<fanotes folder of another version, built>: of that app.
// Real Electron under Xvfb, temp profile, made-up files. Needs `vite build` (dist/), xvfb-run, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !electronBinary || !fs.existsSync(electronBinary) ? 'no Electron' : ''
if (skip) { console.log(`note-save-cost: skipped (${skip})`); process.exit(77) }
const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const profile = createProfile('save-cost-', { experimentalFanoteFormat: false, shapeSnapSensitivity: 0 })
const COUNTS = path.join(profile.temporary, 'counts.jsonl')
process.env.FANOTES_TEST_COUNT = COUNTS
fs.writeFileSync(COUNTS, '')
const at = (name) => path.join(profile.vault, name)
const AT = '2026-11-01T08:00:00.000Z'
const strokes = [0.2, 0.25].map((y) => ({ color: '#2457d6', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.2 + k * 0.008, y, t: k * 8, pressure: 0.5 })) }))
const textOf = (name) => `# ${name}\n\nDie Zelle hat einen Kern.\n`
const inkOf = (name, text, layout = false) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, id: `ink-${name}`, title: name, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes, ...(layout ? { pdfLayout: { column: 700, top: 24, gap: 18, border: 1 } } : {}) } })
fs.mkdirSync(at('Voll'))
for (let index = 0; index < (Number(process.env.COST_FILES) || 120); index += 1) fs.writeFileSync(at(`Voll/Fueller ${index}.md`), textOf(index))
const NOTES = { 'nur Text': 'Voll/Text.md', 'mit Handschrift': 'Voll/Tinte.md', 'neben einem PDF': 'Voll/Papier.md' }
fs.writeFileSync(at('Voll/Text.md'), textOf('Text'))
const own = `${textOf('Tinte')}\n<!-- fanotes-ink:ink-Tinte -->\n`
fs.writeFileSync(at('Voll/Tinte.md'), own); fs.writeFileSync(at('Voll/Tinte.famd'), inkOf('Tinte', own))
fs.writeFileSync(at('Voll/Papier.md'), textOf('Papier')); fs.writeFileSync(at('Voll/Papier.pdf'), makePdf(['[0 0 595 842]'])); fs.writeFileSync(at('Voll/Papier.famd'), inkOf('Papier', '', true))
const paper = fs.readFileSync(at('Voll/Papier.famd'))

const OTHER = process.env.COST_APP
const app = launch(profile, [], OTHER ? { command: [electronBinary, '-r', path.join(OTHER, 'scripts', 'electron-test-stub.cjs'), OTHER, '--remote-debugging-port=0', '--no-sandbox'] } : {})
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await sleep(1500)
  const counted = () => fs.readFileSync(COUNTS, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const during = async (run) => { const from = counted().length; await run(); return counted().slice(from) }
  const sum = (calls, key) => calls.reduce((all, call) => all + call[key], 0)
  const tell = (what, calls, limit) => {
    const [lists, inks] = [sum(calls, 'lists'), sum(calls, 'inks')]
    const each = calls.filter((call) => call.lists || call.inks).map((call) => `${call.call} ${call.lists}/${call.inks}`).join(', ')
    if (process.env.COST_REPORT) console.log(`${what}: ${lists} listings, ${inks} reads of ink; ${each}`)
    else ok(`${what}: each call lists the folder at most twice, all together at most ${limit[0]} listings and ${limit[1]} reads of ink`, calls.every((call) => call.lists <= 2) && lists <= limit[0] && inks <= limit[1], `${lists}, ${inks}; ${each}`)
  }
  const write = (file, text, guard) => page.evaluate(async ([name, body, more]) => { await window.fanotes.writeFile(name, body, more) }, [file, text, guard])
  // [listings, reads of ink]. A save: exactly what it needs (beta 8 read the ink as often). An opening asks from several places, not
  // always the same number of times: a little room, far below one listing for each question (27 and more).
  const LIMITS = { 'nur Text': { open: [12, 8], save: [2, 1] }, 'mit Handschrift': { open: [14, 20], save: [2, 11] }, 'neben einem PDF': { open: [14, 0], save: [2, 0] } }
  for (const [kind, file] of Object.entries(NOTES)) {
    await page.locator('.file-tree__entry-button[data-path="Voll"]').first().waitFor()
    if (!await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`).count()) await page.locator('.file-tree__entry-button[data-path="Voll"]').first().click()
    tell(`${kind}, opened`, await during(async () => {
      await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`).first().dblclick()
      await page.locator('.note-tab.active', { hasText: path.basename(file, '.md') }).first().waitFor({ timeout: 20_000 })
      await sleep(1500)
    }), LIMITS[kind].open)
    // The window has it open, so its own saves come as well: only the call is counted.
    const text = fs.readFileSync(at(file), 'utf8')
    for (let round = 1; round <= 2; round += 1) {
      const calls = await during(() => write(file, `${text}\nWort ${round}.\n`))
      tell(`${kind}, text saved (${round})`, calls.filter((call) => call.call === 'write-file').slice(0, 1), LIMITS[kind].save)
    }
    if (process.env.COST_FILES) {
      const times = []
      for (let round = 0; round < 15; round += 1) times.push(await page.evaluate(async ([name, body]) => { const from = performance.now(); await window.fanotes.writeFile(name, body); return performance.now() - from }, [file, `${text}\nWort 2.${round}\n`]))
      const reads = []
      for (let round = 0; round < 15; round += 1) reads.push(await page.evaluate(async (name) => { const from = performance.now(); await window.fanotes.readFamdInk(name); return performance.now() - from }, file))
      const middle = (list) => list.sort((a, b) => a - b)[7].toFixed(1)
      console.log(`${kind}, ${process.env.COST_FILES} files: a text save ${middle(times)} ms, reading the ink ${middle(reads)} ms`)
    }
    ok(`${kind}: the text is saved`, fs.readFileSync(at(file), 'utf8').includes('Wort 2.'))
  }
  ok('the handwriting is as it was: with its note, and with its PDF', parseFamd(fs.readFileSync(at('Voll/Tinte.famd'), 'utf8')).payload.ink.strokes.length === 2 && fs.readFileSync(at('Voll/Papier.famd')).equals(paper))
  await quit(app, page)
} catch (error) {
  ok('the check ran to its end', false, String(error?.stack ?? error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `note-save-cost: ${failed()} failed` : 'note-save-cost: ok')
process.exit(failed() ? 1 : 0)
