// An inserted note is taken out again (and brought back) in the real app: the ink of the page is then exactly what it was,
// with what was drawn meanwhile, and no conflict copy appears. The insertion writes the note's files itself while the open
// board holds the page from before; a late save of that board must not bring the old page back.
//   formats  md (`.md` + `.famd`), famd, fanote, pdf      pages  small, full (400 strokes)
//   key / button      Ctrl+Z, or "Rückgängig" in the message, right after the insertion or 4 s later (…-late)
//   draw-undo         a stroke right after Ctrl+Z, while the files are being written
//                     (a PDF note is opened again for it: the pen may be held off for that moment, but never writes in
//                     the note of the next tab)
//   draw-insert       a stroke as soon as the insertion is on the page, then Ctrl+Z (which takes that stroke) and once more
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

const CASES = ['key', 'key-late', 'button', 'button-late', 'draw-undo', 'draw-insert', 'slow', 'slow-read', 'typing', 'boxes']
const pick = (value, all) => (value ? value.split(',').filter((name) => all.includes(name)) : all)
const cases = pick(process.env.NOTE_INSERT_INK_CASES, CASES)
const rounds = Number(process.env.NOTE_INSERT_INK_ROUNDS) || 1

const run = async (format, size) => {
  const label = `${format} ${size > 100 ? 'full' : 'small'}`
  const profile = createProfile(`note-insert-ink-${format}-`, { diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote' })
  const names = Array.from({ length: rounds }, (_u, round) => cases.filter((name) => name !== 'boxes' || (format === 'md' && size < 100)).map((name) => ({ name, note: `Ziel ${name} ${round + 1}` }))).flat()
  const at = (name) => path.join(profile.vault, name)
  const write = (name, body, strokes, prose, textFields = []) => {
    if (prose) fs.writeFileSync(at(`${name}.md`), body)
    fs.writeFileSync(at(`${name}.famd`), serializeFamd(body, { ...emptyFamdPayload(AT), ...(format === 'pdf' && name !== 'Quelle' ? { pdfFrame: 2 } : {}), textFields, ...(name === 'Quelle' ? { worksheets: ['pic-1'] } : {}), ink: strokes.length ? inkOf(strokes) : null }, 'v1'))
  }
  write('Quelle', SOURCE, [wave(75, 178, 250, PUT), wave(75, 500, 160, PUT)], format !== 'famd')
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
  const strokes = async (note) => {
    const text = format === 'fanote' ? Buffer.from(await (await store.readFanoteFile(file(note))).archive.read('note.famd')).toString('utf8') : fs.readFileSync(file(note), 'utf8')
    return parseFamd(text).payload?.ink?.strokes ?? []
  }
  /** own/inserted/drawn */
  const tally = async (note) => { const list = await strokes(note); const n = (color) => list.filter((stroke) => stroke.color === color).length; return `${n(OWN)}/${n(PUT)}/${list.length - n(OWN) - n(PUT)}` }
  const copies = () => fs.readdirSync(profile.vault).filter((name) => /Konflikt|conflict/iu.test(name))
  const inkWrites = (order) => { const target = path.join(profile.configHome, 'ink-writes.json'); if (order) fs.writeFileSync(target, JSON.stringify(order)); else fs.rmSync(target, { force: true }) }

  const calls = path.join(profile.configHome, 'ink-calls.log')
  const app = launch(profile)
  let browser = null
  let page = null
  try {
    ({ browser, page } = await connect(app))
    await dismissNotices(page)
    await page.evaluate(() => { document.hasFocus = () => true; window.__inkExternalTrace = [] })
    const openFile = async (name) => {
      await clickFile(page, name)
      await until(() => page.locator('.note-tab.active').evaluateAll((tabs, wanted) => tabs.some((tab) => (tab.getAttribute('title') ?? '').replace(/\.[a-z]+$/u, '') === wanted), name), `${name} is the open note`, 20_000)
      if (format === 'pdf' && name !== 'Start') await until(() => page.locator('.pdf-note-page').count(), `${name} shows its pages`, 30_000)
      await sleep(900)
    }
    const pen = async () => {
      await page.locator('button[aria-label="Stift"]').first().click()
      await until(() => page.locator('.unified-note-view.is-inking').count(), 'pen mode')
      await sleep(500)
    }
    /** A short line where the pen layer is what the mouse meets. */
    const draw = async () => {
      const box = await page.locator('.unified-note-view').first().boundingBox()
      const [x, y] = [box.x + box.width / 2 - 100, box.y + 150]
      await until(() => page.evaluate(([left, top]) => Boolean(document.elementFromPoint(left, top)?.closest('.lw-canvas-surface')), [x, y]), 'the pen layer', 8000, 20)
      await page.mouse.move(x, y); await page.mouse.down()
      for (let step = 1; step <= 10; step += 1) await page.mouse.move(x + step * 7, y + step)
      await page.mouse.up()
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
        await insert()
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
          await sleep(120); await draw(); await sleep(6000)
          const [now, near] = [await tally(note), await others()]
          ok(say('undone, and no other note got the stroke drawn meanwhile'), /^0\/0\/[01]$/u.test(now) && near === apart && !copies().length, `file ${now}; the others ${apart} -> ${near}`)
        } else if (name === 'draw-undo') {
          await sleep(120); await draw(); await holds('undone, the stroke drawn meanwhile is there', `${mine}/0/1`)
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
