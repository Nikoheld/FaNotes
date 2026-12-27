// Real Electron: a figure makes room only where it reaches past the sheet, and then nothing of the note changes its place.
//   - A figure well inside the sheet leaves the page as it is, although a pen that writes there gets its margin.
//   - One over the left, right or bottom edge gets paper around it (over the top edge the sheet stays as it is). Typed text, sections, text box, link, picture and ink stay
//     where they are on the screen; in the file every point of the ink moved by the recorded page origin and nothing else;
//     after closing and opening again everything lies in the same place to each other. The same after one undo.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`figure room: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('figure room: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const { ok } = reporter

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
const profile = createProfile('figure-room-')
const bar = {
  color: '#00ffff', baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.4 + 0.3 * k / 19, y: 0.3 + 0.002 * k, t: k * 8, pressure: 0.5 })),
}
const NOTES = ['Innen', 'Links', 'Linksweg', 'Rechts', 'Unten', 'Oben']
fs.mkdirSync(path.join(profile.vault, '.fanotes', 'worksheets'), { recursive: true })
for (const [index, name] of NOTES.entries()) {
  const id = `ws${index}`
  fs.writeFileSync(path.join(profile.vault, `${name}.famd`), serializeFamd(`Getippter Satz\n\n<!-- fanotes-worksheet:${id} -->\n\n`, {
    ...emptyFamdPayload(at),
    ink: {
      schemaVersion: 1, title: name, paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [bar],
      sections: [{ id: 's1', top: 0.42, bodyTop: 0.46, collapsed: false, left: 0.3, width: 0.9, title: 'Mein Abschnitt', hidden: null }],
    },
    paperStyle: 'grid',
    worksheets: [id],
    textFields: [{ id: 'tf1', page: 1, x: 0.5, y: 0.35, width: 0.2, fontSize: 14, text: 'Textfeld', color: '#000000' }],
    noteLinks: [{ id: 'nl-1', sourcePath: `${name}.famd`, targetPath: 'Ziel.md', page: 1, x: 0.8, y: 0.3, style: 'symbol', label: 'Ziel' }],
  }))
  fs.writeFileSync(path.join(profile.vault, '.fanotes', 'worksheets', `${id}.png`), png(120, 90))
  fs.writeFileSync(path.join(profile.vault, '.fanotes', 'worksheets', `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, title: 'Bild', kind: 'image', mimeType: 'image/png', sourceRelativePath: `.fanotes/worksheets/${id}.png`, dataRelativePath: `.fanotes/worksheets/${id}.json`,
    createdAt: at, updatedAt: at, textBoxes: [], placement: { x: 0.62, y: 0.12, width: 0.15 }, aspect: 0.75,
  }))
}
fs.writeFileSync(path.join(profile.vault, 'Ziel.md'), '# Ziel\n')
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const pen = async (points) => {
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(900)
  }
  const inkOf = (name) => parseFamd(fs.readFileSync(path.join(profile.vault, `${name}.famd`), 'utf8')).payload.ink
  /** Everything of the note on the screen, in client px; the bar is read from the ink canvas. */
  const places = () => page.evaluate(() => {
    const of = (node) => { const r = node.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }
    const line = [...document.querySelectorAll('.paper-view .cm-line')].find((node) => node.textContent.includes('Getippter Satz'))
    const range = document.createRange(); range.selectNodeContents(line)
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const { width, height } = canvas
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data
    let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1]
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      if (data[i + 3] < 160 || data[i] > 90 || data[i + 1] < 200 || data[i + 2] < 200) continue
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
    }
    const box = canvas.getBoundingClientRect()
    const scale = box.width / width
    return {
      text: of(range), ink: [box.left + x0 * scale, box.top + y0 * scale, (x1 - x0) * scale, (y1 - y0) * scale],
      section: of(document.querySelector('.lw-ink-section-header')), field: of(document.querySelector('.note-text-field')),
      link: of(document.querySelector('.note-link-wrap')), picture: of(document.querySelector('.sheet-image, .worksheet-page')),
    }
  })
  const apart = (from, to, toText = false) => Object.entries(from).flatMap(([key, rect]) => {
    const drift = rect.map((value, k) => (to[key][k] - (toText && k < 2 ? to.text[k] : 0)) - (value - (toText && k < 2 ? from.text[k] : 0)))
    return drift.every((value) => Math.abs(value) < 1.5) ? [] : [`${key} ${drift.map((value) => value.toFixed(1)).join(' ')}`]
  })
  const open = async (name) => {
    await openFile(page, name)
    await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent.trim() === title && document.querySelector('.paper-view .unified-paper canvas') && document.querySelector('.note-text-field') && document.querySelector('.note-link-wrap'), name)
    await sleep(1500)
    if (!await page.evaluate(() => Boolean(document.querySelector('canvas.lw-tablet-canvas-live.is-input-active')))) await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))
    await sleep(700)
  }
  const reopen = async (name) => {
    await openFile(page, 'Ziel')
    await page.waitForFunction(() => document.querySelector('.note-tab.active')?.textContent.trim() === 'Ziel')
    await sleep(500)
    await open(name)
  }
  const figures = async () => { await page.locator('.lw-draw-toolbar button[aria-label="Figuren"]').first().click(); await sleep(400) }
  const paper = () => page.evaluate(() => { const node = document.querySelector('.unified-paper'); const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, scale: r.width / node.offsetWidth } })
  /** The bar in the file: how far its points lie from where they were written, apart from the page's own origin. */
  const offOrigin = (ink) => {
    const saved = ink.strokes.find((stroke) => stroke.color === bar.color)
    return Math.max(...bar.points.map((point, k) => Math.hypot(
      saved.points[k].x * ink.sourceWidth - (ink.sourceOriginX ?? 0) - point.x * 900, saved.points[k].y * ink.sourceHeight - (ink.sourceOriginY ?? 0) - point.y * 1273)))
  }
  const facts = (ink) => ({ origin: [ink.sourceOriginX ?? 0, ink.sourceOriginY ?? 0], page: [ink.sourceWidth, ink.sourceHeight], off: Number(offOrigin(ink).toFixed(4)) })

  for (const name of NOTES) {
    await open(name)
    // The edge in question in view: a note opens where it was last read.
    await page.evaluate((bottom) => {
      const sheet = document.querySelector('.unified-paper').getBoundingClientRect()
      document.querySelector('.unified-note-view').scrollTop += bottom ? sheet.bottom - 800 : sheet.top - 130
    }, name === 'Unten')
    await sleep(500)
    const before = await places()
    await figures()
    const sheet = await paper()
    const pageBefore = { w: Math.max(900, Math.round((sheet.right - sheet.left) / sheet.scale)), h: 1273 }
    const spot = name === 'Innen' ? { x: sheet.left + 100 * sheet.scale, y: 760 }
      : name.startsWith('Links') ? { x: sheet.left + 24 * sheet.scale, y: 760 }
        : name === 'Rechts' ? { x: sheet.right - 24 * sheet.scale, y: 760 }
          : { x: sheet.left + 500 * sheet.scale, y: name === 'Unten' ? sheet.bottom - 24 * sheet.scale : sheet.top + 24 * sheet.scale }
    await pen([spot])
    await figures()
    const now = await places()
    ok(`${name}: nothing of the note moves on the screen`, apart(before, now).length === 0, apart(before, now).join(' | '))
    const placed = await until(() => { const ink = inkOf(name); return ink.strokes.length === 2 && ink }, 'the figure in the file')
    const saved = facts(placed)
    const [wide, high] = [saved.page[0] > pageBefore.w + 50, saved.page[1] > pageBefore.h + 50]
    const [leftwards, upwards] = saved.origin.map((value) => value > 0)
    const want = { Links: 'left', Linksweg: 'left', Rechts: 'right', Unten: 'down' }[name] ?? 'nowhere'
    const grew = upwards ? 'up' : leftwards ? 'left' : wide ? 'right' : high ? 'down' : 'nowhere'
    ok(`${name}: the page grows ${want}`, grew === want, JSON.stringify({ grew, was: pageBefore, ...saved }))
    ok(`${name}: the ink in the file moved by the page origin and nothing else`, saved.off < 0.05, `${saved.off} px`)
    if (name.endsWith('weg')) {
      await page.keyboard.press('Control+z')
      await sleep(600)
      const undone = await places()
      ok(`${name}: nor does undo move anything`, apart(before, undone).length === 0, apart(before, undone).join(' | '))
      const left = facts(await until(() => { const ink = inkOf(name); return ink.strokes.length === 1 && ink }, 'the undo in the file'))
      ok(`${name}: undo takes the figure only, the ink stays`, left.off < 0.05, JSON.stringify(left))
    }
    await reopen(name)
    const again = await places()
    ok(`${name}: opened again everything lies in the same place to each other`, apart(before, again, true).length === 0, apart(before, again, true).join(' | '))
    if (name === 'Innen') {
      // The other rule, for comparison: a pen that writes where the figure lies gets its margin on the left.
      await page.locator('.lw-draw-toolbar button[aria-label="Schreiben"], .lw-draw-toolbar button:has-text("Schreiben")').first().click()
      await sleep(300)
      const { left, scale } = await paper()
      await pen(Array.from({ length: 12 }, (_, k) => ({ x: left + (40 + k * 10) * scale, y: 640 + k * 0.5 })))
      const written = facts(await until(() => { const ink = inkOf(name); return ink.strokes.length === 3 && ink }, 'the stroke in the file'))
      ok(`${name}: a pen stroke at the same place still gets its margin`, written.origin[0] > 0 && written.off < 0.05, JSON.stringify(written))
    }
  }
} catch (error) {
  ok('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`figure room: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
