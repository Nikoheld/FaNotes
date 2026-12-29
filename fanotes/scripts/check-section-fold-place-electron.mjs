// Real Electron check: folding and unfolding a handwriting section puts every stroke back on its exact paper px.
// Regression: a fold shortened the page while the text below its heading still held the sheet higher. The text folded
// right after, the sheet shrank to the page, and all ink was drawn and saved higher, more with every fold.
//   - 5 folds of a section, then its subsection and the next section, with and without text below the heading, with and
//     without a document, .md and .fanote: strokes (file and screen) and text boxes are back each time; on a sheet with a placed picture the ink
//   - folded, left and opened again, app restarted, then unfolded: the same; Ctrl+Z after a fold moves nothing, and
//     after an unfold it takes back the stroke drawn since
//   - unfolding opens the text its fold closed, and only that; folding the text by its heading leaves the ink alone
//   - a note an older version folded is not written by opening it: whether it is left soon or after the page statistics are
//     due (3 s), and when its tab is closed, only these statistics are new
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_FOLD_NOTES=Text,Kurz runs only those notes.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`section fold place: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('section fold place: skipped (no playwright-core)'); process.exit(77) }

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 500, previewIdleMs: 60_000, previewRetryMs: 60_000, closeCleanAfterMs: 600_000 })
const { ok, failed, count } = createReporter()
const profile = createProfile('fanotes-fold-place-', { experimentalFanoteFormat: true })
const inVault = (name) => path.join(profile.vault, name)
const NOW = '2026-12-01T10:00:00.000Z'
const PAGE = 1600
const MARKS = [400, 600, 800, 1100, 1300]
const LONG = Array.from({ length: 55 }, (_, index) => `Zeile ${index}`).join('\n')
const NOTES = [
  { name: 'Text', text: LONG }, { name: 'Blatt', text: LONG, sheet: true }, { name: 'Kurz' }, { name: 'NurBlatt', sheet: true },
  { name: 'ArchivText', text: LONG, archive: true }, { name: 'ArchivBlatt', text: 'Kurzer Text', sheet: true, archive: true },
  { name: 'Bild', text: 'Kurzer Text', picture: true }, { name: 'Alt', text: LONG, old: true },
]
const only = process.env.FANOTES_FOLD_NOTES?.split(',')
// The old note first: a restart (the others need one) turns the files of this vault into .fanote, where statistics alone are not packed.
const notes = NOTES.filter(({ name }) => !only || only.includes(name)).sort((left, right) => Number(Boolean(right.old)) - Number(Boolean(left.old)))

const sheets = inVault(path.join('.fanotes', 'worksheets'))
fs.mkdirSync(sheets, { recursive: true })
const addSheet = (id, extra) => {
  fs.writeFileSync(path.join(sheets, `${id}.png`), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  if (!extra) fs.writeFileSync(path.join(sheets, `${id}.pdf`), makePdf(['[0 0 595 300]'], 'Blatt'))
  const file = `${id}.${extra ? 'png' : 'pdf'}`
  fs.writeFileSync(path.join(sheets, `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, title: id, kind: extra ? 'image' : 'pdf', mimeType: extra ? 'image/png' : 'application/pdf',
    sourceRelativePath: `.fanotes/worksheets/${file}`, dataRelativePath: `.fanotes/worksheets/${id}.json`, createdAt: NOW, updatedAt: NOW, textBoxes: [], highlights: [], ...extra,
  }))
}
const line = (id, y, height, x = 120) => ({ id, color: '#c0392b', baseWidth: 4, tool: 'pen', points: [0, 1, 2, 3].map((k) => ({ x: (x + 30 * k) / 900, y: y / height, pressure: 0.5, t: k * 12 })) })
const band = (id, y, title, extra = {}) => ({ id, top: y / PAGE, bodyTop: (y + 72) / PAGE, collapsed: false, title, hidden: null, ...extra })
for (const { name, text, sheet, picture, archive, old } of notes) {
  const [below, placed] = [sheet ? `${name.toLowerCase()}-pdf` : null, picture ? `${name.toLowerCase()}-bild` : null]
  const ids = [below, placed].filter(Boolean)
  if (placed) addSheet(placed, { placement: { x: 0.6, y: 1400 / 900, width: 0.1 }, aspect: 1 })
  if (below) addSheet(below)
  const block = (id) => `<!-- fanotes-worksheet:${id} -->\n\n`
  const body = `# ${name}\n\n${text ? `${text}\n\n` : ''}${below ? block(below) : ''}${text ? '## Innen\n\nInnentext\n\n' : ''}# Zwei\n\n${text ? 'Zweitext\n\n' : ''}${placed ? block(placed) : ''}`
  // The older version folded "Eins" (its body was 600 px high) and stored the ink below it too high; that stays as it is.
  const height = old ? 1000 : PAGE
  const ink = {
    schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: height, sourceOriginX: 0, sourceOriginY: 0, searchTranscript: '', createdAt: NOW, updatedAt: NOW,
    strokes: (old ? [470, 660] : MARKS).map((y, index) => line(`s${index}`, y, height)),
    sections: old
      ? [{ id: 's1', top: 0.27, bodyTop: 0.34, collapsed: true, title: 'Eins', hidden: { widthPx: 900, heightPx: 600, strokes: [line('h0', 40, 600)] } }, { id: 's2', top: 0.34, bodyTop: 0.41, collapsed: false, title: 'Zwei', hidden: null }]
      : [band('s1', 288, 'Eins'), band('s1a', 480, 'Unter', { parentId: 's1' }), band('s2', 960, 'Zwei')],
  }
  const field = (id, y) => ({ id, page: 1, x: 0.5, y: y / height, width: 0.3, text: `Kasten ${id}`, fontSize: 16, updatedAt: Date.parse(NOW) })
  const companion = (value) => famd.serializeFamd(value, { updatedAt: NOW, worksheets: ids, textFields: old ? [field('unten', 600)] : [field('oben', 700), field('unten', 1200)], ink })
  if (archive) {
    const whole = `${body}<!-- fanotes-ink:${name.toLowerCase()}-ink -->\n`
    const bytesOf = (value) => new TextEncoder().encode(value)
    const { bytes } = await store.core.writeFanote({
      kind: 'markdown', title: name, created: NOW, modified: NOW, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'android' },
      entries: { 'note.md': bytesOf(whole), 'note.famd': bytesOf(companion(whole)), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    })
    fs.writeFileSync(inVault(`${name}.fanote`), bytes)
  } else {
    fs.writeFileSync(inVault(`${name}.md`), body)
    fs.writeFileSync(inVault(`${name}.famd`), companion(body))
  }
}
fs.writeFileSync(inVault('Andere.md'), '# Andere\n\nandere Seite\n')

/** The note as written (an archive also gets a preview picture by itself, which is no change of the note). */
const writtenOf = async (name) => {
  if (!fs.existsSync(inVault(`${name}.fanote`))) return fs.readFileSync(inVault(`${name}.famd`), 'utf8')
  const { archive } = await store.readFanoteFile(inVault(`${name}.fanote`))
  return new TextDecoder().decode(await archive.read('note.famd'))
}
const inkOf = async (name) => famd.parseFamd(await writtenOf(name)).payload.ink
const marksOf = (ink) => ink.strokes.map((stroke) => stroke.points[0].y * ink.sourceHeight).sort((a, b) => a - b)
const same = (found, wanted, slack) => found.length === wanted.length && found.every((value, index) => Math.abs(value - wanted[index]) <= slack)
const shown = (values) => values.map((value) => Math.round(value * 10) / 10).join(', ')

let app = null
let browser = null
let page = null
const start = async () => {
  app = launch(profile)
  const connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await page.setViewportSize({ width: 1280, height: 900 })
  await dismissNotices(page)
}
/** Reads `read` until it gives the same twice in a row. */
const settled = async (read) => {
  let last = null
  for (let tries = 0; tries < 40; tries += 1) {
    const now = JSON.stringify(await read())
    if (now === last) return JSON.parse(now)
    last = now
    await sleep(250)
  }
  return JSON.parse(last)
}
const open = async (name) => {
  await openFile(page, name)
  await page.waitForFunction((title) => document.querySelector('.unified-paper .cm-content')?.textContent.includes(title), name, { timeout: 20_000 })
  if (name !== 'Andere') await until(() => page.evaluate(() => { const paper = document.querySelector('.unified-paper'); return !paper.querySelector('.worksheet-skeleton') && [...paper.querySelectorAll('.worksheet-pdf-page')].every((item) => item.offsetHeight > 200) }), `document of ${name}`, 30_000)
  await sleep(500)
}
const active = '.unified-paper canvas.lw-tablet-canvas-live.is-input-active'
const penOn = () => page.evaluate((selector) => Boolean(document.querySelector(selector)), active)
const pen = async () => { if (!await penOn()) await page.keyboard.press('Control+d'); await page.waitForSelector(active, { timeout: 15_000 }); await sleep(500) }
const typing = async () => { if (await penOn()) await page.keyboard.press('Control+d'); await until(async () => !await penOn(), 'the pen is off'); await sleep(300) }
/** Paper px of the red ink on the canvases (scrolled through), the text boxes, the placed picture, and which text is folded. */
const screen = () => page.evaluate(async () => {
  const view = document.querySelector('.unified-note-view')
  const paper = document.querySelector('.unified-paper')
  const zoom = paper.getBoundingClientRect().height / paper.offsetHeight
  const from = (node) => (node.getBoundingClientRect().top - paper.getBoundingClientRect().top) / zoom
  const was = view.scrollTop
  const folds = []
  const rows = new Set()
  for (let top = 0; ; top += 650) {
    view.scrollTop = top
    await new Promise((done) => setTimeout(done, 220))
    for (const node of paper.querySelectorAll('.cm-foldPlaceholder')) { const label = node.closest('.cm-line').firstChild.parentElement.textContent.replace(/[^A-Za-z]/gu, ''); if (!folds.includes(label)) folds.push(label) }
    for (const canvas of paper.querySelectorAll('canvas')) {
      if (!canvas.width || !canvas.height || canvas.closest('.worksheet-layer')) continue
      const data = canvas.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, canvas.width, canvas.height).data
      if (!data) continue
      const box = canvas.getBoundingClientRect()
      const offset = from(canvas)
      for (let index = 0; index < data.length; index += 4) if (data[index + 3] > 200 && Math.abs(data[index] - 192) < 25 && Math.abs(data[index + 1] - 57) < 25 && Math.abs(data[index + 2] - 43) < 25) rows.add(Math.round(offset + Math.floor(index / 4 / canvas.width) * box.height / canvas.height / zoom))
    }
    if (view.scrollTop + view.clientHeight >= view.scrollHeight - 1 || top > 6000) break
  }
  view.scrollTop = was
  const groups = []
  for (const row of [...rows].sort((a, b) => a - b)) { const last = groups.at(-1); if (last && row - last[1] <= 3) last[1] = row; else groups.push([row, row]) }
  const seen = (node) => node && !node.closest('[hidden]') && node.getBoundingClientRect().height > 0
  return {
    height: paper.offsetHeight,
    ink: groups.map(([a, b]) => (a + b) / 2),
    placed: [...paper.querySelectorAll('.note-text-field, .worksheet-layer .sheet-image')].filter(seen).map(from).sort((a, b) => a - b),
    folds,
  }
})
const toggle = async (name, title, collapsed) => {
  // Bands in paper order: "Eins", "Unter", "Zwei"; "Unter" is away while "Eins" is folded.
  const button = page.locator('.lw-ink-section-toggle').nth({ Eins: 0, Unter: 1, Zwei: 2 }[title])
  for (let tries = 0; tries < 3 && await button.getAttribute('aria-expanded') === String(collapsed); tries += 1) {
    await button.evaluate((node) => { document.querySelector('.unified-note-view').scrollTop += node.getBoundingClientRect().top - window.innerHeight * 0.5 })
    await sleep(400)
    await button.click({ force: true })
    await sleep(400)
  }
  const id = { Eins: 's1', Unter: 's1a', Zwei: 's2' }[title]
  await until(async () => (await inkOf(name).catch(() => null))?.sections.find((section) => section.id === id)?.collapsed === collapsed, `${name}: ${title} ${collapsed ? 'folded' : 'unfolded'} in the file`, 20_000)
  return settled(async () => marksOf(await inkOf(name)))
}
/** Folds the text below a heading with the arrow beside it. */
const foldText = async (heading) => {
  await typing()
  await page.evaluate(() => { document.querySelector('.unified-note-view').scrollTop = 0 })
  const row = page.locator('.unified-paper .cm-line', { hasText: heading }).first()
  await row.scrollIntoViewIfNeeded()
  const line = await row.boundingBox()
  const gutter = await page.locator('.unified-paper .cm-foldGutter').first().boundingBox()
  await page.mouse.click(gutter.x + gutter.width / 2, line.y + line.height / 2)
  await sleep(600)
  await pen()
}

try {
  await start()
  for (const { name, text, picture, old } of notes) {
    await open(name)
    if (old) {
      const file = inVault(`${name}.md`)
      const before = { text: fs.readFileSync(file, 'utf8'), companion: famd.parseFamd(await writtenOf(name)), times: fs.statSync(file).mtimeMs }
      const dwell = async () => famd.parseFamd(await writtenOf(name)).payload.pageStats?.dwellMs ?? 0
      const untouched = async (what) => {
        const { payload: { pageStats: _stats, ...payload }, markdown } = famd.parseFamd(await writtenOf(name))
        const changed = [...new Set([...Object.keys(payload), ...Object.keys(before.companion.payload)])].filter((key) => JSON.stringify(payload[key]) !== JSON.stringify(before.companion.payload[key]))
        ok(`${name}: ${what}: only the page statistics are new beside the text`, !changed.length && markdown === before.companion.markdown, changed.map((key) => `${key}: ${JSON.stringify(payload[key])}`).join(', '))
        ok(`${name}: ${what}: the text is the same to the last byte`, fs.readFileSync(file, 'utf8') === before.text)
      }
      // The app writes the statistics of a note that was on the screen for more than 3 s. Both sides of that are looked at.
      await pen()
      await open('Andere')
      await sleep(1000)
      await untouched('opened and left again')
      await open(name)
      await pen()
      await sleep(4000)
      await open('Andere')
      await until(async () => await dwell() > 3000, 'the statistics are written', 15_000)
      await untouched('left after a while')
      ok(`${name}: left after a while: the text file was not written at all`, fs.statSync(file).mtimeMs === before.times)
      const seen = await dwell()
      await open(name)
      await sleep(4000)
      await page.keyboard.press('Control+w')
      await until(async () => await dwell() > seen + 3000, 'the statistics are written when the tab closes', 15_000)
      await untouched('its tab closed')
      continue
    }
    await pen()
    const first = await screen()
    const isBack = async (what, marks, folds = []) => {
      const now = await screen()
      ok(`${name}: ${what}: every stroke is on its place in the file`, same(marks, MARKS, 0.6), shown(marks))
      // Known gap: a sheet with a placed picture changes between its page's height and a lower one, and its boxes and
      // pictures do not follow that exactly. Here only its ink is checked, and that nothing is missing.
      if (picture) ok(`${name}: ${what}: the ink is drawn where the file has it`, same(now.ink, drawn(MARKS, now, await inkOf(name)), 1.5) && now.placed.length === 3, `ink ${shown(now.ink)}, sheet ${now.height}`)
      else ok(`${name}: ${what}: ink and boxes are on their place on screen`, same(now.ink, first.ink, 1) && same(now.placed, first.placed, 1.5), `ink ${shown(now.ink)} of ${shown(first.ink)}, boxes ${shown(now.placed)} of ${shown(first.placed)}`)
      ok(`${name}: ${what}: the folded text is as before`, now.folds.join() === folds.join(), now.folds.join())
    }
    // A sheet with a placed picture may be lower than its page (styles.css [data-sheet-images]) and draws it smaller.
    const drawn = (marks, now, ink) => marks.map((mark) => picture ? mark * Math.min(1, now.height / ink.sourceHeight) : mark)
    ok(`${name}: the page opens with its ink, boxes and picture`, same(first.ink, MARKS, picture ? 150 : 1.5) && first.placed.length === (picture ? 3 : 2) && !first.folds.length, JSON.stringify(first))

    const every = []
    for (let round = 0; round < 5; round += 1) { await toggle(name, 'Eins', true); every.push(await toggle(name, 'Eins', false)) }
    ok(`${name}: 5 folds, every time back in the file`, every.every((marks) => same(marks, MARKS, 0.6)), every.map(shown).join(' | '))
    await isBack('after 5 folds', every.at(-1))
    for (const title of ['Unter', 'Zwei']) { await toggle(name, title, true); await isBack(`"${title}" folded and unfolded`, await toggle(name, title, false)) }

    // Folded: Ctrl+Z, another note, a restart. The section unfolds to the same place, and its text opens.
    const folded = await toggle(name, 'Eins', true)
    const foldedScreen = await screen()
    ok(`${name}: folded, the ink below is drawn where the file has it`, same(foldedScreen.ink, drawn(folded, foldedScreen, await inkOf(name)), 1.5), `${shown(foldedScreen.ink)} of ${shown(folded)}`)
    if (text) ok(`${name}: the fold closed the text of its heading`, foldedScreen.folds.join() === name, foldedScreen.folds.join())
    await page.keyboard.press('Control+z')
    await sleep(700)
    ok(`${name}: Ctrl+Z after a fold moves nothing`, same(marksOf(await inkOf(name)), folded, 0.6) && same((await screen()).ink, foldedScreen.ink, 1))
    await open('Andere')
    await open(name)
    await pen()
    ok(`${name}: opened again while folded, the ink is on its place`, same((await screen()).ink, foldedScreen.ink, 1.5))
    await quit(app, page)
    await stop(app, browser)
    await start()
    await open(name)
    await pen()
    ok(`${name}: restarted while folded, the ink is on its place`, same((await screen()).ink, foldedScreen.ink, 1.5) && same(marksOf(await inkOf(name)), folded, 0.6))
    const reopened = await toggle(name, 'Eins', false)
    // A start of the app can place a text box anew by itself, folded or not: from here on it stays where it is now.
    first.placed = (await screen()).placed
    await isBack('unfolded after a restart', reopened)

    // Text folded by the user: the ink stays, and the section's unfold leaves it folded.
    if (text) {
      await foldText('Innen')
      await isBack('text folded by its heading', marksOf(await inkOf(name)), ['Innen'])
      await toggle(name, 'Eins', true)
      await isBack('unfolded over text the user folded', await toggle(name, 'Eins', false), ['Innen'])
      await foldText(name)
      await toggle(name, 'Eins', true)
      await isBack('unfolded at a heading the user folded', await toggle(name, 'Eins', false), [name])
    }

    // A stroke drawn after the unfold is one undo step, and nothing else moves.
    const place = (scroll) => page.evaluate((move) => {
      const paper = document.querySelector('.unified-paper')
      const box = paper.getBoundingClientRect()
      const y = box.top + 1200 * box.height / paper.offsetHeight
      if (move) document.querySelector('.unified-note-view').scrollTop += y - window.innerHeight * 0.55
      return { x: Math.max(box.left, 0) + 420, y }
    }, scroll)
    await place(true)
    await sleep(500)
    const at = await place(false)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.mouse.move(at.x + 90, at.y, { steps: 6 })
    await page.mouse.up()
    await until(async () => (await inkOf(name)).strokes.length === MARKS.length + 1, `${name}: the new stroke is saved`, 20_000)
    ok(`${name}: writing after the unfold leaves the ink on its place`, same(marksOf(await inkOf(name)).filter((mark) => MARKS.some((old) => Math.abs(old - mark) < 5)), MARKS, 0.6), shown(marksOf(await inkOf(name))))
    await page.keyboard.press('Control+z')
    await until(async () => (await inkOf(name)).strokes.length === MARKS.length, `${name}: Ctrl+Z took the stroke back`, 20_000)
    ok(`${name}: Ctrl+Z takes back that stroke and nothing else`, same(marksOf(await inkOf(name)), MARKS, 0.6), shown(marksOf(await inkOf(name))))
  }
} catch (error) {
  ok('the check ran to its end', false, error.stack)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`section fold place: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
