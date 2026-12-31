// An inserted note is taken out again (and brought back) in the real app: the ink of the page is then exactly what it was,
// with what was drawn meanwhile, and no conflict copy appears. The insertion writes the note's files itself while the open
// board holds the page from before; a late save of that board must not bring the old page back.
//   formats  md (`.md` + `.famd`), famd, fanote, pdf      pages  small, full (400 strokes)
//   key / button      Ctrl+Z, or "Rückgängig" in the message, right after the insertion or 4 s later (…-late)
//   draw-undo         a stroke right after Ctrl+Z, while the files are being written
//                     (a PDF note is opened again for it: the stroke is kept until then, and never goes to the note of the next tab)
//                     (it stands on the pixel where it was drawn, though the sheet gets lower meanwhile)
//   draw-waiting      (no PDF: its strokes wait too) Ctrl+Z twice, then a stroke: the second one waited, and must not take the stroke
//   erase, lasso      (small, no PDF) an eraser path, or a drag of the selected ink, right after Ctrl+Z does nothing at all
//   draw-quit         a stroke right after Ctrl+Z, then the app is closed at once: the stroke is in the file
//   draw-quit-late    (PDF) the same while the undo takes some seconds: closing the note writes the reading time as well
//   draw-insert       a stroke as soon as the insertion is on the page, then Ctrl+Z (which takes that stroke) and once more
//   write-on, write-redo  24 strokes in a row right after Ctrl+Z (or its redo), the processor four times slower
//                     (NOTE_INSERT_INK_CPU): each is in the file once, whole, and where the sheet was under it at the press
//   rest-undo, rest-redo  (no PDF) a line drawn right after Ctrl+Z (or its redo) and held until it is straight; the sheet changes
//                     its height under the resting pen; then lifted (small note), or pulled on first (full note)
//   tidy-redo         (no PDF) handwriting drawn on the new board of a redo and tidied there; the picture comes after that and
//                     changes the height of the sheet once more
//   library           (no PDF) the own strokes are only in the drawing library, as the app shows them: an insertion, its undo and
//                     redo and a second insertion keep them, and the note opened again too
//   library-outside, library-newer  (small, .fanote) the same for an archive without any copy of them, and with an older one inside
//   library-draw      (small, no PDF) a stroke drawn on such a note: the file of the note has all of it afterwards
//   nothing-left      (small) a note without own handwriting: a stroke on the insertion, both undone, a new stroke: the inserted
//                     ones do not come back, not in the open note and not in the note opened again
//   press-ready       (full, no PDF) one stroke while the new page still loads, which is kept, and the next in the very moment
//                     the page is ready, before the kept one is on it: both are there, whole and in their place
//   place, place-text (no PDF) every own stroke against its place before the insertion, after one and after four times
//                     Ctrl+Z and its redo; the inserted note has a placed picture, or only text and ink
//   place-drawn       the same with a stroke drawn on the inserted part, which stays when the message's button takes that out
//   place-recoloured, place-cut, place-erased, place-two, place-two-first, place-away, place-narrow, place-friend
//                     (no PDF) the insertion is undone and redone once, then: own strokes get another colour; are cut with the
//                     area eraser; are erased, the insertion is taken out and Ctrl+Z brings them back; a second insertion
//                     comes, and both go, last or first one first; the insertion is taken out while another note is open; the
//                     window gets narrower during the redo; a stroke of another device arrives during the redo (not .fanote).
//                     Afterwards every own stroke, and what is left of it, stands where it stood before the insertion
//   place-held-leave, place-held-shut, place-held-quit  (no PDF; -shut: full) the page of a redone insertion never stands still (a
//                     picture that does not come), and a stroke is drawn. Another note is chosen, or the tab closed: that happens, and
//                     nobody is told that the handwriting was not saved. FaNotes is quit: it closes without a question. Each time
//                     every stroke is in the file afterwards, and in its place
//   draw-slow-frames         (no PDF) the same as draw-quit on a machine whose frames come 300 ms late
//   draw-switch, draw-switch-tab  (PDF) a stroke while the note is closed and opened again, and another note is chosen at once, in
//                     the tree or by its tab: the stroke is in its own note, once, and nowhere else
//   away-folder, away-left, away-stays  (PDF) strokes in a row while the undo closes the note and opens it again, and that goes
//                     wrong: a new folder calls the opening off; the same, and another note is chosen at once; the note cannot
//                     be saved, so its tab stays. Every stroke is in its own note, once, as soon as that is open, and in no other
//   away-chosen       (PDF) the same, and the other note is read only after the step: until it shows, no stroke is in the note of the next tab
//                     (for these four: every stroke that began before the chosen note showed is owed, by its place; one made after it is nowhere)
//   away-append       (PDF) two pages are appended to the note, and strokes drawn while their "Rückgängig" closes and opens it:
//                     they are in it, on the page that is under them then, and the file of the note of the next tab is as before
//   away-both         (PDF) that "Rückgängig" is pressed twice, and the one of the inserted note while it runs: one after the other, both are undone
//   slow              the same as key, with ink writes that take 700 ms
//   slow-read         the same with a page that takes 2.5 s to come to the window: the old board is open that long
//   typing            keyboard mode, undo and redo in quick succession with typing in between, then the pen
//   redo-stroke       the insertion is taken back, a stroke drawn and undone: the redo brings the stroke, never the insertion
//   redo-older        (no PDF) the same with an older stroke that could still be redone when the insertion was taken back
//   redo-typed        (no PDF) the same with a typed word in place of the stroke, and an older one before it
//   half-draw, half-type, half-outside, half-keys, half-fail, half-fail-on, half-switch, half-quit  (.md, small) Ctrl+Z whose text is written and whose ink is held for
//                     4 s: the window shows nothing of the half-written step. Meanwhile a stroke is drawn; a word is typed; another
//                     program adds a line to the file; the redo is pressed, which then follows. Then the ink is written, or fails once, or fails for 3 s: text and ink agree in
//                     the window, in the files, opened again and after a new start, and nothing of what came meanwhile is lost. With a word
//                     typed and a stroke drawn the note is also left, or FaNotes quit, while the ink is still held
//   half-redo-slow, half-redo-hung  (.md, small) close during a redo whose ink takes longer than both close timers, or
//                     stays held until the user chooses to wait. A stroke made while closing must reach the file.
//   half-redo-text, half-redo-session (.md, small) while the redone page still loads, both panes and settings are saved before the step ends.
//                     Later typing survives both a normal close and an OS session ending in the middle of the wait.
//   boxes             (.md, small) a PDF with a text box goes in while the boxes come to the window 1.5 s late
// NOTE_INSERT_INK=md,pdf  NOTE_INSERT_INK_CASES=key,slow  NOTE_INSERT_INK_ROUNDS=2 narrow or repeat it.
// NOTE_INSERT_INK_PART=2/4 runs the second of four parts of the cases: desktop-flows.json has every part of every format (check-note-insert.mjs
// looks after that), as one run of all of them takes longer than a CI job may.
// Real Electron under Xvfb, temp profiles, made-up notes. Needs `vite build` (dist/), xvfb-run, playwright-core.
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFile as clickFile, quit, root, sleep, still, stop, until } from './lib/desktop-flow.mjs'
import { convertFixtureVault } from './lib/fanote-fixture.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim()
process.env.FANOTES_TEST_INK_WRITES = '1'
process.env.FANOTES_TEST_READ_DELAY = path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'note-insert-reads-')), 'delay')
const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok, failed, count } = createReporter()

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')
const AT = '2026-12-01T10:00:00.000Z'
const OWN = '#111827'
const PUT = '#c0392b'
const wave = (x, y, width, color, height = 1273) => ({ color, baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 30 }, (_u, k) => ({ x: (x + (width * k) / 29) / 900, y: (y + Math.sin(k / 3) * 2) / height, t: k * 8, pressure: 0.5 })) })
const inkOf = (strokes, height = 1273, paperStyle = 'lines') => ({ schemaVersion: 1, title: 'Handschrift', paperStyle, sourceWidth: 900, sourceHeight: height, createdAt: AT, updatedAt: AT, strokes })
/** `known`: each stroke is told by its pressure, whatever becomes of it. */
const own = (size, known = false) => Array.from({ length: size }, (_u, k) => { const stroke = wave(80 + (k % 5) * 150, 300 + Math.floor(k / 5) * 9, 120, OWN); return known ? { ...stroke, points: stroke.points.map((point) => ({ ...point, pressure: pressureOf(k) })) } : stroke })
const pressureOf = (k) => Math.round((0.2007 + k * 0.0015) * 1e4) / 1e4
const numberOf = ({ points }, size) => { const k = Math.round((points[0].pressure - 0.2007) / 0.0015); return k >= 0 && k < size && points.every(({ pressure }) => Math.abs(pressure - pressureOf(k)) < 3e-4) ? k : -1 }
const FRIEND = '#1d3557'
const SOURCE = `# Quelle\n\n${Array.from({ length: 24 }, (_u, k) => `Zeile ${k + 1} der Quelle.`).join('\n\n')}\n\n<!-- fanotes-worksheet:pic-1 -->\n<!-- fanotes-ink:quelle-ink -->\n`

const WORDS = SOURCE.replace('<!-- fanotes-worksheet:pic-1 -->\n', '').replace('Quelle', 'Worte').replace('quelle-ink', 'worte-ink')
const CASES = ['key', 'key-late', 'button', 'button-late', 'draw-undo', 'draw-insert', 'slow', 'slow-read', 'typing', 'boxes', 'draw-waiting', 'erase', 'lasso', 'draw-quit', 'write-on', 'write-redo', 'rest-undo', 'rest-redo', 'tidy-redo', 'press-ready', 'place', 'place-text', 'place-drawn', 'place-recoloured', 'place-cut', 'place-erased', 'place-two', 'place-two-first', 'place-away', 'place-narrow', 'place-friend', 'place-held-leave', 'place-held-quit', 'place-held-shut', 'draw-slow-frames', 'draw-switch', 'draw-switch-tab', 'away-folder', 'away-left', 'away-chosen', 'away-stays', 'away-append', 'away-both', 'library', 'library-outside', 'library-newer', 'library-draw', 'nothing-left', 'redo-stroke', 'redo-older', 'redo-typed', 'draw-quit-late', 'half-draw', 'half-type', 'half-outside', 'half-keys', 'half-fail', 'half-fail-on', 'half-switch', 'half-quit', 'half-redo-slow', 'half-redo-hung', 'half-redo-text', 'half-redo-session']
const CHANGED = CASES.slice(CASES.indexOf('place-recoloured'), CASES.indexOf('draw-slow-frames'))
const pick = (value, all) => (value ? value.split(',').filter((name) => all.includes(name)) : all)
const [part, parts] = (process.env.NOTE_INSERT_INK_PART || '1/1').split('/').map(Number)
if (!(part >= 1 && part <= parts)) throw new Error('NOTE_INSERT_INK_PART is k/n')
const cases = pick(process.env.NOTE_INSERT_INK_CASES, CASES).filter((_name, index) => index % parts === part - 1)
const rounds = Number(process.env.NOTE_INSERT_INK_ROUNDS) || 1
const slower = Number(process.env.NOTE_INSERT_INK_CPU) || 4

const run = async (format, size) => {
  const label = `${format} ${size > 100 ? 'full' : 'small'}`
  const profile = createProfile(`note-insert-ink-${format}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote' })
  const names = Array.from({ length: rounds }, (_u, round) => cases.filter((name) => ((!name.startsWith('draw-switch') && !name.startsWith('away-') && name !== 'draw-quit-late') || format === 'pdf') && (!(name === 'boxes' || name.startsWith('half-')) || (format === 'md' && size < 100)) && (!['erase', 'lasso'].includes(name) || (format !== 'pdf' && size < 100)) && !(['draw-waiting', 'draw-slow-frames', 'rest-undo', 'rest-redo', 'tidy-redo', 'redo-older', 'redo-typed'].includes(name) || name.startsWith('place') ? format === 'pdf' : false) && !(name === 'place-friend' && format === 'fanote') && (!['press-ready', 'place-held-shut'].includes(name) || size > 100) && !(name.startsWith('library') && (format === 'pdf' || (name !== 'library' && size > 100) || (['library-outside', 'library-newer'].includes(name) && format !== 'fanote'))) && !(name === 'nothing-left' && size > 100)).map((name) => ({ name, note: `Ziel ${name} ${round + 1}` }))).flat()
  const at = (name) => path.join(profile.vault, name)
  const write = (name, body, strokes, prose, textFields = []) => {
    if (prose) fs.writeFileSync(at(`${name}.md`), body)
    fs.writeFileSync(at(`${name}.famd`), serializeFamd(body, { ...emptyFamdPayload(AT), ...(format === 'pdf' && name !== 'Quelle' ? { pdfFrame: 2 } : {}), textFields, ...(name === 'Quelle' ? { worksheets: ['pic-1'] } : {}), ink: strokes.length ? inkOf(strokes) : null }, 'v1'))
  }
  write('Quelle', SOURCE, [wave(75, 178, 250, PUT), wave(75, 500, 160, PUT)], format !== 'famd')
  write('Worte', WORDS, [wave(75, 178, 250, PUT), wave(75, 500, 160, PUT)], format !== 'famd')
  fs.mkdirSync(at('.fanotes/worksheets'), { recursive: true })
  fs.writeFileSync(at('.fanotes/worksheets/pic-1.png'), PNG)
  fs.writeFileSync(at('.fanotes/worksheets/pic-1.json'), JSON.stringify({ schemaVersion: 1, id: 'pic-1', title: 'Bild', kind: 'image', mimeType: 'image/png', sourceRelativePath: '.fanotes/worksheets/pic-1.png', dataRelativePath: '.fanotes/worksheets/pic-1.json', createdAt: AT, updatedAt: AT, textBoxes: [], highlights: [], placement: { x: 0.6, y: 0.35, width: 0.2 }, aspect: 1 }))
  fs.writeFileSync(at('Start.md'), '# Start\n')
  fs.writeFileSync(at('Blatt.pdf'), makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Blatt'))
  if (names.some(({ name }) => name === 'boxes')) fs.writeFileSync(at('Blatt.famd'), serializeFamd('', { ...emptyFamdPayload(AT), pdfFrame: 2, textFields: [{ id: 'tf-2', page: 2, x: 0.25, y: 0.4, width: 0.4, text: 'Auf Blatt zwei', fontSize: 16, updatedAt: 1760000000000 }] }, 'v1'))
  for (const { note } of names) {
    if (format === 'pdf') { fs.writeFileSync(at(`${note}.pdf`), makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Skript')); write(note, '', []) } else write(note, '# Ziel\n\nEigener Text.\n\n<!-- fanotes-ink:'.concat(note.replace(/ /gu, '-').toLowerCase(), ' -->\n'), own(size, CHANGED.some((name) => note.startsWith(`Ziel ${name} `))), format === 'md')
  }
  const recordFile = (note) => at(`.fanotes/assets/${note.replace(/ /gu, '-').toLowerCase()}.json`)
  for (const { name, note } of names) {
    const body = `# Ziel\n\nEigener Text.\n${name.startsWith('library') || name === 'nothing-left' ? `\n<!-- fanotes-ink:${note.replace(/ /gu, '-').toLowerCase()} -->\n` : ''}`
    if (name.startsWith('library')) {
      fs.mkdirSync(path.dirname(recordFile(note)), { recursive: true })
      if (name !== 'library-outside') fs.writeFileSync(recordFile(note), JSON.stringify(inkOf(name === 'library-newer' ? own(size).slice(0, 1) : own(size))))
      write(note, body, [], format === 'md')
      if (format === 'md') fs.rmSync(at(`${note}.famd`))
    } else if (name === 'nothing-left' && format !== 'pdf') write(note, body, [], format === 'md')
  }
  if (format === 'fanote') await convertFixtureVault(profile.vault)
  for (const { name, note } of names) if (['library-outside', 'library-newer'].includes(name)) fs.writeFileSync(recordFile(note), JSON.stringify(inkOf(own(size))))
  const file = (note) => at(`${note}.${format === 'fanote' ? 'fanote' : 'famd'}`)
  const inkFile = async (note) => {
    if (!fs.existsSync(file(note))) return null
    const text = format === 'fanote' ? Buffer.from(await (await store.readFanoteFile(file(note))).archive.read('note.famd').catch(() => '')).toString('utf8') : fs.readFileSync(file(note), 'utf8')
    return parseFamd(text).payload?.ink ?? null
  }
  /**
   * A `.fanote` follows some seconds after the last change of its note: until then the file in the vault is the note from before.
   * The app is at rest when everything it was told is in its working copy, packed. Null: no working copy is open.
   */
  const workOf = (note) => {
    const base = path.join(profile.userData, 'fanote-work')
    const records = fs.existsSync(base) ? vaultFiles(base, { hidden: true }).filter((entry) => path.basename(entry) === 'session.json') : []
    for (const entry of records) {
      const record = JSON.parse(fs.readFileSync(path.join(base, entry), 'utf8'))
      if (path.basename(record.archivePath) === `${note}.fanote`) return { dirty: record.dirty, ink: parseFamd(fs.readFileSync(path.join(base, path.dirname(entry), 'entries', 'note.famd'), 'utf8')).payload?.ink?.strokes ?? [] }
    }
    return null
  }
  const strokes = async (note) => (await inkFile(note))?.strokes ?? []
  const inserted = async (note) => (await strokes(note).catch(() => [])).filter(({ color }) => color === PUT).length
  /** own/inserted/drawn */
  const tallyOf = (list) => { const n = (color) => list.filter((stroke) => stroke.color === color).length; return `${n(OWN)}/${n(PUT)}/${list.length - n(OWN) - n(PUT)}` }
  const tally = async (note) => tallyOf(await strokes(note))
  /** Everything the app wrote of the note says `want`: its working copy, with nothing left to pack, and the file. */
  const rests = async (note, want) => {
    if (format === 'fanote') {
      try { const work = workOf(note); if (work && (work.dirty || tallyOf(work.ink) !== want)) return false } catch { return false }
    }
    return await tally(note).catch(() => '') === want
  }
  /**
   * The file has the strokes `want`. A `.fanote` is packed 4 s after the last change of its note, however fast the app was: a
   * wait of 15 s was too short on a slow machine. With what the app knew of its steps when the file never came.
   */
  const untilTally = (note, want, what) => until(async () => await tally(note).catch(() => '') === want, what, 40_000).catch(async (error) => {
    throw new Error(`${error.message}; want ${want}, file ${await tally(note).catch(() => '?')}; ${JSON.stringify(await page.evaluate(() => window.__noteInsertTrace?.slice(-4)).catch(() => null))}`)
  })
  const copies = () => fs.readdirSync(profile.vault).filter((name) => /Konflikt|conflict/iu.test(name))
  // How many writes the app let wait or fail (lib/slow-ink-writes.cjs), and how many there were when the first of a case was ordered.
  const obeyed = () => ['ink-held.log', 'ink-failed.log'].flatMap((log) => { try { return fs.readFileSync(path.join(profile.configHome, log), 'utf8').split('\n').filter(Boolean) } catch { return [] } }).length
  let ordered = null
  const inkWrites = (order) => { if (order?.delay || order?.fail) ordered ??= obeyed(); const target = path.join(profile.configHome, 'ink-writes.json'); if (order) { fs.writeFileSync(`${target}.new`, JSON.stringify(order)); fs.renameSync(`${target}.new`, target) } else fs.rmSync(target, { force: true }) }

  const calls = path.join(profile.configHome, 'ink-calls.log')
  let writeOns = 0
  let app = null
  let browser = null
  let page = null
  /**
   * The step whose strokes are in the file is over: for 400 ms the app reads and writes no ink, and the sheet and its text stay as
   * they are. At most `most` ms, the fixed wait this was before. Not for what must stay as it is: there the full time has to pass.
   */
  const atRest = (most) => still(async () => JSON.stringify([fs.existsSync(calls) ? fs.statSync(calls).size : 0, await page.evaluate(() => [window.__noteInsertTrace?.length, window.__inkExternalTrace?.length, document.querySelector('.unified-paper')?.getBoundingClientRect().height, document.querySelector('.unified-paper .cm-content')?.textContent.length, document.querySelectorAll('[class*="toast"]').length])]), 400, most)
  const start = async () => {
    app = launch(profile);
    ({ browser, page } = await connect(app))
    await dismissNotices(page)
    await page.evaluate(() => { document.hasFocus = () => true; window.__inkExternalTrace = []; window.__noteInsertTrace = []; window.__presses = 0; document.addEventListener('pointerdown', (event) => { if (event.target.closest?.('.lw-canvas-surface')) window.__presses += 1 }, true)
      // Every press that reaches the window, before the app sees it: the note on the screen then, and in the next frame.
      const shown = () => document.querySelector('.note-tab.active')?.getAttribute('title') ?? ''
      window.__pressed = []
      window.addEventListener('pointerdown', () => { const press = { at: shown(), frame: null }; window.__pressed.push(press); requestAnimationFrame(() => { press.frame = shown() }) }, true)
    })
  }
  try {
    await start()
    const openFile = async (name) => {
      await clickFile(page, name)
      await until(() => page.locator('.note-tab.active').evaluateAll((tabs, wanted) => tabs.some((tab) => (tab.getAttribute('title') ?? '').replace(/\.[a-z]+$/u, '') === wanted), name), `${name} is the open note`, 20_000)
      if (format === 'pdf' && name !== 'Start') await until(() => page.locator('.pdf-note-page').count(), `${name} shows its pages`, 30_000)
      // The sheet of a note keeps its full time: what opening it writes would come then.
      await (name === 'Start' ? atRest(900) : sleep(900))
    }
    const pen = async () => {
      await page.locator('button[aria-label="Stift"]').first().click()
      await until(() => page.locator('.unified-note-view.is-inking').count(), 'pen mode')
      const pencil = page.locator('[data-ink-tool="write"]').first()
      if (await pencil.count() && await pencil.getAttribute('aria-pressed') !== 'true') await pencil.click()
      await sleep(500)
    }
    const tool = async (label) => { await page.locator(`button[aria-label="${label}"]`).first().click(); await sleep(350) }
    const sheet = () => page.locator('.unified-paper').first().evaluate((node) => { const { left, top, width, height } = node.getBoundingClientRect(); return { left, top, width, height } })
    const drag = async (points) => {
      await page.mouse.move(...points[0]); await page.mouse.down()
      for (const point of points.slice(1)) await page.mouse.move(...point)
      await page.mouse.up()
    }
    /** The last press did not reach the pen layer (a PDF note being opened again): it is drawn there afterwards. */
    let heldOff = false
    /** A short line where the pen layer is what the mouse meets. */
    const draw = async () => {
      const box = await page.locator('.unified-note-view').first().boundingBox()
      const [x, y] = [Math.round(box.x + box.width / 2 - 100), Math.round(box.y + 150)]
      await until(() => page.evaluate(([left, top]) => Boolean(document.elementFromPoint(left, top)?.closest('.lw-canvas-surface')), [x, y]), 'the pen layer', 8000, 20)
      const { left, top } = await sheet()
      const presses = await page.evaluate(() => window.__presses)
      await drag(Array.from({ length: 11 }, (_u, step) => [x + step * 7, y + step]))
      heldOff = await page.evaluate(() => window.__presses) === presses
      // A PDF note opened again scrolls to its page: a stroke drawn while it does has no one place to compare with.
      return format === 'pdf' && (heldOff || Math.abs((await sheet().catch(() => ({}))).top - top) > 1) ? null : [x - left, y - top]
    }
    /** Where the drawn stroke of the file stands on the sheet, against where it was drawn. */
    const place = async (note, drawnAt) => {
      if (!drawnAt) return
      const [x, y] = drawnAt
      const ink = await inkFile(note)
      const stroke = ink?.strokes.find(({ color }) => color !== OWN && color !== PUT)
      // A PDF note stores its ink at the width of the pages, not of the sheet.
      const scale = format === 'pdf' ? (await sheet()).width / ink.sourceWidth : 1
      // Every other page is drawn as a share of its sheet, which can be lower than the stored page.
      const down = format === 'pdf' ? scale : (await sheet()).height / ink.sourceHeight
      const now = stroke && [(stroke.points[0].x * ink.sourceWidth - (ink.sourceOriginX ?? 0)) * scale, (stroke.points[0].y * ink.sourceHeight - (ink.sourceOriginY ?? 0)) * down]
      // Drawn on an inserted PDF page that is gone: it stands at the end of what is left.
      const end = await page.locator('.pdf-note-page').last().evaluate((node, top) => node.getBoundingClientRect().bottom - top, (await sheet()).top).catch(() => Infinity)
      const right = Boolean(now) && Math.abs(now[0] - x) <= 1 && (format === 'pdf' && y > end - 12 ? now[1] <= y && now[1] >= end - 40 : Math.abs(now[1] - y) <= 1)
      ok(`${label}, ${note.slice(5)}: the stroke stands where it was drawn`, right, `drawn ${x.toFixed(1)},${y.toFixed(1)}; now ${now?.map((value) => value.toFixed(1))}; last page ends at ${end}`)
    }
    const insert = async (what = 'quelle') => {
      await page.locator('.menu-trigger[aria-label="Weitere Notizaktionen"]').first().click()
      await page.locator('.editor-more-menu button', { hasText: 'Notiz einfügen' }).click({ timeout: 10_000 })
      await page.locator('.insert-note-dialog input[type="search"]').fill(what)
      await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
      await until(() => page.locator('.insert-note-dialog').count().then((n) => n === 0), 'the dialog closes', 40_000, 20)
    }
    const undoByButton = () => page.locator('.toast button:has-text("Rückgängig"), [class*="toast"] button:has-text("Rückgängig")').last().click({ timeout: 10_000 })
    const history = (key) => page.keyboard.press(key)
    const mine = format === 'pdf' ? 0 : size
    const untilPut = (note, want, what) => until(async () => await inserted(note) === want, what, 40_000, 60)
    /** "Rückgängig" of the last insertion, also when its message is long gone. */
    const keepButton = () => page.evaluate(() => { const button = [...document.querySelectorAll('[class*="toast"] button')].filter((node) => node.textContent.includes('Rückgängig')).at(-1); return (window.__takeOut ??= []).push(button[Object.keys(button).find((key) => key.startsWith('__reactProps'))].onClick) - 1 })
    const pressKept = (k) => page.evaluate((index) => { void window.__takeOut[index]({ stopPropagation() {}, preventDefault() {} }) }, k)
    /** Own strokes are changed, more is put in, or the note is not even open between the insertion and its undo. */
    const changed = async ({ name, note, say, before }) => {
      if (name.startsWith('place-held')) {
        const see = async () => {
          const ink = await inkFile(note)
          const { height } = await sheet()
          return { off: Math.max(...ink.strokes.map((stroke) => [numberOf(stroke, size), stroke]).filter(([k]) => k >= 0).map(([k, stroke]) => Math.abs(stroke.points[0].y * height - before.at[k][0][1]))), page: ink.sourceHeight, sheet: height, tally: tallyOf(ink.strokes) }
        }
        const unsaved = () => page.locator('[class*="toast"]', { hasText: 'gespeichert werden' }).count()
        const free = () => page.evaluate(() => { window.__hold?.disconnect(); document.querySelectorAll('[data-held]').forEach((node) => node.remove()) })
        await untilPut(note, 2, 'inserted'); await atRest(1500)
        await history('Control+z'); await untilPut(note, 0, 'undone'); await atRest(1500)
        // As long as this is on the sheet the app takes a picture of it as still to come.
        await page.evaluate(() => {
          const put = () => { const paper = document.querySelector('.unified-paper'); if (paper && !paper.querySelector(':scope > [data-held]')) paper.append(Object.assign(document.createElement('i'), { className: 'worksheet-skeleton', hidden: true })); paper?.querySelector(':scope > .worksheet-skeleton[hidden]')?.setAttribute('data-held', '') }
          put(); window.__hold = new MutationObserver(put); window.__hold.observe(document.body, { childList: true, subtree: true })
        })
        await history('Control+Shift+Z'); await untilPut(note, 2, 'redone'); await sleep(1500)
        const at = await draw()
        const from = Date.now()
        if (name === 'place-held-quit') {
          await quit(app, page); await stop(app, browser)
          const took = Date.now() - from
          const there = await until(() => rests(note, `${size}/2/1`), 'the stroke', 8000).then(() => true, () => false)
          ok(say(`quit while the page is still laid out: it closes by itself, with the stroke in the file (${took} ms)`), there && took < 20_000, await tally(note))
          await start()
        } else {
          if (name === 'place-held-shut') await page.keyboard.press('Control+w'); else await clickFile(page, 'Start')
          const gone = () => page.evaluate((title) => !(document.querySelector('.note-tab.active')?.getAttribute('title') ?? '').startsWith(title), note)
          await until(async () => await gone() || await unsaved(), 'an answer', 20_000)
          ok(say(`the note is left while its page is still laid out (${Date.now() - from} ms)`), await gone() && !await unsaved(), `left ${await gone()}, told that it is not saved ${await unsaved()}`)
          await sleep(1000)
        }
        await free()
        await openFile(note); await pen()
        await until(async () => await rests(note, `${size}/2/1`), 'every stroke', 20_000).catch(() => {})
        await sleep(1500)
        const now = await see()
        ok(say('every stroke is in the file once, and there is no conflict copy'), now.tally === `${size}/2/1` && !copies().some((entry) => entry.startsWith(note)), `${now.tally}; ${copies()}`)
        ok(say('the own strokes are shown where they were'), now.off < 1.2, `off ${now.off.toFixed(1)}; page ${now.page}, sheet ${now.sheet}`)
        await place(note, at)
        return
      }
      const first = await keepButton()
      await untilPut(note, 2, 'inserted'); await atRest(1500)
      await history('Control+z'); await untilPut(note, 0, 'undone'); await atRest(1500)
      const cdp = await page.context().newCDPSession(page)
      if (name === 'place-friend') inkWrites({ read: 2500 })
      await history('Control+Shift+Z')
      if (name === 'place-narrow') { await sleep(60); const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })); await cdp.send('Emulation.setDeviceMetricsOverride', { width: Math.round(width * 0.62), height, deviceScaleFactor: 0, mobile: false }) }
      await untilPut(note, 2, 'redone')
      let friend = null
      const friendAt = async () => { const ink = await inkFile(note); const stroke = ink.strokes.find(({ color }) => color === FRIEND); return stroke ? stroke.points[0].y * ink.sourceHeight : NaN }
      if (name === 'place-friend') {
        // Between the write of the redo and the moment its page is measured on the sheet.
        await sleep(300)
        const { markdown, payload } = parseFamd(fs.readFileSync(file(note), 'utf8'))
        payload.ink.strokes.push(wave(500, 900, 100, FRIEND, payload.ink.sourceHeight))
        fs.writeFileSync(at('.friend.tmp'), serializeFamd(markdown, { ...payload, updatedAt: new Date().toISOString() }, 'v1')); fs.renameSync(at('.friend.tmp'), file(note))
        friend = await friendAt()
        await sleep(5000); inkWrites(null)
        ok(say('the stroke of the other device stays where it was drawn there'), Math.abs(await friendAt() - friend) < 0.5, `${friend} -> ${await friendAt()}`)
      }
      await sleep(1800)
      const page0 = await inkFile(note)
      const shown = (await sheet()).height
      // The insertion comes below the own ink, which does not move on the screen.
      const moved = Math.max(...page0.strokes.map((stroke) => [numberOf(stroke, size), stroke]).filter(([k]) => k >= 0).map(([k, stroke]) => Math.abs(stroke.points[0].y * shown - before.at[k][0][1])))
      if (name !== 'place-narrow') ok(say('redone, the own ink is shown where it was'), moved < 1.2, `most off ${moved.toFixed(1)}; page ${page0.sourceHeight}, sheet ${shown}`)
      const [left, top, long] = await (async () => { const box = await sheet(); const stroke = page0.strokes.find((item) => numberOf(item, size) === 0); return [box.left + stroke.points[0].x * page0.sourceWidth, box.top + stroke.points[0].y * box.height, (stroke.points.at(-1).x - stroke.points[0].x) * page0.sourceWidth] })()
      const rubber = async (label) => { await tool('Radierer'); const mode = page.locator('.lw-eraser-modes button', { hasText: label }).first(); if (!await mode.isVisible().catch(() => false)) await tool('Radierer'); await mode.click({ timeout: 5000 }); await sleep(300); await drag(Array.from({ length: 7 }, (_u, k) => [left + long / 2, top - 3 + k])); await sleep(1500) }
      const count = async () => (await strokes(note)).filter((stroke) => numberOf(stroke, size) >= 0).length
      if (name === 'place-recoloured') {
        const colours = page.locator('.lw-colors button[aria-label^="Farbe"]')
        for (let k = 0; k < await colours.count(); k += 1) if (await colours.nth(k).isVisible() && !/111827|000000/u.test(await colours.nth(k).getAttribute('aria-label'))) { await colours.nth(k).click(); break }
        await tool('Lasso')
        await drag([[left - 14, top - 12], [left + long / 2, top - 13], [left + long + 10, top - 12], [left + long + 10, top + 6], [left + long / 2, top + 6], [left - 14, top + 6], [left - 14, top - 12]])
        await until(() => page.locator('.lw-selection-actions').count(), 'the strokes are selected', 5000)
        await page.locator('.lw-selection-actions button[aria-label="Färben"]').click(); await page.keyboard.press('Escape')
        await until(async () => (await strokes(note)).some((stroke) => numberOf(stroke, size) >= 0 && stroke.color !== OWN), 'the new colour is in the file', 20_000)
      }
      if (name === 'place-cut') { await rubber('Bereichsradierer'); await until(async () => await count() > size, 'cut in two', 20_000) }
      if (name === 'place-erased') { await rubber('Linienradierer'); await until(async () => await count() < size, 'erased', 20_000) }
      let second = -1
      if (name.startsWith('place-two')) { await sleep(500); await insert(); await until(() => page.locator('[class*="toast"] button:has-text("Rückgängig")').count(), 'the message'); second = await keepButton(); await untilPut(note, 4, 'inserted twice'); await sleep(2000) }
      if (name === 'place-away') { await openFile('Start'); await pressKept(first); await untilPut(note, 0, 'undone'); await sleep(500); await openFile(note); await sleep(1500) }
      else if (name === 'place-two-first') { await pressKept(first); await untilPut(note, 2, 'the first is out'); await sleep(2000); await pressKept(second) }
      else if (name === 'place-two') { await history('Control+z'); await untilPut(note, 2, 'the second is out'); await sleep(2000); await history('Control+z') }
      else await pressKept(first)
      await untilPut(note, 0, 'undone'); await sleep(3000)
      if (name === 'place-erased') { await pen(); await history('Control+z'); await until(async () => await count() === size, 'the erased strokes are back', 20_000); await sleep(1500) }
      if (name === 'place-narrow') { await cdp.send('Emulation.clearDeviceMetricsOverride'); await sleep(2500) }
      const stand = async (what) => {
        const ink = await inkFile(note)
        const seen = new Set()
        let off = 0
        for (const stroke of ink.strokes) {
          const k = numberOf(stroke, size)
          if (k < 0) continue
          seen.add(k)
          for (const point of stroke.points) {
            const [x, y] = [point.x * ink.sourceWidth - (ink.sourceOriginX ?? 0), point.y * ink.sourceHeight - (ink.sourceOriginY ?? 0)]
            const line = before.at[k]
            const next = Math.max(1, line.findIndex(([right]) => right >= x - 0.01))
            const [[x0, y0], [x1, y1]] = [line[next - 1], line[next]]
            off = Math.max(off, Math.abs(y - y0 - (y1 - y0) * (x - x0) / (x1 - x0)), line[0][0] - x, x - line.at(-1)[0])
          }
        }
        const high = (await sheet()).height
        ok(say(`${what}, every own stroke stands where it stood before the insertion`), seen.size === size && off < 0.5 && !copies().some((entry) => entry.startsWith(note)), `${seen.size} of ${size} there; most off ${off.toFixed(1)}; ${copies()}`)
        ok(say(`${what}, page and sheet are as high as before`), Math.abs(ink.sourceHeight - before.page[1]) < 1 && Math.abs(high - before.shown) < 1.5, `page ${before.page[1]} -> ${ink.sourceHeight}, sheet ${before.shown} -> ${high}`)
      }
      await stand('undone')
      if (friend !== null) ok(say('the stroke of the other device is still there'), Number.isFinite(await friendAt()), '')
      await openFile('Start'); await openFile(note); await sleep(1500); await stand('opened again')
      if (name === 'place-away') { await pen(); await place(note, await (async () => { const at = await draw(); await until(async () => (await strokes(note)).length === size + 1, 'the stroke is saved', 20_000); return at })()) }
    }
    for (const { name, note } of names) {
      const say = (text) => `${label}, ${note.slice(5)}: ${text}`
      try {
        if (name === 'away-left' || name === 'away-chosen') {
          // Start is another tab than the next one, or none at all: then it is read when it is chosen. The next tab takes the pen as well.
          await openFile('Start')
          if (name === 'away-chosen') { await page.keyboard.press('Control+w'); await until(() => page.locator('.note-tab', { hasText: 'Start' }).count().then((n) => n === 0), 'the tab of Start is closed', 10_000) }
          await clickFile(page, 'Quelle'); await sleep(1500)
          // Closed and opened again its tab is the last one, whatever was open before: the tab of the PDF note comes right after it.
          await page.keyboard.press('Control+w'); await sleep(800); await clickFile(page, 'Quelle'); await sleep(1500); await pen()
        }
        await openFile(note); if (name !== 'typing') await pen()
        const seenLines = app.output().length
        fs.rmSync(calls, { force: true })
        await page.evaluate(() => { window.__inkExternalTrace.length = 0 })
        /** The file says this once the app is at rest, and still does after every late save. */
        const holds = async (what, want) => {
          const came = await until(() => rests(note, want), what, 40_000, 60).then(() => true, () => false)
          await sleep(2600)
          const [now, extra] = [await tally(note), copies().filter((entry) => entry.startsWith(note))]
          const good = ok(say(what), came && now === want && !extra.length, `want ${want}; file ${now}${extra.length ? `, ${extra}` : ''}`)
          if (!good) console.log(`     ${fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').join(' | ') : ''} ${JSON.stringify(await page.evaluate(() => window.__inkExternalTrace))} ${app.output().slice(seenLines).split('\n').filter((line) => /handwriting|insert/iu.test(line)).join(' | ').slice(0, 900)}`)
          return good
        }
        if (name === 'boxes') {
          inkWrites({ boxes: 1500 })
          await insert('blatt')
          const spot = () => page.evaluate(() => {
            const sheet = document.querySelectorAll('.worksheet-pdf-page')[1]?.getBoundingClientRect()
            const field = [...document.querySelectorAll('.note-text-field')].find((node) => node.textContent.includes('Auf Blatt zwei'))?.getBoundingClientRect()
            return sheet && field ? [(field.left - sheet.left) / sheet.width, (field.top - sheet.top) / sheet.height] : null
          })
          const right = (at) => Boolean(at) && Math.abs(at[0] - 0.25) < 0.004 && Math.abs(at[1] - 0.4) < 0.004
          const came = await until(async () => right(await spot()), 'the box on page 2', 20_000).then(() => true, () => false)
          await sleep(4000)
          ok(say('the text box stays on its spot of the PDF page'), came && right(await spot()), JSON.stringify(await spot()))
          continue
        }
        // The first own stroke on the sheet, in px from its corner.
        const { left, top, width, height } = await sheet()
        const target = [left + 80 / 900 * width, top + (await strokes(note))[0]?.points[0].y * height, 120 / 900 * width]
        /** Every own stroke in px from the corner of the sheet, and the size of the stored page. */
        const ownPlaces = async () => {
          const ink = await inkFile(note)
          return { page: [ink.sourceWidth, ink.sourceHeight], shown: (await sheet()).height, at: ink.strokes.filter(({ color }) => color === OWN).map(({ points }) => points.map((point) => [point.x * ink.sourceWidth - (ink.sourceOriginX ?? 0), point.y * ink.sourceHeight - (ink.sourceOriginY ?? 0)])) }
        }
        const placesBefore = name.startsWith('place') ? await ownPlaces() : null
        // As on a busy machine: Ctrl+Z comes before the first frame after the dialog.
        if (name === 'draw-slow-frames') await page.evaluate(() => { const frame = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (done) => setTimeout(() => frame(done), document.querySelector('.insert-note-dialog') ? 0 : 300) })
        if (name === 'library-draw') {
          await draw(); await holds('drawn: the own ink and the stroke are in the file of the note', `${size}/0/1`)
          await openFile('Start'); await openFile(note); await sleep(500)
          await holds('left and opened again it is the same', `${size}/0/1`)
          continue
        }
        await insert(name === 'place-text' ? 'worte' : 'quelle')
        if (CHANGED.includes(name)) {
          await changed({ name, note, say, before: placesBefore })
          await pen()
          continue
        }
        if (name.startsWith('place')) {
          // Not waiting for the file with a stroke: a `.fanote` is written later than the message with the button stays.
          if (name === 'place-drawn') await until(() => page.locator('[class*="toast"] button:has-text("Rückgängig")').count(), 'the message')
          else { await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1500) }
          const drawnAt = name === 'place-drawn' ? await draw() : null
          const put = drawnAt ? 1 : 0
          const same = async (what) => {
            const now = await ownPlaces()
            const off = now.at.map((points, k) => Math.max(...points.map(([x, y], n) => Math.hypot(x - placesBefore.at[k]?.[n]?.[0], y - placesBefore.at[k]?.[n]?.[1]))))
            const edge = ({ at }) => [at[0], at.at(-1)].map((points) => points?.[0][1].toFixed(1)).join(' / ')
            ok(say(`${what}, every own stroke stands where it stood before the insertion`), now.at.length === mine && off.every((value) => value < 0.5), `first / last ${edge(placesBefore)} -> ${edge(now)}; most off ${Math.max(...off).toFixed(1)}; page ${placesBefore.page} -> ${now.page}; sheet ${placesBefore.shown} -> ${now.shown}`)
            if (put) await place(note, drawnAt)
          }
          if (put) { await sleep(600); await undoByButton() } else await history('Control+z')
          await holds('undone', `${mine}/0/${put}`); await same('undone once')
          for (let step = 1; step < 4; step += 1) {
            await history('Control+Shift+Z'); await untilTally(note, `${mine}/2/${put}`, 'redone'); await atRest(1500)
            if (process.env.NOTE_INSERT_INK_TRACE) { const now = await ownPlaces(); console.log(`     redone ${step}: ${now.at[0][0][1].toFixed(1)} / ${now.at.at(-1)[0][1].toFixed(1)}; page ${now.page}; sheet ${now.shown}`) }
            await history('Control+z'); await untilTally(note, `${mine}/0/${put}`, 'undone'); await atRest(1500)
          }
          await holds('undone four times', `${mine}/0/${put}`); await same('undone four times')
          await openFile('Start'); await openFile(note); await sleep(1500); await same('opened again')
          if (process.env.NOTE_INSERT_INK_TRACE) console.log(app.output().slice(seenLines).split('\n').filter((line) => /TRACE/u.test(line)).join('\n'))
          continue
        }
        if (name === 'erase' || name === 'lasso') {
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          const [x, y, w] = target
          const path = name === 'erase' ? Array.from({ length: 14 }, (_u, k) => [x - 8 + k * (w + 16) / 13, y]) : Array.from({ length: 10 }, (_u, k) => [x + w / 2 + k * 5, y + k * 12])
          const rows = async () => { const [ink, { height }] = [await inkFile(note), await sheet()]; return JSON.stringify(ink.strokes.filter(({ color }) => color === OWN).map(({ points }) => [points.length, Math.round(points[0].x * ink.sourceWidth), Math.round(points[0].y * height)])) }
          const before = await rows()
          await tool(name === 'erase' ? 'Radierer' : 'Lasso')
          if (name === 'lasso') { await drag([[x - 14, y - 16], [x + w / 2, y - 17], [x + w + 14, y - 16], [x + w + 14, y + 16], [x + w / 2, y + 17], [x - 14, y + 16], [x - 14, y - 16]]); await until(() => page.locator('.lw-selection-actions').count(), 'the stroke is selected', 5000) }
          await history('Control+z'); await sleep(120); await drag(path)
          await holds(`${name} right after Ctrl+Z does nothing`, `${mine}/0/0`)
          ok(say('every stroke is where it was'), await rows() === before, `${before} -> ${await rows()}`)
          if (name === 'erase') { await drag(path); await holds('the same path a moment later erases', `${mine - 1}/0/0`) }
          await pen()
          continue
        }
        /** The strokes drawn since `watchLines` against the file: each one there, as long as it was drawn, where the sheet was under it. */
        const compare = async (put, longOf) => {
          const lines = await page.evaluate(() => window.__lines)
          // One made while the note was closed is drawn where the pen was on the screen.
          const standing = await sheet()
          for (const line of lines) if (line.held && format === 'pdf') Object.assign(line, { left: line.x - standing.left, top: line.y - standing.top })
          await holds(`${lines.length} lines written on are there`, `${mine}/${put}/${lines.length}`)
          const ink = await inkFile(note)
          const scale = format === 'pdf' ? (await sheet()).width / ink.sourceWidth : 1
          // The ink is drawn as a share of the sheet, and a sheet with a placed picture may be lower than its stored page.
          const down = format === 'pdf' ? scale : (await sheet()).height / ink.sourceHeight
          const found = ink.strokes.filter(({ color }) => color !== OWN && color !== PUT).map(({ points }) => {
            const xs = points.map((point) => point.x * ink.sourceWidth * scale)
            return { long: Math.max(...xs) - Math.min(...xs), left: xs[0] - (ink.sourceOriginX ?? 0) * scale, top: (points[0].y * ink.sourceHeight - (ink.sourceOriginY ?? 0)) * down }
          })
          const end = (await sheet()).height
          const wrong = lines.flatMap((line) => {
            const long = longOf(line)
            const at = found.findIndex((stroke) => Math.abs(stroke.long - long) < 3)
            if (at < 0) return [`${long} px at ${line.left.toFixed(0)}: missing or not whole (sheet ${line.width} x ${line.high} at ${line.edge}, moves up to ${Math.round(line.gap)} ms apart)`]
            const [stroke] = found.splice(at, 1)
            const off = [stroke.left - line.left, stroke.top - line.top]
            // Drawn on an inserted PDF page that is gone: it stands at the end of what is left.
            if (format === 'pdf' && line.top > end && stroke.top <= end) off[1] = 0
            return off.some((value) => Math.abs(value) > 1.5) ? [`${long} px: drawn at ${line.top.toFixed(0)}, off by ${off.map((value) => value.toFixed(1))} (sheet ${line.width} x ${line.high} at ${line.edge}, moves up to ${Math.round(line.gap)} ms apart)`] : []
          })
          ok(say('every line is whole and where it was drawn'), !wrong.length && !found.length, `${wrong.length} wrong; ${lines.filter(({ held }) => held).length} made while the note was closed; sheets at the presses ${lines.map(({ high }) => high)}; left over ${JSON.stringify(found.map(({ long, left, top }) => [Math.round(long), Math.round(left), Math.round(top)]))}; page ${ink.sourceHeight}, sheet ${(await sheet()).width.toFixed(0)} x ${(await sheet()).height.toFixed(0)}, inserted ${ink.strokes.filter(({ color }) => color === PUT).map(({ points }) => Math.round(points[0].y * ink.sourceHeight))}; ${await page.evaluate(() => JSON.stringify(window.__inkDropTrace.filter((reason) => reason !== 'down')))}; ${wrong.join('; ')}`)
        }
        const watchLines = () => page.evaluate(() => {
          window.__inkDropTrace = []; window.__lines = []
          const seen = (event) => {
            const sheet = document.querySelector('.unified-paper')?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 }
            window.__lines.push({ x: event.clientX, y: event.clientY, held: true, left: event.clientX - sheet.left, top: event.clientY - sheet.top, width: Math.round(sheet.width), high: Math.round(sheet.height), edge: Math.round(sheet.left), last: event.timeStamp, gap: 0 })
          }
          // The longest time between two moves as they were sent: past the hold (0.7 s) the app straightens the line, and a move below 2.5 mm after that is no longer drawn.
          const sent = (event) => { const line = window.__lines.at(-1); if (line && event.buttons + (event.type === 'pointerup')) { line.gap = Math.max(line.gap, event.timeStamp - line.last); line.last = event.timeStamp } }
          // A PDF note being opened again keeps the press for itself (`held`): it never comes this far.
          const reached = (event) => { if (event.target.closest?.('.lw-canvas-surface')) window.__lines.at(-1).held = false }
          window.__seenLines?.(); for (const type of ['pointermove', 'pointerup']) window.addEventListener(type, sent, true)
          window.addEventListener('pointerdown', seen, true); document.addEventListener('pointerdown', reached, true)
          window.__seenLines = () => { for (const type of ['pointermove', 'pointerup']) window.removeEventListener(type, sent, true); window.removeEventListener('pointerdown', seen, true); document.removeEventListener('pointerdown', reached, true) }
        })
        if (name === 'press-ready') {
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          await watchLines()
          const view = await page.locator('.unified-note-view').first().boundingBox()
          const [x, y] = [Math.round(view.x + view.width / 2 - 100), Math.round(view.y + 150)]
          // `data-ink-restoring` is on the pen layer while its page loads and goes when it is ready; the observer runs right
          // after each, before any timer. Line k starts at x + k and is 60 + 60k px long.
          await page.evaluate(([x, y]) => {
            window.__early = []
            const send = (type, left, top) => document.elementFromPoint(left, top).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'pen', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, pressure: type === 'pointerup' ? 0 : 0.5, clientX: left, clientY: top }))
            const line = (k, from, to) => { for (let step = from; step <= to; step += 1) send(step ? 'pointermove' : 'pointerdown', x + k + step * (60 + 60 * k) / 10, y + k * 60) }
            const lift = (k) => send('pointerup', x + k + 60 + 60 * k, y + k * 60)
            const observer = new MutationObserver((changes) => {
              for (const { target } of changes) {
                if (target.hasAttribute('data-ink-restoring') && !window.__early.length) { window.__early.push('loading'); line(0, 0, 10); lift(0) }
                else if (!target.hasAttribute('data-ink-restoring') && window.__early.length === 1) { window.__early.push('ready'); observer.disconnect(); line(1, 0, 4); setTimeout(() => { line(1, 5, 10); lift(1) }, 80) }
              }
            })
            observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-ink-restoring'] })
          }, [x, y])
          await history('Control+z')
          await until(() => page.evaluate(() => window.__early.length === 2), 'both presses', 20_000)
          await sleep(400)
          await compare(0, (line) => 60 + 60 * (line.x - x))
          await pen()
          continue
        }
        if (name === 'rest-undo' || name === 'rest-redo') {
          const put = name === 'rest-undo' ? 0 : 2
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          if (put) { await history('Control+z'); await untilTally(note, `${mine}/0/0`, 'undone'); await atRest(1200) }
          // The step's page is written only once the pen has rested: the line is straight before the sheet changes.
          inkWrites({ delay: true })
          await watchLines()
          const view = await page.locator('.unified-note-view').first().boundingBox()
          const [x, y] = [Math.round(view.x + view.width / 2 - 100), Math.round(view.y + 150)]
          const high = async () => Math.round((await sheet()).height)
          const before = await high()
          await history(put ? 'Control+Shift+Z' : 'Control+z')
          await page.mouse.move(x, y); await page.mouse.down()
          for (let step = 1; step <= 16; step += 1) await page.mouse.move(x + step * 10, y + step % 3)
          // A timer of the page itself: however slow the machine is, the one that straightens the line (0.7 s) ran before it.
          await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 900) }))
          const rested = await high()
          inkWrites(null)
          // A resting pen goes on reporting where it is; one that fell silent would count as lifted.
          let under = rested
          // With something unsaved the step first waits up to 10 s for the pen to lift; then its page is written.
          for (let end = Date.now() + 25_000, n = 0; under === before && Date.now() < end; n += 1) { await page.mouse.move(x + 160 + n % 2, y + 1); await sleep(100); under = await high() }
          const long = size > 100 ? 220 : 160
          for (let step = 170; step <= long; step += 10) await page.mouse.move(x + step, y)
          await page.mouse.up()
          inkWrites(null)
          // The step waits for its ink, so nothing may move yet. If it did, the app showed half of a step: that is a fault, no slow machine.
          ok(say('the pen rested before the sheet changed its height'), rested === before && under !== before, `${before} -> ${rested} -> ${under}`)
          await compare(put, () => long)
          const line = (await inkFile(note)).strokes.find(({ color }) => color !== OWN && color !== PUT)
          const ys = line?.points.map(({ y: down }) => down * under) ?? []
          ok(say('the line was made straight while the pen rested'), ys.length > 1 && Math.max(...ys) - Math.min(...ys) < 0.5, `${ys.length} points, ${(Math.max(...ys) - Math.min(...ys)).toFixed(2)} px high`)
          await pen()
          continue
        }
        if (name === 'tidy-redo') {
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          await history('Control+z'); await untilTally(note, `${mine}/0/0`, 'undone'); await atRest(1200)
          // The step waits for the picture (6 s at most); it comes as soon as the handwriting is tidied.
          inkWrites({ pictures: true })
          await page.evaluate(() => { window.__oldBoard = document.querySelector('.lw-drawing-board'); window.__beautifyTest = true })
          const look = () => page.evaluate(([mineIs, putIs]) => {
            const board = document.querySelector('.lw-drawing-board')
            const high = document.querySelector('.unified-paper')?.offsetHeight ?? 0
            const own = (window.__beautifyStrokes?.() ?? []).filter(({ color }) => color !== mineIs && color !== putIs)
            return { fresh: Boolean(board && board !== window.__oldBoard && !document.querySelector('[data-ink-restoring]')), high, at: own[0]?.points.map(({ y }) => y * high) ?? [] }
          }, [OWN, PUT])
          await watchLines()
          const view = await page.locator('.unified-note-view').first().boundingBox()
          const [x, y] = [Math.round(view.x + view.width / 2 - 100), Math.round(view.y + 150)]
          const from = Date.now()
          await history('Control+Shift+Z')
          await until(async () => (await look()).fresh, 'the new board', 9000, 20)
          // Few moves: each one takes its time from here, and the step waits 6 s at most.
          await drag(Array.from({ length: 13 }, (_u, step) => [x + step * 160 / 12, y + 9 * Math.sin(step / 12 * 3 * Math.PI)]))
          const drawn = await look()
          const far = (a, b) => (a.at.length === b.at.length && a.at.length ? Math.max(...a.at.map((value, n) => Math.abs(value - b.at[n]))) : Infinity)
          await until(async () => far(drawn, await look()) > 0.01, `the handwriting is tidied (${drawn.at.length} points)`, 5000, 20)
          await sleep(250)
          const tidied = await look()
          inkWrites(null)
          const waited = Date.now() - from
          for (let n = 0; n < 150 && (await look()).high === tidied.high; n += 1) await sleep(50)
          await sleep(1500)
          const after = await look()
          ok(say('the handwriting was tidied before the sheet changed its height'), waited < 5500 && tidied.high === drawn.high && far(drawn, tidied) > 0.01 && after.high !== tidied.high, `${drawn.high} -> ${tidied.high} -> ${after.high}; moved ${far(drawn, tidied).toFixed(2)} px; the picture came ${waited} ms after the key`)
          ok(say('tidied, it stays where it was written'), far(tidied, after) < 1, `off by ${far(tidied, after).toFixed(2)} px`)
          await compare(2, () => 160)
          await page.evaluate(() => { window.__beautifyTest = false })
          inkWrites(null)
          await pen()
          continue
        }
        if (name === 'write-on' || name === 'write-redo') {
          const put = name === 'write-on' ? 0 : 2
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          if (put) { await history('Control+z'); await untilTally(note, `${mine}/0/0`, 'undone'); await atRest(1200) }
          const cdp = await page.context().newCDPSession(page)
          await watchLines()
          const view = await page.locator('.unified-note-view').first().boundingBox()
          // The inserted PDF pages have editable text boxes over the middle of the sheet. A press there before
          // the handover is for the box, not a buffered stroke. Start all 24 lines in the clear margin.
          const [x, y] = [Math.round(view.x + (format === 'pdf' ? 40 : view.width / 2 - 100)), Math.round(view.y + 150)]
          if (format === 'pdf') ok(say('every line starts on the pen layer before the page changes'), await page.evaluate(([x, y]) =>
            Array.from({ length: 24 }, (_, k) => document.elementFromPoint(x + k, y + k * 16)?.closest('.lw-canvas-surface')).every(Boolean), [x, y]))
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: slower })
          await history(put ? 'Control+Shift+Z' : 'Control+z')
          // Line k starts at x + k and is 40 + 8k px long: a lost, split or joined one is told by its length.
          const pause = [15, 50, 100][writeOns++ % 3]
          for (let k = 0; k < 24; k += 1) { await drag(Array.from({ length: 6 }, (_u, step) => [x + k + step * (40 + 8 * k) / 5, y + k * 16])); await sleep(pause) }
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }); await cdp.detach()
          await compare(put, (line) => 40 + 8 * (line.x - x))
          await pen()
          continue
        }
        if (name === 'away-append' || name === 'away-both') {
          const reads = (says) => fs.writeFileSync(process.env.FANOTES_TEST_READ_DELAY, says)
          const pages = () => page.locator('.unified-paper .pdf-note-page').count()
          const next = () => [fs.existsSync(at('Start.famd')), fs.readFileSync(at('Quelle.famd'), 'latin1'), fs.readFileSync(at('Quelle.md'), 'latin1')].join('|')
          await untilTally(note, '0/2/0', 'inserted'); await atRest(1500)
          const before = await pages()
          const insertion = await keepButton()
          await page.evaluate((bytes) => {
            const transfer = new DataTransfer()
            transfer.items.add(new File([Uint8Array.from(atob(bytes), (char) => char.charCodeAt(0))], 'Blatt.pdf', { type: 'application/pdf' }))
            document.querySelector('.pdf-note-view').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
          }, fs.readFileSync(at('Blatt.pdf')).toString('base64'))
          await page.locator('.insert-pdf-dialog .primary-button').click({ timeout: 20_000 })
          await until(async () => await pages() === before + 2 && !await page.locator('.insert-pdf-dialog').count(), 'the pages are appended', 40_000)
          if (name === 'away-both') {
            const appended = await keepButton()
            reads('800')
            try {
              await pressKept(appended); await pressKept(appended)
              await until(() => page.evaluate((note) => !document.querySelector('.note-tab.active')?.getAttribute('title')?.startsWith(note), note), 'the note is closed for a moment', 20_000, 10)
              await pressKept(insertion)
              await sleep(3000)
            } finally { reads('0') }
            const both = await until(async () => await tally(note).catch(() => '') === '0/0/0' && await pages() > 0 && await pages() < before, 'both undone', 30_000).then(() => true, () => false)
            await sleep(1500)
            ok(say('both are undone, one after the other'), both && await tally(note) === '0/0/0' && await pages() < before, `file ${await tally(note)}, ${await pages()} pages, ${before} before the pages were appended`)
            ok(say('the note is open again, without a copy'), await page.evaluate((note) => Boolean(document.querySelector('.note-tab.active')?.getAttribute('title')?.startsWith(note)), note) && !copies().length, `${copies()}`)
            continue
          }
          await pen(); await sleep(4000)
          const apart = next()
          await page.evaluate((note) => {
            window.__away = false
            const observer = new MutationObserver(() => { if (!document.querySelector('.note-tab.active')?.getAttribute('title')?.startsWith(note)) { observer.disconnect(); window.__away = true } })
            observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'title'] })
          }, note)
          const view = await page.locator('.unified-note-view').first().boundingBox()
          const [x, y] = [Math.round(view.x + view.width / 2 - 100), Math.round(view.y + 150)]
          reads('800')
          try {
            await undoByButton()
            await until(() => page.evaluate(() => window.__away), 'the note is closed for a moment', 20_000, 10)
            for (let k = 0; k < 4; k += 1) { await drag(Array.from({ length: 6 }, (_u, step) => [x + k + step * (40 + 8 * k) / 5, y + k * 16])); await sleep(60) }
            await sleep(3000)
          } finally { reads('0') }
          const came = await until(async () => await tally(note).catch(() => '') === '0/2/4', 'the strokes', 20_000).then(() => true, () => false)
          await sleep(2600)
          ok(say('every stroke is in the note, once'), came && await tally(note) === '0/2/4', `file ${await tally(note)}`)
          ok(say('the file of the note of the next tab is as before'), next() === apart && !copies().length, `Quelle ${await tally('Quelle')}; ${copies()}`)
          ok(say('the appended pages are gone'), await pages() === before, `${await pages()}, ${before} before`)
          const [ink, box] = [await inkFile(note), await sheet()]
          const drawn = (ink?.strokes ?? []).filter(({ color }) => color !== OWN && color !== PUT)
          const off = drawn.map(({ points: [first] }) => { const scale = box.width / ink.sourceWidth; const [left, top] = [(first.x * ink.sourceWidth - (ink.sourceOriginX ?? 0)) * scale + box.left, (first.y * ink.sourceHeight - (ink.sourceOriginY ?? 0)) * scale + box.top]; return Math.min(...[0, 1, 2, 3].map((k) => Math.hypot(left - x - k, top - y - k * 16))) })
          ok(say('they are on the page that is under them'), off.length === 4 && Math.max(...off) < 2, `off by ${off.map((value) => value.toFixed(1))} px`)
          continue
        }
        if (name.startsWith('away-')) {
          const reads = (says) => fs.writeFileSync(process.env.FANOTES_TEST_READ_DELAY, says)
          const others = async () => JSON.stringify([fs.existsSync(at('Start.famd')), await tally('Quelle'), ...await Promise.all(names.filter((item) => item.note !== note).map((item) => tally(item.note)))])
          const chooses = name === 'away-left' || name === 'away-chosen'
          await untilTally(note, '0/2/0', 'inserted'); await sleep(4000)
          const apart = await others()
          fs.rmSync(calls, { force: true })
          // The new folder is made while the PDF note is being read again, with the note of the next tab on the screen.
          await page.evaluate(([note, made]) => {
            window.__away = false
            const observer = new MutationObserver(() => {
              if (document.querySelector('.note-tab.active')?.getAttribute('title')?.startsWith(note)) return
              observer.disconnect(); window.__away = true
              if (made) setTimeout(() => document.querySelector('button[aria-label="Neuer Ordner"]').click(), 300)
            })
            observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'title'] })
          }, [note, name !== 'away-stays'])
          const view = await page.locator('.unified-note-view').first().boundingBox()
          const [x, y] = [Math.round(view.x + view.width / 2 - 100), Math.round(view.y + 150)]
          let [drawn, pressed, place] = [0, [], null]
          reads(name === 'away-stays' ? `hold ${note}` : '1500')
          try {
            await history('Control+z')
            await until(() => fs.existsSync(calls) && fs.readFileSync(calls, 'utf8').includes('< note-insert-undo'), 'the undo is written', 20_000, 20)
            // Closing writes the reading time of more than 3 s, and that is what fails here.
            if (name === 'away-stays') { await sleep(4000); inkWrites({ fail: true }); await sleep(100); reads('0') } else await until(() => page.evaluate(() => window.__away), 'the note is closed', 5000, 20).catch(() => {})
            if (name === 'away-left') await page.evaluate(() => [...document.querySelectorAll('.note-tab')].find((tab) => tab.textContent.includes('Start')).click())
            if (name === 'away-chosen') { await sleep(400); await page.evaluate(() => [...document.querySelectorAll('.file-tree__entry-button')].find((button) => button.textContent.trim().startsWith('Start')).click()) }
            place = (k) => [x + (k >> 3) * 25 + k % 8, y + (k % 8) * 16]
            const row = async (k) => { const [left, top] = place(k); await drag(Array.from({ length: 6 }, (_u, step) => [left + step * (40 + 8 * (k % 8)) / 5, top])) }
            await page.evaluate(() => { window.__pressed = [] })
            // What is drawn once the chosen note is there is for that one. It can come between this question and the press.
            const chosen = () => page.evaluate(() => Boolean(document.querySelector('.note-tab.active')?.getAttribute('title')?.startsWith('Start')))
            for (; drawn < (name === 'away-chosen' ? 60 : 8) && !(chooses && await chosen()); drawn += 1) { await row(drawn); await sleep(120) }
            if (name === 'away-chosen') ok(say('the chosen note opens, and strokes were drawn until then'), await chosen(), `${drawn} strokes; ${await page.locator('.note-tab.active').getAttribute('title').catch(() => 'nothing')} is open; ${await page.locator('.toast').allInnerTexts().catch(() => [])}`)
            // And one that surely comes after it: the note has no pen, so it is nowhere, and nobody saw it.
            if (name === 'away-chosen') { await row(drawn); drawn += 1 }
            await sleep(4000)
            pressed = await page.evaluate(() => window.__pressed)
            const away = await page.evaluate(() => window.__away)
            if (name === 'away-stays') await until(() => fs.existsSync(path.join(profile.configHome, 'ink-failed.log')) && fs.readFileSync(path.join(profile.configHome, 'ink-failed.log'), 'utf8').includes(`${note}.famd`), 'the reading time could not be written', 5000)
            ok(say(name === 'away-stays' ? 'its tab did not close' : 'it was closed for a moment'), away === (name !== 'away-stays'), String(away))
          } finally { reads('0'); inkWrites(null) }
          await page.keyboard.press('Escape')
          if (chooses) { await sleep(3000); await openFile(note); await pen() }
          // Owed: every stroke that began before the chosen note showed. Pressed in the very change, so that no picture was drawn
          // between the press and the chosen note, nobody saw it: it may be there or not.
          const isStart = (title) => chooses && Boolean(title?.startsWith('Start'))
          const kinds = pressed.map(({ at: then, frame }) => (isStart(then) ? 'late' : isStart(frame) ? 'edge' : 'owed'))
          const owed = kinds.filter((kind) => kind === 'owed').length
          ok(say('every press came to the window'), pressed.length === drawn, `${pressed.length} of ${drawn}`)
          ok(say('strokes were drawn meanwhile'), owed >= 3, `${owed} before the chosen note showed; ${kinds}`)
          /**
           * Which of the strokes made are in the file: by their length, and by their place among each other. All of them can be
           * shifted and scaled alike, as the sheet does not show now as it did under the pen. A stroke on an inserted page, which the
           * undo takes away under it, stands at the very end of the sheet: that one is told by its length.
           */
          const found = async () => {
            const [ink, box] = [await inkFile(note), await sheet()]
            const scale = box.width / (ink?.sourceWidth ?? 1)
            const there = (ink?.strokes ?? []).filter(({ color }) => color !== OWN && color !== PUT).map(({ points }) => {
              const xs = points.map((point) => point.x * ink.sourceWidth * scale)
              return [xs[0], points[0].y * ink.sourceHeight * scale, Math.max(...xs) - Math.min(...xs)]
            })
            const made = kinds.map((_kind, k) => [...place(k), 40 + 8 * (k % 8)])
            let [best, size] = [there.map(() => -1), 1]
            for (const [left, top, len] of there) for (const [x0, y0, len0] of made) {
              const r = len / len0
              const which = there.map(([sx, sy, long]) => made.findIndex(([mx, my, want]) => Math.hypot((sx - left) / r - mx + x0, (sy - top) / r - my + y0) < 5 && Math.abs(long / r - want) < 3))
              if (which.filter((k) => k >= 0).length > best.filter((k) => k >= 0).length) [best, size] = [which, r]
            }
            const atEnd = there.map(([, y, long], i) => (best[i] < 0 && y > box.height - 2 ? made.findIndex(([, , want], k) => !best.includes(k) && Math.abs(long / size - want) < 3) : best[i]))
            return atEnd.sort((a, b) => a - b)
          }
          await until(async () => (await found().catch(() => [])).length >= owed, 'the strokes', 30_000).catch(() => {})
          const which = await found()
          const right = kinds.every((kind, k) => { const times = which.filter((one) => one === k).length; return kind === 'owed' ? times === 1 : kind === 'edge' ? times <= 1 : times === 0 }) && !which.includes(-1)
          ok(say('the strokes in the file are those made before the chosen note showed'), right, `in the file ${which}; made ${kinds}`)
          const want = `0/0/${owed + kinds.filter((kind, k) => kind === 'edge' && which.includes(k)).length}`
          const came = await until(async () => await tally(note).catch(() => '') === want, 'the strokes', 30_000).then(() => true, () => false)
          await sleep(2600)
          const [now, near] = [await tally(note), await others()]
          ok(say('every stroke is in its own note once, and in no other'), came && now === want && near === apart && !copies().length, `file ${now}, want ${want}; the others ${apart} -> ${near}; ${copies()}`)
          const pages = await page.locator('.unified-paper .pdf-note-page').count()
          ok(say('the note is open with the pages it has now'), pages === 2 && ((await page.locator('.note-tab.active').getAttribute('title')) ?? '').startsWith(note), `${pages} pages; ${await page.locator('.note-tab.active').getAttribute('title').catch(() => 'nothing')} is open`)
          await openFile('Start'); await openFile(note); await sleep(1500)
          ok(say('left and opened again it is the same'), await tally(note) === want, await tally(note))
          continue
        }
        if (name.startsWith('library') || name === 'nothing-left') {
          const board = () => page.evaluate(([mineIs, putIs]) => { window.__beautifyTest = true; const list = window.__beautifyStrokes?.() ?? []; window.__beautifyTest = false; const n = (color) => list.filter((stroke) => stroke.color === color).length; return `${n(mineIs)}/${n(putIs)}/${list.length - n(mineIs) - n(putIs)}` }, [OWN, PUT])
          const both = async (what, want) => { await holds(what, want); const shown = await board(); ok(say(`${what}, on the screen too`), shown === want, `board ${shown}; want ${want}`) }
          const own = name.startsWith('library') ? size : 0
          if (own) {
            await both('inserted, the own ink is there', `${own}/2/0`)
            const copy = JSON.parse(fs.readFileSync(recordFile(note), 'utf8')).strokes.filter(({ color }) => color === OWN).length
            ok(say('the drawing library has it too'), copy === own, `${copy} of ${own}`)
            await history('Control+z'); await both('undone, the own ink is there', `${own}/0/0`)
            await history('Control+Shift+Z'); await both('redone', `${own}/2/0`)
            await sleep(1500); await insert(); await both('inserted twice', `${own}/4/0`)
            await history('Control+z'); await both('the second is out', `${own}/2/0`); await sleep(1500)
            await history('Control+z'); await both('both are out', `${own}/0/0`)
          } else {
            await holds('inserted', '0/2/0'); await sleep(1200)
            await draw(); await holds('a stroke on the insertion', '0/2/1')
            await history('Control+z'); await holds('it is undone', '0/2/0')
            await history('Control+z'); await until(async () => /^0\/0\/0$/u.test(await tally(note)), 'the insertion is taken back', 40_000); await sleep(1500)
            await draw(); await both('a new stroke, and nothing of the insertion', '0/0/1')
          }
          const last = own ? `${own}/0/0` : '0/0/1'
          await openFile('Start'); await openFile(note); await pen(); await sleep(1500)
          await both('left and opened again it is the same', last)
          continue
        }
        if (name.startsWith('half-')) {
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          const [text, line] = [at(`${note}.md`), 'Zeile 1 der']
          const shown = () => page.locator('.unified-paper .cm-content').first().innerText()
          const onDisk = () => fs.readFileSync(text, 'utf8')
          if (name.startsWith('half-redo-')) {
            await history('Control+z'); await untilPut(note, 0, 'undone'); await atRest(1500)
            if (name === 'half-redo-text' || name === 'half-redo-session') {
              await page.locator('.file-tree__entry-button').filter({ hasText: 'Start' }).first().click({ modifiers: ['Shift'] })
              await page.locator('.split-pane .cm-content').first().waitFor()
              await page.locator('button[aria-label="Tastatur"]').first().click()
              const ownLine = page.locator('.cm-line', { hasText: 'Eigener Text.' }).first()
              await ownLine.click()
              // Hold the step after its files and text are in place, while it still loads the links of the redone page.
              const held = profile.dialogs + '.held-call'
              fs.writeFileSync(profile.dialogs + '.hold-call', 'read-note-links ' + note)
              try {
                await history('Control+Shift+Z')
                await until(() => fs.existsSync(held) && onDisk().includes(line), 'redo loading links', 15_000)
                // Ordinary autosaves must not do the work of the close request.
                await page.evaluate(() => {
                  const timer = window.setTimeout.bind(window)
                  window.setTimeout = (fn, ms, ...args) => timer(fn, ms === 750 || ms === 180 ? 30_000 : ms, ...args)
                })
                await ownLine.click(); await page.keyboard.press('End'); await page.keyboard.type(' Hier')
                const other = ' Dort ' + note
                await page.locator('.split-pane .cm-line').first().click(); await page.keyboard.press('End'); await page.keyboard.type(other)
                const settings = () => JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).settings
                const marks = Boolean(settings().showFormattingMarks)
                await page.keyboard.press('Control+Shift+8')
                app.ending = true
                await page.evaluate(() => window.fanotes.requestClose())
                const saved = () => [onDisk().includes(' Hier'), fs.readFileSync(at('Start.md'), 'utf8').split(other).length === 2, Boolean(settings().showFormattingMarks) !== marks]
                await until(() => saved().every(Boolean), 'text and settings while waiting', 8500).catch(() => {})
                ok(say('both texts and settings on disk with redo still held'), saved().every(Boolean) && onDisk().split(line).length === 2 && !copies().length, JSON.stringify(saved()))
                await ownLine.click(); await page.keyboard.press('End'); await page.keyboard.type(' Danach')
                if (name === 'half-redo-session') {
                  fs.appendFileSync(profile.dialogs + '.commands', 'session-end\n')
                  await until(() => app.child.exitCode !== null, 'session end during close', 9000)
                  await stop(app, browser); await start()
                  if (!onDisk().includes(' Hier Danach')) {
                    await page.locator('.unsaved-dialog button', { hasText: 'Wiederherstellen' }).first().click({ timeout: 10_000 })
                    await until(() => onDisk().includes(' Hier Danach'), 'latest text restored')
                  }
                  ok(say('session end keeps typing since the last snapshot'), onDisk().split(' Hier Danach').length === 2 && onDisk().split(line).length === 2)
                  continue
                }
              } finally { fs.rmSync(held, { force: true }) }
              await until(() => app.child.exitCode !== null, 'closes after loading links', 15_000)
              ok(say('later typing and the redone text saved once'), onDisk().split(' Hier Danach').length === 2 && onDisk().split(line).length === 2 && !copies().length, onDisk().slice(0, 80))
              await stop(app, browser); await start()
              continue
            }
            const hung = name === 'half-redo-hung'
            const messages = profile.dialogs + '.messages'
            fs.rmSync(messages, { force: true })
            profile.answerDialogs({ message: [0] }) // Keep waiting.
            inkWrites({ delay: true, most: 90_000 })
            await history('Control+Shift+Z')
            await until(() => onDisk().includes(line) && obeyed() > ordered, 'redo waiting for ink', 15_000)
            const from = Date.now()
            app.ending = true
            await page.evaluate(() => window.fanotes.requestClose())
            if (!hung) await draw()
            const warning = page.locator('#fanotes-unsaved-title')
            await until(async () => await warning.count() || fs.existsSync(messages) || (!hung && Date.now() - from >= 14_000), 'close while redo is held', 75_000)
            const title = await warning.count() ? await warning.innerText() : ''
            const asked = fs.existsSync(messages) ? fs.readFileSync(messages, 'utf8') : ''
            ok(say(hung ? 'a stuck redo offers to wait after a minute' : 'no question during a slow redo'),
              !title && (hung ? Date.now() - from >= 59_000 && asked.includes('Speichern dauert länger als erwartet') : !asked), title || asked)
            if (hung && !title) {
              await draw() // The window is usable after Keep waiting. Another close joins the same save.
              await page.evaluate(() => window.fanotes.requestClose())
            }
            inkWrites(null)
            if (title) await page.locator('.unsaved-dialog .primary-button').click()
            await until(() => app.child.exitCode !== null, 'closes after redo', 15_000)
            ok(say('closed with the redone text and the new stroke exactly once'), app.child.exitCode === 0 && onDisk().split(line).length === 2 && await tally(note) === `${mine}/2/1` && !copies().length, await tally(note))
            await stop(app, browser); await start()
            continue
          }
          const leaves = ['half-switch', 'half-quit'].includes(name)
          const draws = name === 'half-draw' || leaves
          const types = name === 'half-type' || name === 'half-fail' || leaves
          if (name !== 'half-draw') { await page.locator('button[aria-label="Tastatur"]').first().click(); await sleep(600) }
          const high = async () => Math.round((await sheet()).height)
          const before = await high()
          // The text of the step is written, its ink is not: the watcher reports the text 1.2 s later.
          inkWrites({ delay: true, gone: line })
          await history('Control+z')
          await until(() => !onDisk().includes(line), 'the text of the step is in the file', 15_000, 10).catch(async (error) => { throw new Error(`${error.message}; ${JSON.stringify(await page.evaluate(() => [document.activeElement?.className, window.__noteInsertTrace?.slice(-3)]))}`) })
          const written = Date.now()
          let drawnAt = null
          if (types) { await page.locator('.cm-line', { hasText: 'Eigener Text.' }).first().click(); await page.keyboard.press('End'); await page.keyboard.type(' Dazwischen') }
          if (leaves) await pen()
          if (draws) drawnAt = await draw()
          // The redo pressed meanwhile waits for the step and is never swallowed.
          if (name === 'half-keys') await history('Control+Shift+Z')
          if (name === 'half-outside') { fs.writeFileSync(at('.outside.tmp'), `${onDisk().trimEnd()}\n\nVon aussen.\n`); fs.renameSync(at('.outside.tmp'), text) }
          // Half of the step is never shown, however long the other half takes (up to the 10 s after which the note is looked at anyway).
          const seen = []
          while (Date.now() - written < (leaves ? 2500 : 4000)) { seen.push([Date.now() - written, (await shown()).includes(line), await high()]); await sleep(100) }
          const early = seen.find(([, there, height]) => !there || (!types && height !== before))
          ok(say('nothing of the half-written step is shown'), !early, early ? `after ${early[0]} ms: inserted text ${early[1] ? 'there' : 'gone'}, sheet ${before} -> ${early[2]}` : `${seen.length} looks`)
          const fails = name.startsWith('half-fail')
          if (leaves) {
            // The ink is still held when the note is left; it is written 2 s later.
            const from = Date.now()
            setTimeout(() => inkWrites(null), 2000)
            if (name === 'half-switch') { await openFile('Start'); await openFile(note); await pen() } else {
              await quit(app, page)
              const took = Date.now() - from
              ok(say('FaNotes closes in its usual time'), app.child.exitCode !== null && took < 8000, `${took} ms, exit ${app.child.exitCode}`)
              await stop(app, browser); inkWrites(null); await start(); await openFile(note); await pen()
            }
          } else inkWrites(fails ? { fail: name === 'half-fail' ? 'once' : true } : null)
          if (name === 'half-fail-on') { await sleep(3000); inkWrites(null) }
          if (fails) {
            const failed = () => { try { return fs.readFileSync(path.join(profile.configHome, 'ink-failed.log'), 'utf8').split('\n') } catch { return [] } }
            await until(() => failed().includes(`${note}.famd`), 'the ink of the step could not be written', 15_000, 20)
          }
          // Taken back, or, when its ink could not be written, still there: text and ink always agree.
          const back = fails || name === 'half-keys'
          const want = [back, `${mine}/${back ? 2 : 0}/${draws ? 1 : 0}`]
          const words = [types && ' Dazwischen', name === 'half-outside' && 'Von aussen.'].filter(Boolean)
          const facts = async () => { const [file, window] = [onDisk(), await shown()]; return { file: [file.includes(line), ...words.map((word) => file.split(word).length - 1)], window: [window.includes(line), ...words.map((word) => window.split(word).length - 1)], ink: await tally(note), copies: copies().length } }
          const good = JSON.stringify({ file: [want[0], ...words.map(() => 1)], window: [want[0], ...words.map(() => 1)], ink: want[1], copies: 0 })
          const agrees = async (what) => { await until(async () => JSON.stringify(await facts()) === good, what, 15_000).catch(() => {}); await sleep(2500); const now = JSON.stringify(await facts()); ok(say(what), now === good, `${now}${now === good ? '' : `; want ${good}`}`) }
          await agrees(fails ? 'the step failed: text and ink are as before it, and nothing typed is lost' : 'text and ink of the step, and what came meanwhile, are there')
          if (draws) await place(note, drawnAt)
          await openFile('Start'); await openFile(note); await agrees('and the same when the note is opened again')
          if (fails) { await quit(app, page); await stop(app, browser); await start(); await openFile(note); await agrees('and after a new start') }
          await pen()
          continue
        }
        if (name === 'redo-stroke' || name === 'redo-older') {
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          if (name === 'redo-older') { await draw(); await holds('a stroke on the insertion', `${mine}/2/1`); await history('Control+z'); await holds('it is undone', `${mine}/2/0`) }
          await history('Control+z'); await holds('the insertion is taken back', `${mine}/0/0`); await sleep(1200)
          const drawnAt = await draw(); await holds('a stroke after that', `${mine}/0/1`)
          await history('Control+z'); await holds('the stroke is undone', `${mine}/0/0`)
          await history('Control+Shift+Z'); await holds('the redo brings the stroke, not the insertion', `${mine}/0/1`)
          await place(note, drawnAt)
          await history('Control+Shift+Z'); await holds('one more redo changes nothing', `${mine}/0/1`)
          continue
        }
        if (name === 'redo-typed') {
          const content = page.locator('.unified-paper .cm-content').first()
          const shows = (word, there, what) => until(() => content.innerText().then((shown) => shown.includes(word) === there), what, 8000, 20)
          await untilTally(note, `${mine}/2/0`, 'inserted'); await atRest(1200)
          const type = async (word) => { await page.locator('.cm-line', { hasText: 'Eigener Text.' }).first().click(); await page.keyboard.press('End'); await page.keyboard.type(word); await shows(word, true, `${word} is typed`) }
          await page.locator('button[aria-label="Tastatur"]').first().click().catch(() => {})
          await type(' Vorher'); await history('Control+z'); await shows('Vorher', false, 'the older word is undone')
          await history('Control+z'); await shows('Zeile 1 der', false, 'the insertion is taken back'); await holds('its ink too', `${mine}/0/0`); await sleep(1200)
          await type(' Nachher'); await history('Control+z'); await shows('Nachher', false, 'the new word is undone')
          await history('Control+Shift+Z'); await sleep(2500)
          const shown = await content.innerText()
          ok(say('the redo brings the typed word, not the insertion'), shown.includes('Eigener Text. Nachher') && !shown.includes('Zeile 1 der'), JSON.stringify(shown.slice(0, 120)))
          await holds('the ink is as it was', `${mine}/0/0`)
          await pen()
          continue
        }
        if (name === 'draw-insert') {
          await draw(); await holds('a stroke right after the insertion joins it', `${mine}/2/1`)
          await history('Control+z'); await holds('Ctrl+Z takes the stroke back', `${mine}/2/0`)
          await history('Control+z'); await holds('and once more the insertion', `${mine}/0/0`)
          continue
        }
        if (name === 'typing') {
          if (format === 'pdf') continue
          const gone = (value) => until(() => page.locator('.unified-paper .cm-content').first().innerText().then((shown) => shown.includes('Zeile 1 der') !== value), 'the text follows', 8000, 20)
          for (const key of ['Control+z', 'Control+Shift+Z', 'Control+z', 'Control+Shift+Z']) { await history(key); await gone(key === 'Control+z') }
          await pen(); await holds('undone and redone in a row, the ink is there once', `${mine}/2/0`)
          await history('Control+z'); await holds('undone with the pen', `${mine}/0/0`)
          continue
        }
        if (name.endsWith('-late')) await sleep(4000)
        if (name === 'slow') { await untilTally(note, `${mine}/2/0`, 'inserted'); inkWrites({ delay: 700 }) }
        if (name === 'slow-read') { await untilTally(note, `${mine}/2/0`, 'inserted'); await sleep(800); inkWrites({ read: 2500 }) }
        if (name.startsWith('draw-switch')) {
          await untilTally(note, '0/2/0', 'inserted'); await atRest(1500)
          // The view of the open note goes for a moment only: the pen comes down exactly then.
          await page.evaluate((note) => {
            window.__switched = false
            const { left, top, width } = document.querySelector('.unified-note-view').getBoundingClientRect()
            const send = (type, step) => { const [x, y] = [left + width / 2 - 60 + step * 8, top + 200 + step]; document.elementFromPoint(x, y).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'pen', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, pressure: type === 'pointerup' ? 0 : 0.5, clientX: x, clientY: y })) }
            const observer = new MutationObserver(() => {
              // Its tab is gone; the next one, or none, is the open one.
              if (document.querySelector('.note-tab.active')?.getAttribute('title')?.startsWith(note)) return
              observer.disconnect(); send('pointerdown', 0)
              for (let step = 1; step < 9; step += 1) send('pointermove', step)
              send('pointerup', 8); window.__switched = true
            })
            observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
          }, note)
        }
        if (name.startsWith('button')) await undoByButton(); else await history('Control+z')
        if (name === 'draw-quit-late') {
          // The step itself takes more than the 3 s after which closing the note writes the reading time (a slow computer).
          const told = (mark) => fs.existsSync(calls) && fs.readFileSync(calls, 'utf8').includes(`${mark} note-insert-undo`)
          await until(() => told('>'), 'the undo has begun', 15_000, 5)
          inkWrites({ delay: 3500 })
          void until(() => told('<'), 'the undo is written', 30_000, 20).catch(() => {}).then(() => inkWrites(null))
        }
        if (name.startsWith('draw-switch')) {
          await until(() => page.evaluate(() => window.__switched), 'a stroke while the note is closed', 15_000, 20)
          if (name === 'draw-switch') await page.locator('.file-tree__entry-button', { hasText: 'Start' }).first().click()
          else await page.locator('.note-tab', { hasText: 'Start' }).first().click()
          await sleep(7000)
          const [now, start] = [await tally(note), fs.existsSync(at('Start.famd'))]
          ok(say('the stroke is in its own note once, and in no other'), now === '0/0/1' && !start && !copies().length, `file ${now}; Start has ink ${start}; ${await page.locator('.note-tab.active').getAttribute('title')} is open`)
          await openFile(note); await sleep(2500)
          ok(say('and still once when it is opened again'), await tally(note) === '0/0/1', await tally(note))
          continue
        }
        if (name === 'draw-undo' && format === 'pdf') {
          const others = async () => JSON.stringify([fs.existsSync(at('Start.famd')), ...await Promise.all(names.filter((item) => item.note !== note).map((item) => tally(item.note)))])
          const apart = await others()
          await sleep(120); const drawnAt = await draw(); await sleep(6000)
          const [now, near] = [await tally(note), await others()]
          ok(say('undone, and no other note got the stroke drawn meanwhile'), now === '0/0/1' && near === apart && !copies().length, `file ${now}; the others ${apart} -> ${near}`)
          if (now.endsWith('1')) await place(note, drawnAt)
        } else if (name === 'draw-undo') {
          await sleep(120); const drawnAt = await draw(); await holds('undone, the stroke drawn meanwhile is there', `${mine}/0/1`)
          await place(note, drawnAt)
        } else if (name === 'draw-waiting') {
          await history('Control+z'); await draw(); await holds('the key that waited did not take the stroke', `${mine}/0/1`)
        } else if (name === 'draw-quit' || name === 'draw-quit-late' || name === 'draw-slow-frames') {
          // Straight away: a PDF note keeps the stroke while it is opened again.
          const drawnAt = await draw()
          await quit(app, page); await stop(app, browser)
          ok(say('closed right after the stroke: it is in the file'), await tally(note) === `${mine}/0/1` && !copies().some((entry) => entry.startsWith(note)), await tally(note))
          await start(); await openFile(note); await pen(); await sleep(1500)
          if (!heldOff) await place(note, drawnAt)
        } else {
          if (!await holds('undone, the ink is as it was', `${mine}/0/0`)) continue
          await history('Control+Shift+Z'); await holds('redone, the ink is there once', `${mine}/2/0`)
          await history('Control+z'); await holds('undone again', `${mine}/0/0`)
        }
        inkWrites(null)
        const before = await tally(note)
        await openFile('Start'); await openFile(note); await sleep(500)
        ok(say('left and opened again it is the same'), await tally(note) === before && !copies().some((entry) => entry.startsWith(note)), await tally(note))
      } catch (error) {
        ok(say('ran to its end'), false, String(error?.stack ?? error).slice(0, 700))
        await page.keyboard.press('Escape').catch(() => {})
      } finally {
        inkWrites(null)
        // Without this a case whose order never reached the write would be green and prove nothing.
        if (ordered !== null) ok(say('the write that had to wait or fail did so'), obeyed() > ordered, `${obeyed() - ordered}`)
        ordered = null
      }
    }
  } catch (error) {
    ok(`${label}: ran to its end`, false, String(error?.stack ?? error).slice(0, 300))
  } finally {
    if (process.env.FANOTES_SHOT_DIR) await page?.screenshot({ path: path.join(process.env.FANOTES_SHOT_DIR, `note-insert-ink-${label.replace(' ', '-')}.png`) }).catch(() => {})
    await quit(app, page).catch(() => {}); await stop(app, browser); profile.dispose()
  }
}

const waiting = pick(process.env.NOTE_INSERT_INK, ['md', 'famd', 'fanote', 'pdf']).flatMap((format) => (format === 'pdf' ? [[format, 0]] : [[format, 3], [format, 400]]))
await Promise.all([0, 1].map(async () => { while (waiting.length) await run(...waiting.shift()) }))
console.log(`note insert ink: ${count() - failed()}/${count()} passed`)
fs.rmSync(path.dirname(process.env.FANOTES_TEST_READ_DELAY), { recursive: true, force: true })
process.exit(failed() || !count() ? 1 : 0)
