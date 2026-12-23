// Real Electron check: a note's ink keeps its place on a sheet with an imported PDF or picture (lib/inkSheetHeight.ts).
//   - a note written on the tablet (page 1273 px, a document below the text), as .md and as .fanote: opening it leaves the
//     file alone, the sheet is not lower than the page, and after writing, saving, reopening, another window size and zoom
//     every old stroke still has its paper px in the file
//   - a note written on the desktop: the sheet is as high as its content while it has no ink, and the strokes stay
//   - writing at the lower edge makes the sheet grow, and the strokes stay
//   - a page v2026.12.2-beta.4 stored too high after it inserted a note keeps the look it had there
//   - the second pane shows the whole page too
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SHEET_PAGE_SHOTS=<folder> keeps screenshots.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import zlib from 'node:zlib'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) {
  console.log(`sheet page height: skipped (${skipReason})`)
  process.exit(0)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('sheet page height: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(0)
}

// Archives are packed soon after a save (honoured only by an unpackaged app).
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 800, previewIdleMs: 60_000, previewRetryMs: 60_000, closeCleanAfterMs: 600_000 })
const { ok, failed, count } = createReporter()
const profile = createProfile('fanotes-sheet-page-', { experimentalFanoteFormat: true })
const inVault = (name) => path.join(profile.vault, name)
const NOW = '2026-12-01T10:00:00.000Z'

const makePng = (width, height) => {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buffer) => { let c = 0xffffffff; for (const byte of buffer) c = table[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const raw = Buffer.alloc((width * 3 + 1) * height, 200)
  for (let y = 0; y < height; y += 1) raw[y * (width * 3 + 1)] = 0
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const sheets = path.join(profile.vault, '.fanotes', 'worksheets')
fs.mkdirSync(sheets, { recursive: true })
const addSheet = (id, kind) => {
  const extension = kind === 'pdf' ? '.pdf' : '.png'
  fs.writeFileSync(path.join(sheets, `${id}${extension}`), kind === 'pdf' ? makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Blatt') : makePng(480, 320))
  fs.writeFileSync(path.join(sheets, `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, title: id, kind, mimeType: kind === 'pdf' ? 'application/pdf' : 'image/png',
    sourceRelativePath: `.fanotes/worksheets/${id}${extension}`, dataRelativePath: `.fanotes/worksheets/${id}.json`,
    createdAt: NOW, updatedAt: NOW, textBoxes: [], highlights: [],
  }))
}

const PAGE = 1273
const MARKS = [200, 407, 889]
const bodyOf = (title, sheet) => `# ${title}\n\nText\n\n<!-- fanotes-worksheet:${sheet} -->\n`
/** A page as the tablet stores it: points are fractions of 900 x `height`. */
const companionOf = (body, sheet, height, marks = MARKS) => famd.serializeFamd(body, {
  updatedAt: NOW,
  worksheets: [sheet],
  ink: {
    schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: height, sourceOriginX: 0, sourceOriginY: 0, searchTranscript: '', createdAt: NOW, updatedAt: NOW,
    strokes: marks.map((y, index) => ({ id: `s${index}`, color: '#c0392b', baseWidth: 4, tool: 'pen', points: [0, 1, 2, 3].map((k) => ({ x: (120 + 30 * k) / 900, y: y / height, pressure: 0.5, t: k * 12 })) })),
  },
})
const seedNote = (name, sheet, height) => {
  const body = bodyOf(name, sheet)
  fs.writeFileSync(inVault(`${name}.md`), body)
  if (height) fs.writeFileSync(inVault(`${name}.famd`), companionOf(body, sheet, height))
}
const seedArchive = async (name, sheet, height = PAGE, marks = MARKS) => {
  const body = `${bodyOf(name, sheet)}<!-- fanotes-ink:${name.toLowerCase()}-ink -->\n`
  const text = (value) => new TextEncoder().encode(value)
  const { bytes } = await store.core.writeFanote({
    kind: 'markdown', title: name, created: NOW, modified: NOW, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'android' },
    entries: { 'note.md': text(body), 'note.famd': text(companionOf(body, sheet, height, marks)), 'preview.pdf': store.placeholderPreviewPdf() },
    preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  })
  fs.writeFileSync(inVault(`${name}.fanote`), bytes)
}

const TABLET = [
  { name: 'TabletPdf', sheet: 'pdf-a' }, { name: 'TabletBild', sheet: 'bild-a' },
  { name: 'ArchivPdf', sheet: 'pdf-b', archive: true }, { name: 'ArchivBild', sheet: 'bild-b', archive: true },
]
for (const id of ['pdf-a', 'pdf-b', 'pdf-c']) addSheet(id, 'pdf')
for (const id of ['bild-a', 'bild-b', 'bild-c', 'bild-d']) addSheet(id, 'image')
for (const { name, sheet, archive } of TABLET) archive ? await seedArchive(name, sheet) : seedNote(name, sheet, PAGE)
seedNote('EigenPdf', 'pdf-c')
seedNote('EigenBild', 'bild-c')

const fileOf = (name) => (fs.existsSync(inVault(`${name}.fanote`)) ? inVault(`${name}.fanote`) : inVault(`${name}.famd`))
const inkOf = async (name) => {
  const file = fileOf(name)
  if (!fs.existsSync(file)) return null
  if (!file.endsWith('.fanote')) return famd.parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink ?? null
  const { archive } = await store.readFanoteFile(file)
  if (!archive.has('note.famd')) return null
  const text = new TextDecoder().decode(await archive.read('note.famd'))
  return famd.parseFamd(text).payload?.ink ?? null
}
/** The note as written: an archive also gets a new preview picture by itself, which is no change of the note. */
const writtenOf = async (name) => {
  const file = fileOf(name)
  if (!file.endsWith('.fanote')) return fs.readFileSync(file, 'utf8')
  const { archive } = await store.readFanoteFile(file)
  const text = async (entry) => new TextDecoder().decode(await archive.read(entry))
  return `${await text('note.md')}\n${await text('note.famd')}`
}
/** Paper px of every stroke, from the file. */
const marksOf = (ink) => ink.strokes.map((stroke) => stroke.points[0].y * ink.sourceHeight)
const same = (found, wanted) => found.length === wanted.length && found.every((value, index) => Math.abs(value - wanted[index]) <= 2)
const shown = (values) => values.map(Math.round).join(', ')

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  const setWindow = async (width, height) => { await page.setViewportSize({ width, height }); await sleep(700) }
  await setWindow(1280, 900)
  await dismissNotices(page)
  const shot = async (name) => { if (process.env.FANOTES_SHEET_PAGE_SHOTS) await page.screenshot({ path: path.join(process.env.FANOTES_SHEET_PAGE_SHOTS, `${name}.png`) }) }
  const paper = () => page.evaluate(() => {
    const node = document.querySelector('.unified-paper')
    const layers = [...node.querySelectorAll('.worksheet-layer')]
    const zoom = node.getBoundingClientRect().height / node.offsetHeight
    const top = node.getBoundingClientRect().top
    return { top, zoom, height: node.offsetHeight, room: document.querySelector('.unified-note-view').clientHeight, content: Math.max(0, ...layers.map((layer) => (layer.getBoundingClientRect().bottom - top) / zoom)) }
  })
  const open = async (name) => {
    await openFile(page, name)
    await page.waitForFunction((title) => document.querySelector('.unified-paper .cm-content')?.textContent.includes(title), name, { timeout: 20_000 })
    await until(() => page.evaluate(() => {
      const paper = document.querySelector('.unified-paper')
      const images = [...paper.querySelectorAll('.worksheet-page img')]
      const pages = [...paper.querySelectorAll('.worksheet-pdf-page')]
      return !paper.querySelector('.worksheet-skeleton') && (pages.length ? pages.length === 2 && pages.every((item) => item.offsetHeight > 800) : images.length > 0 && images.every((image) => image.complete && image.naturalWidth > 0))
    }), `document of ${name}`, 30_000)
    await sleep(500)
  }
  const pen = async () => {
    const active = 'canvas.lw-tablet-canvas-live.is-input-active'
    if (!await page.evaluate((selector) => Boolean(document.querySelector(`.unified-paper ${selector}`)), active)) await page.keyboard.press('Control+d')
    await page.waitForSelector(`.unified-paper ${active}`, { timeout: 15_000 })
    await sleep(500)
  }
  /** Draws a short line at `y` paper px and waits until the file has it. */
  const draw = async (name, y) => {
    const had = (await inkOf(name))?.strokes.length ?? 0
    await page.evaluate((target) => {
      const view = document.querySelector('.unified-note-view')
      const node = document.querySelector('.unified-paper')
      const box = node.getBoundingClientRect()
      view.scrollTop += box.top + target * (box.height / node.offsetHeight) - window.innerHeight * 0.55
    }, y)
    await sleep(250)
    const now = await paper()
    const screen = now.top + y * now.zoom
    const x = await page.evaluate(() => { const box = document.querySelector('.unified-paper').getBoundingClientRect(); return Math.max(box.left, 0) + 420 })
    await page.mouse.move(x, screen)
    await page.mouse.down()
    await page.mouse.move(x + 90, screen, { steps: 6 })
    await page.mouse.up()
    await until(async () => ((await inkOf(name).catch(() => null))?.strokes.length ?? 0) > had, `stroke saved in ${name}`, 20_000)
  }

  for (const { name } of TABLET) {
    const before = await writtenOf(name)
    await open(name)
    const first = await paper()
    ok(`${name}: the sheet is as high as the page of its ink`, first.height >= PAGE - 1, `${first.height} px`)
    await shot(name)
    await pen()
    await sleep(1500)
    ok(`${name}: opening it leaves the file alone`, before === await writtenOf(name))
    await draw(name, 640)
    let marks = marksOf(await inkOf(name))
    ok(`${name}: old strokes stay when it is written on, the new one is where it was drawn`, same(marks, [...MARKS, 640]), shown(marks))
    await open(TABLET.find((item) => item.name !== name).name)
    await open(name)
    await pen()
    await setWindow(1180, 1100)
    await page.keyboard.press('Control+-')
    await sleep(500)
    await draw(name, 760)
    marks = marksOf(await inkOf(name))
    ok(`${name}: and after reopening, in another window size and zoom`, same(marks, [...MARKS, 640, 760]), shown(marks))
    await page.keyboard.press('Control+0')
    await setWindow(1280, 900)
  }

  let content = 0
  for (const name of ['EigenPdf', 'EigenBild']) {
    await open(name)
    await pen()
    await sleep(600)
    const blank = await paper()
    ok(`${name}: no empty room below the document without ink`, blank.height <= Math.max(blank.room, blank.content + 60) + 1, JSON.stringify(blank))
    ok(`${name}: and nothing is written by opening it`, !(await inkOf(name)))
    const wanted = [180, 300]
    await draw(name, wanted[0])
    const after = await paper()
    // With the hidden line of the handwriting, as every note with ink.
    content = after.height
    ok(`${name}: the first stroke leaves the sheet as it is`, Math.abs(after.height - blank.height) <= 30, `${blank.height} -> ${after.height}`)
    await open('TabletBild')
    await open(name)
    await pen()
    await draw(name, wanted[1])
    let ink = await inkOf(name)
    ok(`${name}: strokes stay over a reopening`, same(marksOf(ink), wanted), shown(marksOf(ink)))
    const edge = (await paper()).height - 20
    await draw(name, edge)
    const grown = await paper()
    ok(`${name}: writing at the lower edge makes room`, grown.height > edge + 60, `${grown.height} for ${edge}`)
    await open('TabletBild')
    await open(name)
    await pen()
    await draw(name, 420)
    ink = await inkOf(name)
    ok(`${name}: and every stroke stays`, same(marksOf(ink), [...wanted, edge, 420]), shown(marksOf(ink)))
  }

  // What the beta's insertion wrote for the same sheet: 900 / 820 of the content's height, here without the hidden line.
  const stored = (content - 27) * 900 / 820
  await seedArchive('EinfuegBild', 'bild-d', stored, MARKS.slice(0, 2).map((y) => y * stored / content))
  await page.locator('.file-tree__row', { hasText: 'EinfuegBild' }).first().waitFor({ timeout: 20_000 })
  await open('EinfuegBild')
  await pen()
  const inserted = await paper()
  ok('a page the beta stored too high is shown as it was', Math.abs(inserted.height - content) <= 2, `${inserted.height} for ${content}`)
  await draw('EinfuegBild', 520)
  const kept = marksOf(await inkOf('EinfuegBild'))
  ok('and its strokes stay beside their text', same(kept, [...MARKS.slice(0, 2), 520]), shown(kept))

  await open('TabletBild')
  await open('EigenBild')
  await page.keyboard.press('Control+\\')
  await page.waitForSelector('.editor-split.is-split .split-pane .ink-preview-layer', { timeout: 15_000 })
  await sleep(1200)
  const pane = await page.evaluate(() => document.querySelector('.split-pane .unified-paper').offsetHeight)
  ok('the second pane shows the whole page of the ink', pane >= PAGE - 1, `${pane} px`)
  await shot('second-pane')
} catch (error) {
  ok('the flow ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`sheet page height: ${count() - failed()}/${count()} checks passed`)
process.exit(failed() === 0 ? 0 : 1)
