// An inserted note is taken out again (and brought back) in the real app: the ink of the page is then exactly what it was,
// with what was drawn meanwhile, and no conflict copy appears. The insertion writes the note's files itself while the open
// board holds the page from before; a late save of that board must not bring the old page back.
//   formats  md (`.md` + `.famd`), famd, fanote, pdf      pages  small, full (400 strokes)
//   key / button      Ctrl+Z, or "Rückgängig" in the message, right after the insertion or 4 s later (…-late)
//   draw-undo         a stroke right after Ctrl+Z, while the files are being written
//                     (a PDF note is opened again for it: the pen may be held off for that moment, but never writes in
//                     the note of the next tab)
//                     (it stands on the pixel where it was drawn, though the sheet gets lower meanwhile)
//   draw-waiting      (no PDF: it holds the pen off) Ctrl+Z twice, then a stroke: the second one waited, and must not take the stroke
//   erase, lasso      (small, no PDF) an eraser path, or a drag of the selected ink, right after Ctrl+Z does nothing at all
//   draw-quit         a stroke right after Ctrl+Z, then the app is closed at once: the stroke is in the file
//   draw-insert       a stroke as soon as the insertion is on the page, then Ctrl+Z (which takes that stroke) and once more
//   write-on, write-redo  24 strokes in a row right after Ctrl+Z (or its redo), the processor four times slower
//                     (NOTE_INSERT_INK_CPU): each is in the file once, whole, and where the sheet was under it at the press
//   press-ready       (full, no PDF) one stroke while the new page still loads, which is kept, and the next in the very moment
//                     the page is ready, before the kept one is on it: both are there, whole and in their place
//   place, place-text (no PDF) every own stroke against its place before the insertion, after one and after four times
//                     Ctrl+Z and its redo; the inserted note has a placed picture, or only text and ink
//   place-drawn       the same with a stroke drawn on the inserted part, which stays when the message's button takes that out
//   slow              the same as key, with ink writes that take 700 ms
//   slow-read         the same with a page that takes 2.5 s to come to the window: the old board is open that long
//   typing            keyboard mode, undo and redo in quick succession with typing in between, then the pen
//   boxes             (.md, small) a PDF with a text box goes in while the boxes come to the window 1.5 s late
// NOTE_INSERT_INK=md,pdf  NOTE_INSERT_INK_CASES=key,slow  NOTE_INSERT_INK_ROUNDS=2 narrow or repeat it.
// Real Electron under Xvfb, temp profiles, made-up notes. Needs `vite build` (dist/), xvfb-run, playwright-core.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFile as clickFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { convertFixtureVault } from './lib/fanote-fixture.mjs'

process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim()
process.env.FANOTES_TEST_INK_WRITES = '1'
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
const own = (size) => Array.from({ length: size }, (_u, k) => wave(80 + (k % 5) * 150, 300 + Math.floor(k / 5) * 9, 120, OWN))
const SOURCE = `# Quelle\n\n${Array.from({ length: 24 }, (_u, k) => `Zeile ${k + 1} der Quelle.`).join('\n\n')}\n\n<!-- fanotes-worksheet:pic-1 -->\n<!-- fanotes-ink:quelle-ink -->\n`

const WORDS = SOURCE.replace('<!-- fanotes-worksheet:pic-1 -->\n', '').replace('Quelle', 'Worte').replace('quelle-ink', 'worte-ink')
const CASES = ['key', 'key-late', 'button', 'button-late', 'draw-undo', 'draw-insert', 'slow', 'slow-read', 'typing', 'boxes', 'draw-waiting', 'erase', 'lasso', 'draw-quit', 'write-on', 'write-redo', 'press-ready', 'place', 'place-text', 'place-drawn']
const pick = (value, all) => (value ? value.split(',').filter((name) => all.includes(name)) : all)
const cases = pick(process.env.NOTE_INSERT_INK_CASES, CASES)
const rounds = Number(process.env.NOTE_INSERT_INK_ROUNDS) || 1
const slower = Number(process.env.NOTE_INSERT_INK_CPU) || 4

const run = async (format, size) => {
  const label = `${format} ${size > 100 ? 'full' : 'small'}`
  const profile = createProfile(`note-insert-ink-${format}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote' })
  const names = Array.from({ length: rounds }, (_u, round) => cases.filter((name) => (name !== 'boxes' || (format === 'md' && size < 100)) && (!['erase', 'lasso'].includes(name) || (format !== 'pdf' && size < 100)) && !((name === 'draw-waiting' || name.startsWith('place')) && format === 'pdf') && (name !== 'press-ready' || size > 100)).map((name) => ({ name, note: `Ziel ${name} ${round + 1}` }))).flat()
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
    if (format === 'pdf') { fs.writeFileSync(at(`${note}.pdf`), makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Skript')); write(note, '', []) } else write(note, '# Ziel\n\nEigener Text.\n\n<!-- fanotes-ink:'.concat(note.replace(/ /gu, '-').toLowerCase(), ' -->\n'), own(size), format === 'md')
  }
  if (format === 'fanote') await convertFixtureVault(profile.vault)
  const file = (note) => at(`${note}.${format === 'fanote' ? 'fanote' : 'famd'}`)
  const inkFile = async (note) => {
    const text = format === 'fanote' ? Buffer.from(await (await store.readFanoteFile(file(note))).archive.read('note.famd')).toString('utf8') : fs.readFileSync(file(note), 'utf8')
    return parseFamd(text).payload?.ink ?? null
  }
  const strokes = async (note) => (await inkFile(note))?.strokes ?? []
  /** own/inserted/drawn */
  const tally = async (note) => { const list = await strokes(note); const n = (color) => list.filter((stroke) => stroke.color === color).length; return `${n(OWN)}/${n(PUT)}/${list.length - n(OWN) - n(PUT)}` }
  const copies = () => fs.readdirSync(profile.vault).filter((name) => /Konflikt|conflict/iu.test(name))
  const inkWrites = (order) => { const target = path.join(profile.configHome, 'ink-writes.json'); if (order) fs.writeFileSync(target, JSON.stringify(order)); else fs.rmSync(target, { force: true }) }

  const calls = path.join(profile.configHome, 'ink-calls.log')
  let writeOns = 0
  let app = null
  let browser = null
  let page = null
  const start = async () => {
    app = launch(profile);
    ({ browser, page } = await connect(app))
    await dismissNotices(page)
    await page.evaluate(() => { document.hasFocus = () => true; window.__inkExternalTrace = []; window.__presses = 0; document.addEventListener('pointerdown', (event) => { if (event.target.closest?.('.lw-canvas-surface')) window.__presses += 1 }, true) })
  }
  try {
    await start()
    const openFile = async (name) => {
      await clickFile(page, name)
      await until(() => page.locator('.note-tab.active').evaluateAll((tabs, wanted) => tabs.some((tab) => (tab.getAttribute('title') ?? '').replace(/\.[a-z]+$/u, '') === wanted), name), `${name} is the open note`, 20_000)
      if (format === 'pdf' && name !== 'Start') await until(() => page.locator('.pdf-note-page').count(), `${name} shows its pages`, 30_000)
      await sleep(900)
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
    /** The last press did not reach the pen layer (a PDF note being opened again, the next tab's shows): nothing was drawn. */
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
      return format === 'pdf' && Math.abs((await sheet().catch(() => ({}))).top - top) > 1 ? null : [x - left, y - top]
    }
    /** Where the drawn stroke of the file stands on the sheet, against where it was drawn. */
    const place = async (note, drawnAt) => {
      if (!drawnAt) return
      const [x, y] = drawnAt
      const ink = await inkFile(note)
      const stroke = ink?.strokes.find(({ color }) => color !== OWN && color !== PUT)
      // A PDF note stores its ink at the width of the pages, not of the sheet.
      const scale = format === 'pdf' ? (await sheet()).width / ink.sourceWidth : 1
      const now = stroke && [(stroke.points[0].x * ink.sourceWidth - (ink.sourceOriginX ?? 0)) * scale, (stroke.points[0].y * ink.sourceHeight - (ink.sourceOriginY ?? 0)) * scale]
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
    for (const { name, note } of names) {
      const say = (text) => `${label}, ${note.slice(5)}: ${text}`
      try {
        await openFile(note); if (name !== 'typing') await pen()
        const seenLines = app.output().length
        fs.rmSync(calls, { force: true })
        await page.evaluate(() => { window.__inkExternalTrace.length = 0 })
        /** The file says this, and still does after every late save. */
        const holds = async (what, want) => {
          const came = await until(async () => await tally(note).catch(() => '') === want, what, 40_000, 60).then(() => true, () => false)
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
        await insert(name === 'place-text' ? 'worte' : 'quelle')
        if (name.startsWith('place')) {
          // Not waiting for the file with a stroke: a `.fanote` is written later than the message with the button stays.
          if (name === 'place-drawn') await until(() => page.locator('[class*="toast"] button:has-text("Rückgängig")').count(), 'the message')
          else { await until(async () => await tally(note).catch(() => '') === `${mine}/2/0`, 'inserted'); await sleep(1500) }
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
            await history('Control+Shift+Z'); await until(async () => await tally(note).catch(() => '') === `${mine}/2/${put}`, 'redone'); await sleep(1500)
            if (process.env.NOTE_INSERT_INK_TRACE) { const now = await ownPlaces(); console.log(`     redone ${step}: ${now.at[0][0][1].toFixed(1)} / ${now.at.at(-1)[0][1].toFixed(1)}; page ${now.page}; sheet ${now.shown}`) }
            await history('Control+z'); await until(async () => await tally(note).catch(() => '') === `${mine}/0/${put}`, 'undone'); await sleep(1500)
          }
          await holds('undone four times', `${mine}/0/${put}`); await same('undone four times')
          await openFile('Start'); await openFile(note); await sleep(1500); await same('opened again')
          if (process.env.NOTE_INSERT_INK_TRACE) console.log(app.output().slice(seenLines).split('\n').filter((line) => /TRACE/u.test(line)).join('\n'))
          continue
        }
        if (name === 'erase' || name === 'lasso') {
          await until(async () => await tally(note).catch(() => '') === `${mine}/2/0`, 'inserted'); await sleep(1200)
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
            if (at < 0) return [`${long} px at ${line.left.toFixed(0)}: missing or not whole (sheet ${line.width} x ${line.high} at ${line.edge})`]
            const [stroke] = found.splice(at, 1)
            const off = [stroke.left - line.left, stroke.top - line.top]
            // Drawn on an inserted PDF page that is gone: it stands at the end of what is left.
            if (format === 'pdf' && line.top > end && stroke.top <= end) off[1] = 0
            return off.some((value) => Math.abs(value) > 1.5) ? [`${long} px: drawn at ${line.top.toFixed(0)}, off by ${off.map((value) => value.toFixed(1))} (sheet ${line.width} x ${line.high} at ${line.edge})`] : []
          })
          ok(say('every line is whole and where it was drawn'), !wrong.length && !found.length, `${wrong.length} wrong; sheets at the presses ${lines.map(({ high }) => high)}; left over ${JSON.stringify(found.map(({ long, left, top }) => [Math.round(long), Math.round(left), Math.round(top)]))}; page ${ink.sourceHeight}, sheet ${(await sheet()).width.toFixed(0)} x ${(await sheet()).height.toFixed(0)}, inserted ${ink.strokes.filter(({ color }) => color === PUT).map(({ points }) => Math.round(points[0].y * ink.sourceHeight))}; ${await page.evaluate(() => JSON.stringify(window.__inkDropTrace.filter((reason) => reason !== 'down')))}; ${wrong.join('; ')}`)
        }
        const watchLines = () => page.evaluate(() => {
          window.__inkDropTrace = []; window.__lines = []
          const seen = (event) => {
            if (!event.target.closest?.('.lw-canvas-surface')) return
            const sheet = document.querySelector('.unified-paper').getBoundingClientRect()
            window.__lines.push({ x: event.clientX, left: event.clientX - sheet.left, top: event.clientY - sheet.top, width: Math.round(sheet.width), high: Math.round(sheet.height), edge: Math.round(sheet.left) })
          }
          window.__seenLines?.(); document.addEventListener('pointerdown', seen, true); window.__seenLines = () => document.removeEventListener('pointerdown', seen, true)
        })
        if (name === 'press-ready') {
          await until(async () => await tally(note).catch(() => '') === `${mine}/2/0`, 'inserted'); await sleep(1200)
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
        if (name === 'write-on' || name === 'write-redo') {
          const put = name === 'write-on' ? 0 : 2
          await until(async () => await tally(note).catch(() => '') === `${mine}/2/0`, 'inserted'); await sleep(1200)
          if (put) { await history('Control+z'); await until(async () => await tally(note).catch(() => '') === `${mine}/0/0`, 'undone'); await sleep(1200) }
          const cdp = await page.context().newCDPSession(page)
          await watchLines()
          const view = await page.locator('.unified-note-view').first().boundingBox()
          const [x, y] = [Math.round(view.x + view.width / 2 - 100), Math.round(view.y + 150)]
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
        if (name === 'slow') { await until(async () => await tally(note).catch(() => '') === `${mine}/2/0`, 'inserted'); inkWrites({ delay: 700 }) }
        if (name === 'slow-read') { await until(async () => await tally(note).catch(() => '') === `${mine}/2/0`, 'inserted'); await sleep(800); inkWrites({ read: 2500 }) }
        if (name.startsWith('button')) await undoByButton(); else await history('Control+z')
        if (name === 'draw-undo' && format === 'pdf') {
          const others = async () => JSON.stringify([fs.existsSync(at('Start.famd')), ...await Promise.all(names.filter((item) => item.note !== note).map((item) => tally(item.note)))])
          const apart = await others()
          await sleep(120); const drawnAt = await draw(); await sleep(6000)
          const [now, near] = [await tally(note), await others()]
          ok(say('undone, and no other note got the stroke drawn meanwhile'), now === `0/0/${heldOff ? 0 : 1}` && near === apart && !copies().length, `file ${now}; the others ${apart} -> ${near}`)
          if (now.endsWith('1')) await place(note, drawnAt)
        } else if (name === 'draw-undo') {
          await sleep(120); const drawnAt = await draw(); await holds('undone, the stroke drawn meanwhile is there', `${mine}/0/1`)
          await place(note, drawnAt)
        } else if (name === 'draw-waiting') {
          await history('Control+z'); await draw(); await holds('the key that waited did not take the stroke', `${mine}/0/1`)
        } else if (name === 'draw-quit') {
          // Straight away: a PDF note holds the pen off while it is opened again.
          const drawnAt = await draw()
          await quit(app, page); await stop(app, browser)
          ok(say(heldOff ? 'closed right after a press that was held off: nothing drawn, nothing written' : 'closed right after the stroke: it is in the file'), await tally(note) === `${mine}/0/${heldOff ? 0 : 1}` && !copies().some((entry) => entry.startsWith(note)), await tally(note))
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
        ok(say('ran to its end'), false, String(error?.stack ?? error).slice(0, 260))
        await page.keyboard.press('Escape').catch(() => {})
      } finally { inkWrites(null) }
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
process.exit(failed() || !count() ? 1 : 0)
