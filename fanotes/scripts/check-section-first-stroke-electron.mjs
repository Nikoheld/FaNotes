// Real Electron: inserted sections stay where they are when the first pen stroke is drawn near them.
//   Regression: the first stroke near the left edge of the paper grows the page to the left. Ink, text boxes and
//   links were re-normalised onto their paper pixel, but the section bands' left/right edges (fractions of the
//   sheet) were not, so every band jumped to the left with the new sheet. This draws near the left edge, the right
//   edge and a band's own edge zone on a note that holds a section, a subsection, a text box and a note link,
//   and compares every inserted element's bounding rect before and after each stroke. The saved edges are checked
//   against the sheet width they were saved with.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`section first stroke: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('section first stroke: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

// A tiny solid PNG: a placed picture is the other kind of inserted block on a handwriting sheet.
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buffer) => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const png = (width, height) => {
  const raw = Buffer.alloc((width * 3 + 1) * height, 0x66)
  for (let y = 0; y < height; y += 1) raw[y * (width * 3 + 1)] = 0
  const chunk = (type, data) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([length, body, sum]) }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const at = '2026-11-01T00:00:00.000Z'
const profile = createProfile('section-first-stroke-')
const notePath = path.join(profile.vault, 'Abschnitt.famd')
// No ink at all: the very first stroke of the note is the one that used to move the bands.
fs.writeFileSync(notePath, serializeFamd('# Abschnitt\n\n<!-- fanotes-worksheet:ws1 -->\n\n', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Abschnitt', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [],
    sections: [
      { id: 's1', top: 0.2, bodyTop: 0.24, collapsed: false, left: 0.1, width: 0.7, title: 'Mein Abschnitt', hidden: null },
      { id: 's2', top: 0.5, bodyTop: 0.54, collapsed: false, parentId: 's1', left: 0.1, width: 0.7, title: 'Unterabschnitt', hidden: null },
    ],
  },
  paperStyle: 'grid',
  worksheets: ['ws1'],
  textFields: [{ id: 'tf1', page: 1, x: 0.5, y: 0.4, width: 0.3, fontSize: 14, text: 'Textfeld', color: '#000000' }],
  noteLinks: [{ id: 'nl-1', sourcePath: 'Abschnitt.famd', targetPath: 'Ziel.md', page: 1, x: 0.8, y: 0.3, style: 'symbol', label: 'Ziel' }],
}))
fs.writeFileSync(path.join(profile.vault, 'Ziel.md'), '# Ziel\n')
fs.mkdirSync(path.join(profile.vault, '.fanotes', 'worksheets'), { recursive: true })
fs.writeFileSync(path.join(profile.vault, '.fanotes', 'worksheets', 'ws1.png'), png(120, 90))
fs.writeFileSync(path.join(profile.vault, '.fanotes', 'worksheets', 'ws1.json'), JSON.stringify({
  schemaVersion: 1, id: 'ws1', title: 'Bild', kind: 'image', mimeType: 'image/png', sourceRelativePath: '.fanotes/worksheets/ws1.png', dataRelativePath: '.fanotes/worksheets/ws1.json',
  // Room to follow one growth to the left (108 px); at 0.62 it is 1.4 px short and the sheet stays: check:picture-note-ink.
  createdAt: at, updatedAt: at, textBoxes: [], placement: { x: 0.6, y: 0.12, width: 0.25 }, aspect: 0.75,
}))
const shots = process.env.SECTION_SHOTS || profile.temporary
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await page.locator('.file-tree__row', { hasText: 'Abschnitt' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const SELECTOR = '.lw-ink-section-header, .lw-ink-section-rail, .lw-ink-section-edge, .lw-ink-section-width, .note-text-field, .note-link-wrap, .sheet-image'
  const rects = () => page.evaluate((selector) => [...document.querySelectorAll(selector)].map((el, index) => {
    const r = el.getBoundingClientRect()
    return { key: `${index}:${el.className.toString().split(' ')[0]}`, x: r.left, y: r.top, w: r.width, h: r.height }
  }), SELECTOR)
  const paperBox = () => page.evaluate(() => { const r = document.querySelector('.unified-paper').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width } })
  const stroke = async (points) => {
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(1200)
  }
  const line = (from, to, count = 14) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count + Math.sin(k) * 4 }))
  const moved = (before, after) => before.map((r, i) => ({ r, a: after[i] })).filter(({ r, a }) => !a || Math.abs(a.x - r.x) > 1.5 || Math.abs(a.y - r.y) > 1.5 || Math.abs(a.w - r.w) > 1.5 || Math.abs(a.h - r.h) > 1.5).map(({ r, a }) => ({ key: r.key, from: [r.x, r.y, r.w, r.h].map(Math.round), to: a ? [a.x, a.y, a.w, a.h].map(Math.round) : null }))

  const initial = await rects()
  const kinds = new Set(initial.map((r) => r.key.split(':')[1]))
  check('the note shows sections, edge handles, a text box and a note link', ['lw-ink-section-header', 'lw-ink-section-edge', 'note-text-field', 'worksheet-page'].every((name) => kinds.has(name)), [...kinds].join(','))
  check('both bands render', initial.filter((r) => r.key.endsWith('lw-ink-section-header')).length === 2)
  await page.screenshot({ path: path.join(shots, 'sections-before.png') })

  const box = await paperBox()
  const midY = box.top + 330
  // 1. The first stroke of the note, close to the left edge of the paper (grows the page to the left).
  let before = await rects()
  await stroke(line({ x: box.left + 70, y: midY }, { x: box.left + 8, y: midY + 40 }))
  let after = await rects()
  check('first stroke near the left edge: no section, text box or link moves', moved(before, after).length === 0, JSON.stringify(moved(before, after)))
  await page.screenshot({ path: path.join(shots, 'sections-after-left.png') })

  // 2. A stroke near the right edge.
  const box2 = await paperBox()
  before = await rects()
  await stroke(line({ x: box2.right - 70, y: midY + 80 }, { x: box2.right - 8, y: midY + 120 }))
  after = await rects()
  check('stroke near the right edge: nothing moves', moved(before, after).length === 0, JSON.stringify(moved(before, after)))

  // 3. A stroke just outside a band's left edge (the strip beside the edge handle).
  const edge = initial.find((r) => r.key.endsWith('lw-ink-section-edge'))
  const now = await rects()
  const edgeNow = now.find((r) => r.key.endsWith('lw-ink-section-edge'))
  before = now
  await stroke(line({ x: edgeNow.x - 40, y: midY - 80 }, { x: edgeNow.x - 100, y: midY - 40 }))
  after = await rects()
  check('stroke beside a band: nothing moves', moved(before, after).length === 0, JSON.stringify(moved(before, after)))
  check('the sheet really grew (the stroke was near an edge)', (await paperBox()).w > box.w + 5, JSON.stringify({ was: box.w, now: (await paperBox()).w }))

  // 4. The saved bands keep their place on the saved sheet: edges are fractions of sourceWidth.
  let disk = null
  for (let attempt = 0; attempt < 40; attempt += 1) {
    disk = parseFamd(fs.readFileSync(notePath, 'utf8')).payload.ink
    if (disk.strokes.length >= 3) break
    await sleep(500)
  }
  const band = disk.sections.find((section) => section.id === 's1')
  const sheetShift = (disk.sourceWidth - 900) / disk.sourceWidth
  check('three strokes saved', disk.strokes.length === 3, String(disk.strokes.length))
  check('the saved band edges follow the grown sheet', disk.sourceWidth > 900 && band.left > 0.1 && band.left < 0.1 + sheetShift + 0.2 && band.width <= 1, JSON.stringify({ left: band.left, width: band.width, sourceWidth: disk.sourceWidth }))
  check('the saved subsection shares the band edges', Math.abs(disk.sections.find((section) => section.id === 's2').left - band.left) < 1e-6)
  void edge
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`section first stroke: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
