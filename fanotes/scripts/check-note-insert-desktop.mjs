// Real Electron check for "Notiz einfügen" (Electron under Xvfb, temp profile, synthetic vault):
//   - a note with text, ink beside the text, a picture and a text box goes into a typed note that has its own ink: below
//     everything, every mark at the same distance from its line as in the source, the source files byte for byte as before
//   - Ctrl+Z takes it back in one step, Ctrl+Shift+Z brings it back, with the text editor and with the pen open; older typing
//     is undone only after it; saved, closed and reopened it is the same
//   - the same note twice, a note into itself, a .fanote from the disk dropped on the page (insert or open), damaged files
//   - an inserted text box open in its editor: undo of the insertion takes it along, or is refused once it was typed in;
//     Ctrl+Z in the box never reaches the insertion
//   - a PDF note into a typed note, a typed note and a PDF note into a PDF note (after a page, at the end), undo and redo
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SHOTS=<folder> keeps screenshots.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile as clickFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`note insert desktop: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('note insert desktop: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(77)
}

const { ok, failed, count } = createReporter()
const shots = process.env.FANOTES_SHOTS
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const profile = createProfile('note-insert-')
const inVault = (...parts) => path.join(profile.vault, ...parts)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')
const AT = '2026-12-01T10:00:00.000Z'
const wave = (x, y, width, color = '#c0392b', brush = 'fineliner') => ({ color, baseWidth: 3.5, pressureEnabled: false, brush, points: Array.from({ length: 30 }, (_u, k) => ({ x: (x + (width * k) / 29) / 900, y: (y + Math.sin(k / 3) * 2) / 1273, t: k * 8, pressure: 0.5 })) })
const inkOf = (strokes, paperStyle = 'lines') => ({ schemaVersion: 1, title: 'Handschrift', paperStyle, sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes })
const box = (id, text, y, extra = {}) => ({ id, page: 1, x: 0.55, y: y / 1273, width: 0.3, text, fontSize: 16, color: '#1d4ed8', updatedAt: 1760000000000, aspect: 1273 / 900, ...extra })
const worksheet = (id, placement) => ({ schemaVersion: 1, id, title: 'Bild', kind: 'image', mimeType: 'image/png', sourceRelativePath: `.fanotes/worksheets/${id}.png`, dataRelativePath: `.fanotes/worksheets/${id}.json`, createdAt: AT, updatedAt: AT, textBoxes: [], highlights: [], placement, aspect: 1 })
const writeNote = (name, body, payload = {}) => {
  fs.mkdirSync(path.dirname(inVault(name)), { recursive: true })
  if (!name.endsWith('.famd')) fs.writeFileSync(inVault(name), body)
  fs.writeFileSync(inVault(name.replace(/\.(?:md|pdf)$/u, '.famd')), famd.serializeFamd(body, { ...famd.emptyFamdPayload(AT), ...payload }, 'v1'))
}

const SOURCE = '# Quelle\n\nDiese Zeile ist rot unterstrichen.\n\n- erster Punkt\n- zweiter Punkt\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nFormel $a^2+b^2=c^2$ und [Nachbar](Nachbar.md).\n\nLetzte Zeile der Quelle.\n\n<!-- fanotes-worksheet:pic-1 -->\n<!-- fanotes-ink:quelle-ink -->\n'
fs.mkdirSync(inVault('.fanotes', 'worksheets'), { recursive: true })
fs.writeFileSync(inVault('.fanotes', 'worksheets', 'pic-1.png'), PNG)
fs.writeFileSync(inVault('.fanotes', 'worksheets', 'pic-1.json'), JSON.stringify(worksheet('pic-1', { x: 0.6, y: 0.35, width: 0.2 })))
writeNote('Fach/Nachbar.md', '# Nachbar\n\nHier.\n')
writeNote('Fach/Quelle.md', SOURCE, { worksheets: ['pic-1'], ink: inkOf([wave(75, 178, 250), wave(560, 600, 160, '#16a34a')]), textFields: [box('tf-quelle', 'Textfeld aus der **Quelle**', 250)] })
const TARGET = '# Ziel\n\nEigener Text.\n\n<!-- fanotes-ink:ziel-ink -->\n'
writeNote('Ziel.md', TARGET, { ink: inkOf([wave(100, 420, 300, '#111827')]), textFields: [box('tf-ziel', 'Eigenes Textfeld', 300)] })
writeNote('Leer.md', '')
const skript = makePdf(['[0 0 595 842]', '[0 0 595 842]', '[0 0 842 595]'], 'Skript')
fs.writeFileSync(inVault('Skript.pdf'), skript)
const pdfInk = (strokes) => ({ ...inkOf(strokes, 'blank'), sourceWidth: 900, sourceHeight: 3600 })
fs.writeFileSync(inVault('Skript.famd'), famd.serializeFamd('', { ...famd.emptyFamdPayload(AT), pdfFrame: 2, textFields: [{ id: 'tf-2', page: 2, x: 0.2, y: 0.3, width: 0.4, text: 'Seite zwei', fontSize: 16, updatedAt: 1760000000000 }, { id: 'tf-3', page: 3, x: 0.2, y: 0.3, width: 0.4, text: 'Seite drei', fontSize: 16, updatedAt: 1760000000000 }] }, 'v1'))
const blatt = makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Blatt')
fs.writeFileSync(inVault('Blatt.pdf'), blatt)
fs.writeFileSync(inVault('Blatt.famd'), famd.serializeFamd('', { ...famd.emptyFamdPayload(AT), pdfFrame: 2, textFields: [{ id: 'tf-2', page: 2, x: 0.25, y: 0.4, width: 0.4, text: 'Auf Blatt zwei', fontSize: 16, updatedAt: 1760000000000 }] }, 'v1'))

const encode = (value) => new TextEncoder().encode(value)
const OUTSIDE = '# Von aussen\n\nText aus einer Datei.\n'
const outside = path.join(profile.temporary, 'Von aussen.fanote')
fs.writeFileSync(outside, (await store.core.writeFanote({
  kind: 'markdown', title: 'Von aussen', created: AT, modified: AT, generator: store.generatorFor('1.0.0', 'linux'), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  entries: { 'note.md': encode(OUTSIDE), 'note.famd': encode(famd.serializeFamd(OUTSIDE, { ...famd.emptyFamdPayload(AT), ink: inkOf([wave(75, 178, 200, '#7c3aed')]) }, 'v1')), 'preview.pdf': store.placeholderPreviewPdf() },
})).bytes)
const broken = path.join(profile.temporary, 'Kaputt.fanote')
fs.writeFileSync(broken, fs.readFileSync(outside).subarray(0, 900))

const sources = ['Fach/Quelle.md', 'Fach/Quelle.famd', '.fanotes/worksheets/pic-1.png', '.fanotes/worksheets/pic-1.json', 'Blatt.pdf', 'Blatt.famd']
const hashes = () => JSON.stringify(sources.map((name) => sha(fs.readFileSync(inVault(...name.split('/'))))))
let before = hashes()
/** Which source changed since `kept` was taken, and what in it: the fields of a note's data, else only the name. */
const keep = () => sources.map((name) => fs.readFileSync(inVault(...name.split('/'))))
const changes = (kept) => sources.flatMap((name, index) => {
  const now = fs.readFileSync(inVault(...name.split('/')))
  if (now.equals(kept[index])) return []
  if (!name.endsWith('.famd')) return [name]
  const [a, b] = [kept[index], now].map((bytes) => famd.parseFamd(bytes.toString('utf8')).payload)
  const differ = (x, y, at) => [...new Set([...Object.keys(x ?? {}), ...Object.keys(y ?? {})])].filter((key) => JSON.stringify(x?.[key]) !== JSON.stringify(y?.[key])).map((key) => `${at}${key}: ${JSON.stringify(x?.[key])?.slice(0, 90)} -> ${JSON.stringify(y?.[key])?.slice(0, 90)}`)
  return [`${name} ${JSON.stringify([...differ(a, b, '').filter((line) => !line.startsWith('ink:')), ...differ(a.ink, b.ink, 'ink.')])}`]
})
let kept = keep()
/** A source that was the open note is saved once more when it is left (its statistics). What it is then has to stay. */
const sourcesSaved = async (open) => {
  let last = ''
  let calm = 0
  await until(() => { const now = hashes(); calm = now === last ? calm + 1 : 0; last = now; return Promise.resolve(calm >= 12) }, 'the source saved', 20_000)
  console.log(`     saved as the open note: ${changes(open).join(' | ') || 'nothing more'}`)
  before = hashes()
  kept = keep()
}
const outsideBefore = sha(fs.readFileSync(outside))
const payload = (name) => famd.parseFamd(fs.readFileSync(inVault(name), 'utf8')).payload
const text = (name) => fs.readFileSync(inVault(name), 'utf8')
const sheetIds = () => fs.readdirSync(inVault('.fanotes', 'worksheets')).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).sort()

/** Place of a text line on the sheet, in paper px. */
const lineTop = (page, wanted, last = false) => page.evaluate(([needle, fromEnd]) => {
  const paper = document.querySelector('.unified-paper')
  const lines = [...paper.querySelectorAll('.markdown-editor:not(.is-embedded) .cm-line')].filter((node) => node.textContent.includes(needle))
  const line = fromEnd ? lines.at(-1) : lines[0]
  if (!line) return null
  const frame = paper.getBoundingClientRect()
  return (line.getBoundingClientRect().top - frame.top) / (frame.width / paper.offsetWidth)
}, [wanted, last])
const placeOf = (page, selector) => page.evaluate((query) => {
  const paper = document.querySelector('.unified-paper')
  const node = [...paper.querySelectorAll(query)].at(-1)
  if (!node) return null
  const frame = paper.getBoundingClientRect()
  const zoom = frame.width / paper.offsetWidth
  const rect = node.getBoundingClientRect()
  return { x: (rect.left - frame.left) / zoom, y: (rect.top - frame.top) / zoom, width: rect.width / zoom }
}, selector)
/** Where a line of this colour is drawn on the sheet now, in paper px (read from the ink canvases, not from the file). */
const drawnAt = (page, colour) => page.evaluate((wanted) => {
  const paper = document.querySelector('.unified-paper')
  const frame = paper.getBoundingClientRect()
  const zoom = frame.width / paper.offsetWidth
  let sum = 0
  let count = 0
  for (const canvas of paper.querySelectorAll('canvas')) {
    if (!canvas.width || !canvas.height) continue
    let data
    try { data = canvas.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, canvas.width, canvas.height).data } catch { continue }
    if (!data) continue
    const box = canvas.getBoundingClientRect()
    for (let at = 0; at < data.length; at += 4) {
      if (data[at + 3] < 200 || Math.abs(data[at] - wanted[0]) > 24 || Math.abs(data[at + 1] - wanted[1]) > 24 || Math.abs(data[at + 2] - wanted[2]) > 24) continue
      sum += (box.top - frame.top + Math.floor(at / 4 / canvas.width) * box.height / canvas.height) / zoom
      count += 1
    }
  }
  return count > 20 ? sum / count : null
}, colour)
const RED = [192, 57, 43]
const GREEN = [22, 163, 74]
const BLACK = [17, 24, 39]
const strokeTops = (name) => (payload(name).ink?.strokes ?? []).map((stroke) => ({ color: stroke.color, y: stroke.points[0].y * payload(name).ink.sourceHeight, x: stroke.points[0].x * payload(name).ink.sourceWidth }))
const shot = async (page, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }
const close = (a, b, slack = 1.5) => a !== null && b !== null && Math.abs(a - b) <= slack
const openDialog = async (page) => {
  await page.locator('.menu-trigger[aria-label="Weitere Notizaktionen"]').first().click()
  await page.locator('.editor-more-menu button', { hasText: 'Notiz einfügen' }).click()
  await page.locator('.insert-note-dialog').waitFor({ state: 'visible' })
}
const dialogGone = (page) => until(async () => {
  // Read at once: `innerText()` would wait 30 s for a line that went with its dialog, longer than the message stands.
  const [error] = await page.locator('.insert-note-status.is-error').allInnerTexts()
  if (error) throw new Error(`insertion refused: ${error}`)
  return await page.locator('.insert-note-dialog').count() === 0
}, 'insert dialog closed', 60_000)
/** Opens a note and waits until it is the open one: the note before may show the same lines, so a line alone does not tell. */
const openFile = async (page, name, folder = null) => {
  await clickFile(page, name, folder)
  await until(() => page.locator('.note-tab.active').evaluateAll((tabs, wanted) => tabs.some((tab) => (tab.getAttribute('title') ?? '').split('/').pop().replace(/\.[a-z]+$/u, '') === wanted), name), `${name} is the open note`, 20_000)
}
const insertNamed = async (page, query) => {
  await openDialog(page)
  await page.locator('.insert-note-dialog input[type="search"]').fill(query)
  await page.keyboard.press('Enter')
  await dialogGone(page)
}
const sendFile = (page, file, selector = '.unified-paper') => page.evaluate(async ({ selector: query }) => {
  const input = document.getElementById('__note-insert-file')
  const transfer = new DataTransfer()
  transfer.items.add(input.files[0])
  document.querySelector(query).dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true, clientX: 600, clientY: 500 }))
}, { selector })
/** A real file of the disk behind the dropped File (its path is what the app reads). */
const dropFile = async (page, file) => {
  await page.evaluate(() => { document.getElementById('__note-insert-file')?.remove(); const input = document.createElement('input'); input.type = 'file'; input.id = '__note-insert-file'; input.style.display = 'none'; document.body.append(input) })
  // The browser's own call keeps the path; setInputFiles over a remote connection hands over the bytes only.
  const cdp = await page.context().newCDPSession(page)
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__note-insert-file' })
  await cdp.send('DOM.setFileInputFiles', { files: [file], nodeId })
  await cdp.detach()
  await sendFile(page, file)
}

let app = launch(profile)
/** One part of the flow. When it fails the parts after it still run, from a closed dialog and the text editor. */
const section = async (name, run) => {
  if (process.env.FANOTES_SECTION && !name.includes(process.env.FANOTES_SECTION)) return
  try { await run() } catch (error) {
    ok(`${name}: ran to its end`, false, error?.stack ?? error)
    const page = browser?.contexts()[0]?.pages()[0]
    if (!page) throw error
    await shot(page, `failure-${name.replace(/[^a-z0-9]+/giu, '-')}`).catch(() => {})
    await page.keyboard.press('Escape').catch(() => {})
    await page.locator('button[aria-label="Tastatur"]').first().click({ timeout: 2000 }).catch(() => {})
  }
}
let browser = null
const pageErrors = []
try {
  let page = null
  const connectApp = async () => {
    ({ browser, page } = await connect(app))
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.setViewportSize({ width: 1380, height: 950 }).catch(() => {})
    await dismissNotices(page)
  }
  await connectApp()

  // ---- what the source looks like ------------------------------------------------------------------------------
  await openFile(page, 'Quelle', 'Fach')
  await until(() => lineTop(page, 'rot unterstrichen'), 'source text')
  await until(() => page.locator('.note-text-field').count(), 'source text box')
  await until(() => page.locator('.worksheet-layer.is-floating').count(), 'source picture')
  await sleep(700)
  const there = { line: await lineTop(page, 'rot unterstrichen'), last: await lineTop(page, 'Letzte Zeile'), field: await placeOf(page, '.note-text-field'), picture: await placeOf(page, '.worksheet-page.sheet-image.is-floating') }
  there.red = await drawnAt(page, RED)
  there.green = await drawnAt(page, GREEN)
  await shot(page, '01-source')

  // ---- into a typed note ---------------------------------------------------------------------------------------
  await openFile(page, 'Ziel')
  await until(() => lineTop(page, 'Eigener Text'), 'target text')
  await sourcesSaved(kept)
  await page.locator('.cm-line', { hasText: 'Eigener Text.' }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Getippt.')
  const ownInk = await drawnAt(page, BLACK)
  await openDialog(page)
  await shot(page, '02-dialog')
  ok('the list offers the notes of the vault, the open one marked', await page.locator('.insert-note-dialog [role="option"]').count() >= 6 && /diese Notiz/u.test(await page.locator('.insert-note-dialog [role="listbox"]').innerText()))
  await page.keyboard.type('quelle')
  ok('typing filters the list', await page.locator('.insert-note-dialog [role="option"]').count() === 1)
  await page.keyboard.press('Enter')
  await dialogGone(page)
  await until(() => lineTop(page, 'rot unterstrichen'), 'inserted text')
  await until(() => page.locator('.note-text-field').count().then((n) => n === 2), 'inserted text box')
  await until(() => page.locator('.worksheet-layer.is-floating').count().then((n) => n === 1), 'inserted picture')
  await sleep(600)
  const typedText = text('Ziel.md')
  ok('the note keeps its own text in front, with what was typed a moment before', typedText.startsWith('# Ziel\n\nEigener Text.') && typedText.includes('Getippt.') && typedText.indexOf('Getippt.') < typedText.indexOf('# Quelle'), JSON.stringify(typedText.slice(0, 160)))
  const here = { line: await lineTop(page, 'rot unterstrichen'), last: await lineTop(page, 'Letzte Zeile'), field: await placeOf(page, '.note-text-field'), picture: await placeOf(page, '.worksheet-page.sheet-image.is-floating') }
  here.red = await drawnAt(page, RED)
  here.green = await drawnAt(page, GREEN)
  const red = strokeTops('Ziel.famd').find((stroke) => stroke.color === '#c0392b')
  ok('the red line is drawn as far from its sentence as in the source', close((here.red ?? NaN) - here.line, there.red - there.line), `${here.red - here.line} vs ${there.red - there.line}`)
  ok('ink further down is too', close((here.green ?? NaN) - here.line, there.green - there.line), `${here.green - here.line} vs ${there.green - there.line}`)
  ok('text box and picture keep their distance and width', close(here.field.y - here.line, there.field.y - there.line) && close(here.field.width, there.field.width) && close(here.picture.y - here.line, there.picture.y - there.line) && close(here.picture.x, there.picture.x), JSON.stringify({ here, there }))
  ok('the inserted part starts below the ink of the note', await lineTop(page, 'Quelle') > 422, String(await lineTop(page, 'Quelle')))
  const blackNow = await drawnAt(page, BLACK)
  ok('the note\'s own ink is drawn where it was', close(blackNow, ownInk), `${blackNow} vs ${ownInk}`)
  ok('a link is written so that it still opens the neighbour of the source', typedText.includes('](/Fach/Nachbar.md)'), typedText.match(/\[Nachbar\][^\s]*/u)?.[0])
  ok('the picture has a file of its own', sheetIds().length === 2 && typedText.includes('fanotes-worksheet:') && !typedText.includes('fanotes-worksheet:pic-1'))
  ok('the source files are byte for byte as before', hashes() === before, changes(kept).join(' | '))
  await shot(page, '03-inserted')
  await page.evaluate(() => { const view = document.querySelector('.unified-note-view'); view.scrollTop = 0 })
  await sleep(250)
  await shot(page, '04-inserted-top')

  // ---- undo and redo, text editor ----------------------------------------------------------------------------------
  await page.locator('.cm-line', { hasText: 'Letzte Zeile der Quelle' }).first().click()
  await page.keyboard.type('X')
  await page.keyboard.press('Control+z')
  await until(() => lineTop(page, 'Letzte Zeile der Quelle.').then((value) => value !== null), 'typed letter undone')
  ok('typing after the insertion is undone first', text('Ziel.md').includes('# Quelle') && await lineTop(page, 'rot unterstrichen') !== null)
  await page.keyboard.press('Control+z')
  await until(() => lineTop(page, 'rot unterstrichen').then((value) => value === null), 'insertion undone')
  await until(() => page.locator('.note-text-field').count().then((n) => n === 1), 'text box gone')
  await until(() => page.locator('.worksheet-layer').count().then((n) => n === 0), 'picture gone')
  const undone = payload('Ziel.famd')
  ok('one Ctrl+Z takes text, ink, text box and picture back', !text('Ziel.md').includes('Quelle') && undone.ink.strokes.length === 1 && undone.textFields.length === 1, JSON.stringify(text('Ziel.md')))
  ok('what was typed before stays', text('Ziel.md').includes('Getippt.'))
  await page.keyboard.press('Control+Shift+z') // a small z, as with Caps Lock on
  await until(() => lineTop(page, 'rot unterstrichen').then((value) => value !== null), 'insertion redone')
  await until(() => page.locator('.note-text-field').count().then((n) => n === 2), 'text box back')
  await until(() => page.locator('.worksheet-layer.is-floating').count().then((n) => n === 1), 'picture back')
  await sleep(400)
  ok('one redo brings everything back', payload('Ziel.famd').ink.strokes.length === 3 && text('Ziel.md').replace(/\s+$/u, '') === typedText.replace(/\s+$/u, ''))
  await page.keyboard.press('Control+z')
  await until(() => lineTop(page, 'rot unterstrichen').then((value) => value === null), 'insertion undone again')
  await page.keyboard.press('Control+z')
  await until(() => page.locator('.cm-content').first().innerText().then((value) => !value.includes('Getippt.')), 'older typing undone')
  ok('the next Ctrl+Z reaches the older typing', true)
  await page.keyboard.press('Control+Shift+Z')
  await until(() => page.locator('.cm-content').first().innerText().then((value) => value.includes('Getippt.')), 'older typing redone')
  await page.keyboard.press('Control+Shift+Z')
  await until(() => lineTop(page, 'rot unterstrichen').then((value) => value !== null), 'insertion redone after the typing')
  ok('redo walks back in the same order', true)

  await section('undo and redo, pen open', async () => {
    await page.locator('button[aria-label="Stift"]').first().click()
    await until(() => page.locator('.unified-note-view.is-inking').count(), 'pen mode')
    await sleep(800)
    await page.keyboard.press('Control+z')
    await until(() => lineTop(page, 'rot unterstrichen').then((value) => value === null), 'insertion undone with the pen open')
    await until(() => Promise.resolve((payload('Ziel.famd').ink?.strokes ?? []).length === 1), 'ink undone on disk')
    ok('Ctrl+Z with the pen open takes the insertion back', !text('Ziel.md').includes('Quelle'))
    await sleep(400)
    await page.keyboard.press('Control+Shift+Z')
    await until(() => lineTop(page, 'rot unterstrichen').then((value) => value !== null), 'insertion redone with the pen open')
    await sleep(600)
    await shot(page, '05-pen-open')
    await page.locator('button[aria-label="Tastatur"]').first().click()
    await sleep(400)
  })

  await section('saved, closed, reopened', async () => {
    await openFile(page, 'Nachbar', 'Fach')
    await until(() => lineTop(page, 'Hier.'), 'another note')
    await openFile(page, 'Ziel')
    await until(() => lineTop(page, 'rot unterstrichen'), 'reopened')
    await until(() => page.locator('.note-text-field').count().then((n) => n === 2), 'reopened text boxes')
    await until(() => page.locator('.worksheet-layer.is-floating').count(), 'reopened picture')
    await sleep(700)
    const again = { line: await lineTop(page, 'rot unterstrichen'), field: await placeOf(page, '.note-text-field') }
    const red2 = strokeTops('Ziel.famd').find((stroke) => stroke.color === '#c0392b')
    const redAgain = await drawnAt(page, RED)
    ok('reopened, everything is where it was', close(redAgain, here.red) && close(again.line, here.line) && close(again.field.y, here.field.y) && close(red2.y, red.y), JSON.stringify({ again, red2 }))
  })

  await section('twice, and a note into itself', async () => {
    const again2 = await lineTop(page, 'rot unterstrichen')
    await insertNamed(page, 'quelle')
    await until(() => page.locator('.note-text-field').count().then((n) => n === 3), 'second copy')
    await until(() => Promise.resolve(payload('Ziel.famd').ink.strokes.length === 5), 'second copy ink')
    ok('the same note twice: every object has its own id', new Set(payload('Ziel.famd').textFields.map((item) => item.id)).size === 3 && sheetIds().length === 3, JSON.stringify({ boxes: payload('Ziel.famd').textFields.map((item) => item.id), sheets: sheetIds(), shown: text('Ziel.md').match(/fanotes-worksheet:[\w-]+/gu) }))
    await sleep(600)
    const copies = await page.evaluate(() => {
      const paper = document.querySelector('.unified-paper')
      const frame = paper.getBoundingClientRect()
      const tops = [...paper.querySelectorAll('.cm-line')].filter((node) => node.textContent.includes('rot unterstrichen')).map((node) => (node.getBoundingClientRect().top - frame.top) / (frame.width / paper.offsetWidth))
      return { tops, width: paper.offsetWidth, boxes: paper.querySelectorAll('.note-text-field').length }
    })
    const reds = strokeTops('Ziel.famd').filter((stroke) => stroke.color === '#c0392b').map((stroke) => stroke.y).sort((a, b) => a - b)
    const stored = payload('Ziel.famd')
    // A sheet with a picture is drawn in the width of its text column (820 of 900 px).
    const perPx = 820 / 900
    ok('the second copy keeps its ink beside its text', close((reds[1] - reds[0]) * perPx, (await lineTop(page, 'rot unterstrichen', true)) - again2, 1.5), JSON.stringify({ copies, reds, perPx, again2, sheet: [stored.ink.sourceWidth, stored.ink.sourceHeight] }))
    ok('a moment later all three text boxes are still there', stored.textFields.length === 3 && copies.boxes === 3, JSON.stringify(stored.textFields.map((item) => [item.id, item.y, item.updatedAt])))
    await openFile(page, 'Quelle', 'Fach')
    await until(() => lineTop(page, 'rot unterstrichen'), 'source open')
    const own = text('Fach/Quelle.md')
    await insertNamed(page, 'quelle')
    await until(() => Promise.resolve((text('Fach/Quelle.md').match(/# Quelle/gu) ?? []).length === 2), 'a note into itself')
    ok('a note goes into itself', payload('Fach/Quelle.famd').ink.strokes.length === 4)
    await page.keyboard.press('Control+z')
    await until(() => Promise.resolve(text('Fach/Quelle.md') === own), 'taken back')
    ok('and out again, text exactly as before', payload('Fach/Quelle.famd').ink.strokes.length === 2)
    // Here the source itself was the open note, which the app saves once more when it is left. From then on it is only a
    // source again, and nothing may touch it.
    const open = keep()
    await openFile(page, 'Nachbar', 'Fach')
    await until(() => lineTop(page, 'Hier.'), 'the source left')
    await sourcesSaved(open)
  })

  await section('a file from the disk, dropped', async () => {
    await openFile(page, 'Leer')
    await until(() => page.locator('.cm-content').count(), 'empty note')
    await sleep(400)
    await dropFile(page, outside)
    await page.locator('.insert-note-dialog').waitFor({ state: 'visible' })
    ok('a dropped .fanote asks: insert here or open', await page.locator('.insert-note-dialog button', { hasText: 'Hier einfügen' }).count() === 1 && await page.locator('.insert-note-dialog button', { hasText: 'Als Notiz öffnen' }).count() === 1)
    await shot(page, '06-drop')
    await page.locator('.insert-note-dialog button', { hasText: 'Hier einfügen' }).click()
    await dialogGone(page)
    await until(() => lineTop(page, 'Text aus einer Datei').then((value) => value !== null), 'text of the file')
    const placed = strokeTops('Leer.famd')[0]
    ok('into an empty note it sits where it sat in its own', close(placed.y, 178) && text('Leer.md').startsWith('# Von aussen'), String(placed.y))
    ok('the file on the disk is as before', sha(fs.readFileSync(outside)) === outsideBefore)
    await dropFile(page, broken)
    await page.locator('.insert-note-dialog').waitFor({ state: 'visible' })
    const leer = text('Leer.md')
    await page.locator('.insert-note-dialog button', { hasText: 'Hier einfügen' }).click()
    await until(() => page.locator('.insert-note-status.is-error').count(), 'damaged file message')
    ok('a damaged file: one sentence, nothing changed', /beschädigt/u.test(await page.locator('.insert-note-status').innerText()) && text('Leer.md') === leer)
    await shot(page, '07-damaged')
    await page.keyboard.press('Escape')
    await until(() => page.locator('.insert-note-dialog').count().then((n) => n === 0), 'dialog closed with Escape')
    // A file outside the vault would now ask in a system dialog whether to take it over; one inside it opens at once.
    fs.copyFileSync(outside, inVault('Im Tresor.fanote'))
    await dropFile(page, inVault('Im Tresor.fanote'))
    await page.locator('.insert-note-dialog button', { hasText: 'Als Notiz öffnen' }).click()
    ok('opening it instead still works', Boolean(await until(() => page.locator('.note-tab-main', { hasText: 'Im Tresor' }).count(), 'opened as a note', 20_000).catch(() => false)))
  })

  await section('a PDF note into a typed note', async () => {
    writeNote('Mit PDF.md', '# Mit PDF\n\nDavor.\n')
    await openFile(page, 'Mit PDF')
    await until(() => lineTop(page, 'Davor.'), 'note for the PDF')
    await insertNamed(page, 'blatt')
    await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 2), 'PDF pages in the note', 30_000)
    await until(() => page.locator('.note-text-field').count(), 'text box on the PDF')
    await sleep(800)
    const onPage = await page.evaluate(() => {
      const sheet = [...document.querySelectorAll('.worksheet-pdf-page')][1].getBoundingClientRect()
      const field = document.querySelector('.note-text-field').getBoundingClientRect()
      return { x: (field.left - sheet.left) / sheet.width, y: (field.top - sheet.top) / sheet.height }
    })
    ok('the text box lies at the same spot of PDF page 2', Math.abs(onPage.x - 0.25) < 0.004 && Math.abs(onPage.y - 0.4) < 0.004, JSON.stringify(onPage))
    await page.locator('.note-text-field').first().scrollIntoViewIfNeeded()
    await sleep(500)
    await shot(page, '08-pdf-in-note')
  })

  await section('a note that holds everything', async () => {
    // Text, ink, a picture, a table and a text box, then a PDF with a text box on its second page below: built by an
    // insertion itself, and all of it goes into a note that has its own text, ink and text box.
    writeNote('Alles.md', SOURCE.replace('pic-1', 'pic-2').replace('quelle-ink', 'alles-ink').replace('(Nachbar.md)', '(Fach/Nachbar.md)'), { worksheets: ['pic-2'], ink: inkOf([wave(75, 178, 250), wave(560, 600, 160, '#16a34a')]), textFields: [box('tf-alles', 'Textfeld aus der **Quelle**', 250)] })
    fs.writeFileSync(inVault('.fanotes', 'worksheets', 'pic-2.png'), PNG)
    fs.writeFileSync(inVault('.fanotes', 'worksheets', 'pic-2.json'), JSON.stringify(worksheet('pic-2', { x: 0.6, y: 0.35, width: 0.2 })))
    writeNote('Sammlung.md', '# Sammlung\n\nWas schon da war.\n\n<!-- fanotes-ink:sammlung-ink -->\n', { ink: inkOf([wave(100, 300, 300, '#111827')]), textFields: [box('tf-sammlung', 'Schon da', 230)] })
    const measured = async () => ({
      line: await lineTop(page, 'rot unterstrichen'),
      red: await drawnAt(page, RED),
      picture: await placeOf(page, '.worksheet-page.sheet-image.is-floating'),
      ...await page.evaluate(() => {
        const paper = document.querySelector('.unified-paper')
        const frame = paper.getBoundingClientRect()
        const zoom = frame.width / paper.offsetWidth
        const sheets = [...document.querySelectorAll('.worksheet-pdf-page')].map((node) => node.getBoundingClientRect())
        const field = [...document.querySelectorAll('.note-text-field')].find((node) => node.textContent.includes('Auf Blatt zwei'))?.getBoundingClientRect()
        return { pdf: (sheets[0].top - frame.top) / zoom, field: field ? [(field.left - sheets[1].left) / sheets[1].width, (field.top - sheets[1].top) / sheets[1].height] : null }
      }),
    })
    await openFile(page, 'Alles')
    await until(() => lineTop(page, 'rot unterstrichen'), 'the full note')
    await insertNamed(page, 'blatt')
    await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 2), 'PDF in the full note', 30_000)
    await until(() => page.locator('.note-text-field').count().then((n) => n === 2), 'text boxes of the full note')
    await sleep(900)
    const source = await measured()
    ok('a PDF below text and ink moves none of them', close(source.red - source.line, there.red - there.line) && Math.abs(source.field?.[1] - 0.4) < 0.004, JSON.stringify(source))
    await page.evaluate(() => { document.querySelector('.unified-note-view').scrollTop = 0 })
    await sleep(500)
    await shot(page, '16-everything-source')
    await openFile(page, 'Sammlung')
    await until(() => lineTop(page, 'Was schon da war'), 'the collecting note')
    await sleep(400)
    const unchanged = ['Alles.md', 'Alles.famd'].map((name) => sha(fs.readFileSync(inVault(name))))
    await insertNamed(page, 'alles')
    await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 2), 'PDF in the collecting note', 30_000)
    await until(() => page.locator('.note-text-field').count().then((n) => n === 3), 'all text boxes')
    await sleep(900)
    const target = await measured()
    // On the disk too, not only on the screen (the sheet is drawn in the width of its text column, 820 of 900 px).
    const stored = (strokeTops('Sammlung.famd').find((stroke) => stroke.color === '#c0392b')?.y ?? NaN) * 820 / 900
    const sheet = () => page.evaluate(() => { const paper = document.querySelector('.unified-paper'); return `${paper.offsetHeight} px high, page ${paper.style.getPropertyValue('--ink-page-height')}, ${paper.className}` })
    const seen = close(stored, target.red, 2) ? '' : `; sheet ${await sheet()}; 3 s later ${await sleep(3000).then(() => drawnAt(page, RED))} on ${await sheet()}, stored page ${payload('Sammlung.famd').ink.sourceHeight}`
    ok('the ink is stored where it is drawn', close(stored, target.red, 2), `${stored} vs ${target.red}${seen}`)
    ok('everything goes in: ink, picture and PDF keep their distance to the text', close(target.red - target.line, source.red - source.line) && close(target.picture.y - target.line, source.picture.y - source.line) && close(target.pdf - target.line, source.pdf - source.line), JSON.stringify({ source, target }))
    ok('and what is written on the PDF stays on its spot', Math.abs(target.field?.[0] - 0.25) < 0.004 && Math.abs(target.field?.[1] - 0.4) < 0.004, JSON.stringify(target.field))
    ok('the full note itself is byte for byte as before', JSON.stringify(unchanged) === JSON.stringify(['Alles.md', 'Alles.famd'].map((name) => sha(fs.readFileSync(inVault(name))))))
    const scrollNear = (selector, part) => page.evaluate(([what, share]) => {
      const view = document.querySelector('.unified-note-view')
      const node = what.startsWith('.') ? document.querySelector(what) : [...document.querySelectorAll('.cm-line')].find((line) => line.textContent.includes(what))
      view.scrollTop += node.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientHeight * share
    }, [selector, part])
    await scrollNear('Was schon da war', 0.08)
    await sleep(900)
    await shot(page, '17-everything-inserted')
    await scrollNear('.worksheet-pdf-page', 0.5)
    await sleep(900)
    await shot(page, '18-everything-inserted-pdf')
    await page.locator('.note-text-field', { hasText: 'Auf Blatt zwei' }).scrollIntoViewIfNeeded()
    await sleep(600)
    await shot(page, '19-everything-inserted-pdf-page-2')
    const full = payload('Sammlung.famd')
    await page.locator('.unified-note-view').press('Control+z')
    await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 0), 'all of it taken back', 20_000)
    const back = () => { const now = payload('Sammlung.famd'); return { ink: now.ink.strokes.length, boxes: now.textFields.length, text: text('Sammlung.md').includes('Quelle') } }
    const first = back()
    // The step writes the text first and the ink and the boxes after it: all of it has to arrive.
    const allBack = await until(async () => { const now = back(); return now.ink === 1 && now.boxes === 1 && !now.text }, 'all of it out of the files').then(() => true, () => false)
    ok('one undo takes all of it back', full.ink.strokes.length === 3 && allBack, JSON.stringify({ inserted: full.ink.strokes.length, first, now: back() }))
    await openFile(page, 'Alles')
    await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 2), 'the full note again', 20_000)
    await until(() => page.locator('.note-text-field', { hasText: 'Auf Blatt zwei' }).count(), 'its text boxes')
    await sleep(900)
    // Before anything is scrolled or clicked: the PDF stood 110 px lower then than its ink.
    const opened = await page.evaluate(() => {
      const paper = document.querySelector('.unified-paper')
      const frame = paper.getBoundingClientRect()
      return (document.querySelector('.worksheet-pdf-page').getBoundingClientRect().top - frame.top) / (frame.width / paper.offsetWidth)
    })
    ok('opened again, the PDF stands where it was put, beside its ink', close(opened, source.pdf), `${opened} vs ${source.pdf}`)
  })

  await section('into a PDF note', async () => {
    const pages = async (name) => (await PDFDocument.load(fs.readFileSync(inVault(name)))).getPageCount()
    await openFile(page, 'Skript')
    await waitPdfRendered(page, 1)
    await openDialog(page)
    ok('a PDF note asks where: after the last page or after the shown one', await page.locator('.insert-note-position input').count() === 2)
    await shot(page, '09-pdf-dialog')
    await page.locator('.insert-note-position input').nth(1).check()
    await page.locator('.insert-note-dialog input[type="search"]').fill('blatt')
    await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
    await dialogGone(page)
    ok('two pages came after page 1', await pages('Skript.pdf') === 5)
    const fields = Object.fromEntries(payload('Skript.famd').textFields.map((item) => [item.text, item.page]))
    ok('everything written stays on its page', fields['Auf Blatt zwei'] === 3 && fields['Seite zwei'] === 4 && fields['Seite drei'] === 5, JSON.stringify(fields))
    await until(() => page.locator('.pdf-note-page').count().then((n) => n === 5), 'view shows five pages', 30_000)
    await waitPdfRendered(page, 2)
    await sleep(500)
    await shot(page, '10-pdf-in-pdf')
    await page.locator('.pdf-note-page').first().click({ position: { x: 20, y: 20 } }).catch(() => {})
    await page.keyboard.press('Control+z')
    // The step writes the PDF first and the note's own file after it: both have to arrive.
    const onPages = (places) => { const { textFields } = payload('Skript.famd'); return textFields.length === Object.keys(places).length && textFields.every((item) => places[item.text] === item.page) }
    const takenBack = await until(async () => sha(fs.readFileSync(inVault('Skript.pdf'))) === sha(skript) && onPages({ 'Seite zwei': 2, 'Seite drei': 3 }), 'pages and text boxes taken back').then(() => true, () => false)
    ok('undo: the old PDF byte for byte, text boxes on their old pages', takenBack, `${await pages('Skript.pdf')} pages, ${JSON.stringify(payload('Skript.famd').textFields.map((item) => [item.text, item.page]))}`)
    await until(() => page.locator('.pdf-note-page').count().then((n) => n === 3), 'view shows three pages', 30_000)
    await waitPdfRendered(page, 1)
    await sleep(800)
    await page.keyboard.press('Control+Shift+Z')
    const broughtBack = await until(async () => await pages('Skript.pdf') === 5 && onPages({ 'Auf Blatt zwei': 3, 'Seite zwei': 4, 'Seite drei': 5 }), 'pages and text boxes back').then(() => true, () => false)
    ok('redo brings the pages back', broughtBack, `${await pages('Skript.pdf')} pages, ${JSON.stringify(payload('Skript.famd').textFields.map((item) => [item.text, item.page]))}`)
    await until(() => page.locator('.pdf-note-page').count().then((n) => n === 5), 'view shows five pages again', 30_000)
    await sleep(500)

    // A typed note becomes pages of the PDF, its lines and marks together.
    await insertNamed(page, 'fach/quelle')
    ok('a typed note becomes new pages at the end', await pages('Skript.pdf') >= 6, String(await pages('Skript.pdf')))
    await until(() => page.locator('.pdf-note-page').count().then((n) => n >= 6), 'view shows the new page', 30_000)
    await waitPdfRendered(page, 6).catch(() => {})
    await sleep(1200)
    await shot(page, '11-note-in-pdf')
    const onPaper = payload('Skript.famd')
    ok('its text is in text boxes, its ink is there', onPaper.textFields.some((item) => item.page === 6 && item.text.includes('rot unterstrichen')) && (onPaper.ink?.strokes ?? []).length === 2, JSON.stringify(onPaper.textFields.map((item) => [item.page, item.text.slice(0, 20)])))
    ok('every source is byte for byte as before', hashes() === before, changes(kept).join(' | '))
  })

  await section('killed in the middle', async () => {
    // The real app dies between two files of the note: after the text (or the PDF), before the ink and the boxes.
    const trigger = path.join(profile.temporary, 'kill-on-write')
    const records = path.join(profile.configHome, 'FaNotes', 'pending-note-inserts')
    const killedWhile = async (note, query, file) => {
      await stop(app, browser)
      process.env.KILL_ON_WRITE = trigger
      const options = process.env.NODE_OPTIONS
      process.env.NODE_OPTIONS = `${options ?? ''} --require=${path.join(root, 'scripts', 'lib', 'kill-on-write.cjs')}`
      const state = () => JSON.stringify(Object.fromEntries(noteFiles(note).map((name) => [name, fs.existsSync(inVault(name)) ? sha(fs.readFileSync(inVault(name))) : null])))
      app = launch(profile)
      await connectApp()
      await openFile(page, note)
      await until(() => page.locator(note === 'Skript' ? '.pdf-note-page' : '.markdown-editor .cm-line').count(), `${note} open`)
      // The note's own late save (its page counter) must be over, or it is taken for the insertion's.
      let last = ''
      let since = Date.now()
      await until(() => { const now = state(); if (now !== last) { last = now; since = Date.now() } return Date.now() - since > 4000 }, `${note} saved`, 40_000)
      const pictures = sheetIds()
      const made = written(note)
      await openDialog(page)
      await page.locator('.insert-note-dialog input[type="search"]').fill(query)
      fs.writeFileSync(trigger, JSON.stringify({ name: file, during: records }))
      await page.keyboard.press('Enter')
      await until(() => app.exit !== null, 'the app was killed', 60_000)
      // What the app noted before its first file. Its own save right before the insertion may have counted the visit.
      const record = JSON.parse(fs.readFileSync(path.join(records, fs.readdirSync(records).find((name) => name.endsWith('.json'))), 'utf8'))
      const noted = (when) => JSON.stringify(Object.fromEntries(noteFiles(note).map((name) => [name, record.files.find((entry) => path.basename(entry.target) === name)?.[when] ?? null])))
      const half = JSON.parse(state())
      const [first, second] = noteFiles(note)
      ok(`${note}: killed in the middle, half of it is on the disk`, !fs.existsSync(trigger) && half[first] === JSON.parse(noted('after'))[first] && half[second] === JSON.parse(noted('before'))[second] && half[first] !== JSON.parse(noted('before'))[first])
      ok(`${note}: what it goes back to is what was made in it`, JSON.parse(noted('before'))[first] === JSON.parse(last)[first] && written(note) === made, `${written(note)} / ${made}`.slice(0, 600))
      delete process.env.KILL_ON_WRITE
      if (options === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = options
      // The note opens by itself and its visit is counted again soon, so the files are watched from the first moment.
      const seen = []
      const watch = setInterval(() => { const now = state(); if (now !== seen.at(-1)) seen.push(now) }, 20)
      app = launch(profile)
      await connectApp()
      await until(() => seen.includes(noted('before')), `${note} as before`, 20_000).catch(() => {})
      clearInterval(watch)
      ok(`${note}: the next start brings it back byte for byte`, seen[1] === noted('before'), `${noted('before')} / ${seen.join(' ')}`)
      ok(`${note}: what was made in it is there`, JSON.parse(state())[first] === JSON.parse(last)[first] && written(note) === made, `${written(note)} / ${made}`.slice(0, 600))
      // A whole picture of the insertion may stay (a copy could name it): what was there is there, and none is half.
      const files = fs.readdirSync(inVault('.fanotes', 'worksheets'))
      ok(`${note}: the earlier pictures are there and none is half`, pictures.every((id) => sheetIds().includes(id)) && files.every((name) => files.some((other) => other !== name && other.split('.')[0] === name.split('.')[0])), files.join(' '))
      ok(`${note}: its record is gone`, fs.existsSync(records) && fs.readdirSync(records).length === 0)
    }
    const noteFiles = (note) => (note === 'Skript' ? ['Skript.pdf', 'Skript.famd'] : ['Leer.md', 'Leer.famd'])
    /** Text boxes and the number of strokes of a note (the page's counters, time and width are the app's own). */
    const written = (note) => { const { textFields = [], ink } = fs.existsSync(inVault(`${note}.famd`)) ? payload(`${note}.famd`) : {}; return JSON.stringify([textFields, ink?.strokes?.length ?? 0]) }
    const strokes = fs.existsSync(inVault('Leer.famd')) ? payload('Leer.famd').ink?.strokes?.length ?? 0 : 0
    await killedWhile('Leer', 'fach/quelle', 'Leer.famd')
    await killedWhile('Skript', 'blatt', 'Skript.famd')
    await openFile(page, 'Leer')
    await insertNamed(page, 'fach/quelle')
    ok('after that the same insertion works', text('Leer.md').includes('rot unterstrichen') && payload('Leer.famd').ink?.strokes.length === strokes + 2, String(payload('Leer.famd').ink?.strokes?.length))
  })

  await section('an inserted text box open in its editor', async () => {
    // Names that hold no other note's name: a note is opened by a part of its name.
    writeNote('Feldnotiz.md', '# Feldnotiz\n\nZeile zum Kasten.\n', { textFields: [box('tf-offen', 'Aus der **Quelle**', 250)] })
    writeNote('Feldseite.md', '# Feldseite\n\nEigene Zeile.\n')
    const boxText = () => payload('Feldseite.famd').textFields?.[0]?.text ?? null
    const inserted = () => text('Feldseite.md').includes('Zeile zum Kasten.')
    const editor = page.locator('.note-text-field-editor .cm-content')
    const openBox = async () => {
      await page.locator('.note-text-field-render').first().click()
      await until(() => page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field-editor'))), 'the box has the keyboard')
      await page.keyboard.press('Control+End')
    }
    /** The step of the note without taking the keyboard out of the box: the button of the message, or the key next to it. */
    const undoFromMessage = () => page.evaluate(() => { document.querySelector('.toast-action')?.click() })
    const undoInNote = () => page.evaluate(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true })) })
    const insertBox = async () => {
      // The message of an earlier insertion has the same button.
      await until(() => page.locator('.toast-action').count().then((n) => n === 0), 'older messages are gone', 20_000)
      await insertNamed(page, 'feldnotiz')
      await until(() => page.locator('.note-text-field').count().then((n) => n === 1), 'inserted text box')
      const began = Date.now()
      await until(() => page.locator('.toast-action', { hasText: 'Rückgängig' }).count(), 'message with undo', 60_000)
      console.log(`     the insertion was finished ${((Date.now() - began) / 1000).toFixed(1)} s after its box was shown`)
    }
    await openFile(page, 'Feldseite')
    await until(() => lineTop(page, 'Eigene Zeile.'), 'target of the box')

    await insertBox()
    await openBox()
    await undoFromMessage()
    await until(() => !inserted(), 'insertion taken back while its box is open')
    await until(() => page.locator('.note-text-field').count().then((n) => n === 0), 'the open box is gone')
    // Longer than the delay of the box's own save: a late save must not bring it back.
    await sleep(2500)
    ok('undo with the untouched box open: the box goes and does not come back', boxText() === null && await page.locator('.note-text-field').count() === 0, JSON.stringify(payload('Feldseite.famd').textFields))

    await insertBox()
    await openBox()
    await page.keyboard.press('Control+z')
    await sleep(1200)
    ok('Ctrl+Z in a box without steps of its own leaves the insertion', inserted() && boxText() === 'Aus der **Quelle**' && await editor.count() === 1, String(boxText()))

    // Typed a moment ago: neither the box's editor nor the app has saved it yet. Behind a bold word typing goes on in bold, in a box
    // like in a note (`canonicalPosition` in lib/wordFormat.ts).
    await page.keyboard.type(' und mehr')
    await undoInNote()
    await until(() => page.getByText('Der eingefügte Teil wurde seither verändert').count(), 'the undo is refused')
    ok('typed in the open box: undo of the insertion is refused, the text stays', inserted() && boxText() === 'Aus der **Quelle und mehr**' && await editor.count() === 1, String(boxText()))
    await page.keyboard.type('!')
    await until(() => boxText() === 'Aus der **Quelle und mehr!**', 'typing goes on after the refusal')
    ok('the box still has the keyboard after the refusal', await page.evaluate(() => Boolean(document.activeElement?.closest('.note-text-field-editor'))))

    for (let press = 0; press < 4; press += 1) { await page.keyboard.press('Control+z'); await sleep(150) }
    await until(() => boxText() === 'Aus der **Quelle**', 'typing in the box undone')
    await sleep(800)
    ok('Ctrl+Z in the box takes back what was typed in it, nothing of the note', inserted() && await editor.count() === 1, String(boxText()))
    await page.keyboard.type(' x')
    await page.keyboard.press('Escape')
    await page.locator('.cm-line', { hasText: 'Eigene Zeile.' }).first().click()
    await page.keyboard.press('Control+z')
    await sleep(1500)
    ok('Ctrl+Z in the note is refused as well', inserted() && boxText() === 'Aus der **Quelle x**', String(boxText()))
  })

  await section('dark', async () => {
    await openFile(page, 'Ziel')
    // It opens where it was left, so its first lines may not be laid out yet.
    await until(() => page.evaluate(() => { document.querySelector('.unified-note-view').scrollTop = 0 }).then(() => lineTop(page, 'Eigener Text')), 'target again')
    ok('no error in the window', pageErrors.length === 0, pageErrors.join(' | '))
  })
} catch (error) {
  ok('the flow ran to its end', false, error?.stack ?? error)
  if (browser) { const page = browser.contexts()[0]?.pages()[0]; if (page && shots) await page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {}) }
  console.log(app.output().split('\n').filter((line) => /FaNotes|rror/u.test(line)).slice(-12).join('\n'))
} finally {
  await stop(app, browser)
  if (process.env.FANOTES_KEEP_PROFILE) process.env.KEEP_TEMP = '1'
  profile.dispose()
}
console.log(`note insert desktop: ${count() - failed()} of ${count()} passed`)
process.exit(failed() ? 1 : 0)
