// Real Electron: the height bar at the bottom of a section body can be dragged UP to make the body shorter.
//   Regression (owner, reported several times: "New height in sections still can't be moved upwards, only
//   enlarging the bar currently works"): a body never got shorter than 144 sheet px, the height a section is
//   inserted with. A freshly inserted section was already at that floor, so its bar did not move up at all, and a
//   larger empty body only moved a little before it stopped. Now a body shrinks down to the lowest ink or picture
//   in it plus the write margin, and an empty body down to a short bar that can still be grabbed.
// Every case drags the bar with the pointer the way a user does and reads the saved note back:
//   1. keyboard mode: an empty body (a section whose body ends at its own subsection) shrinks by the drag; the
//      "Neue Höhe" guide follows the pointer; Alt+ArrowUp shrinks it down to the short floor and no further
//   2. pen mode: a section inserted from the menu (body padded to the insert height) shrinks by a 100 px drag;
//      everything below moves up and the sheet shrinks by the same amount
//   3. undo and redo of that drag restore the exact saved state
//   4. a body with ink, dragged with the pen far up: the guide stops at the ink plus the margin, the drop lands
//      there, the ink does not move
//   5. a subsection shrinks by the drag, past the old 144 px floor
//   6. a body with a picture stops at the picture plus the margin; the picture stays, ink below moves up with
//      the next section
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
//   SECTION_SHRINK_SHOTS=<dir>  keep the screenshots there (before/after of the drag on the inserted section)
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
if (skipReason) { console.log(`section shrink drag: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('section shrink drag: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const near = (actual, wanted, slack) => Number.isFinite(actual) && Math.abs(actual - wanted) <= slack

// Same constants as src/lib/inkSections.ts (sheet px).
const HEADER = 72
const SUB_HEADER = 48
const MARGIN = 108
const INSERT_MIN_BODY = 144
const GRAB_MIN_BODY = 32

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buffer) => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const png = (width, height, shade) => {
  const raw = Buffer.alloc((width * 3 + 1) * height, shade)
  for (let y = 0; y < height; y += 1) raw[y * (width * 3 + 1)] = 0
  const chunk = (type, data) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([length, body, sum]) }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// The sheet, in sheet px (W wide, H tall):
//   "Eins"  100 (body 172) ink 220–280 in the body ............ next: "Zwei"
//   "Zwei"  900 (body 972) empty .............................. next: its subsection "Sub"
//   "Sub"  1200 (body 1248) empty subsection .................. next: "Drei"
//   "Drei" 1500 (body 1572) a picture in the body ............. next: "Vier"
//   "Vier" 2300 (body 2372) ink 2450–2490, the last section (its body runs to the end of the page: no bar)
const W = 1224
const H = 2800
const at = '2026-11-01T00:00:00.000Z'
const pt = (x, y) => ({ x, y: y / H, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })
const ink = (y0, y1) => ({ color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', points: Array.from({ length: 12 }, (_, k) => pt(0.15 + k * 0.01, y0 + (y1 - y0) * k / 11)) })
const band = (id, top, headerPx, parentId = null) => ({ id, parentId, left: 0, width: 1, top: top / H, bodyTop: (top + headerPx) / H, collapsed: false, title: id, hidden: null })
const profile = createProfile('section-shrink-', { lastOpenNotePath: 'Probe.famd', diagnosticsEnabled: false })
const notePath = path.join(profile.vault, 'Probe.famd')
fs.writeFileSync(notePath, serializeFamd('# Probe\n\nText davor.\n\n<!-- fanotes-worksheet:ws1 -->\n', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Probe', paperStyle: 'grid', sourceWidth: W, sourceHeight: H, createdAt: at, updatedAt: at,
    strokes: [ink(220, 280), ink(2450, 2490)],
    sections: [band('Eins', 100, HEADER), band('Zwei', 900, HEADER), band('Sub', 1200, SUB_HEADER, 'Zwei'), band('Drei', 1500, HEADER), band('Vier', 2300, HEADER)],
  },
  paperStyle: 'grid',
  worksheets: ['ws1'],
  textFields: [],
}))
const sheets = path.join(profile.vault, '.fanotes', 'worksheets')
fs.mkdirSync(sheets, { recursive: true })
fs.writeFileSync(path.join(sheets, 'ws1.png'), png(160, 120, 0x77))
// A placement's y is in paper widths of the text column (not of the ink sheet): 2.07 lands about 1650 sheet px down,
// inside "Drei" (checked on screen below).
fs.writeFileSync(path.join(sheets, 'ws1.json'), JSON.stringify({
  schemaVersion: 1, id: 'ws1', title: 'ws1', kind: 'image', mimeType: 'image/png', sourceRelativePath: '.fanotes/worksheets/ws1.png', dataRelativePath: '.fanotes/worksheets/ws1.json',
  createdAt: at, updatedAt: at, textBoxes: [], placement: { x: 0.55, y: 2.07, width: 0.2 }, aspect: 0.75,
}))
const shots = process.env.SECTION_SHRINK_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

/** The saved ink in sheet px: section edges by id, every stroke's points, the page height. */
const readSaved = () => {
  try {
    const { ink: page } = parseFamd(fs.readFileSync(notePath, 'utf8')).payload
    const h = page.sourceHeight
    const sections = Object.fromEntries(page.sections.map((section) => [section.id, { top: section.top * h, bodyTop: section.bodyTop * h, parentId: section.parentId ?? null }]))
    return { h, sections, strokes: page.strokes.map((stroke) => stroke.points.map((point) => point.y * h)), raw: page }
  } catch { return null }
}
/** Waits until the saved note satisfies `predicate` and stays the same for a moment; returns the last read either way. */
const savedWhen = async (predicate, timeout = 10_000) => {
  const deadline = Date.now() + timeout
  let last = readSaved()
  while (Date.now() < deadline) {
    await sleep(300)
    const now = readSaved()
    if (now && predicate(now)) {
      await sleep(600)
      const settled = readSaved()
      if (settled && JSON.stringify(settled.raw) === JSON.stringify(now.raw)) return settled
    }
    if (now) last = now
  }
  return last
}
const body = (state, id, nextId) => state.sections[nextId].top - state.sections[id].bodyTop
const strokesSame = (a, b, slack = 0.6) => a.length === b.length && a.every((points, i) => points.length === b[i].length && points.every((y, k) => Math.abs(y - b[i][k]) <= slack))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas') && document.querySelectorAll('.paper-view .lw-ink-section-height').length > 0 && document.querySelector('.worksheet-layer .sheet-image'), null, { timeout: 90_000 })
  await sleep(1500)

  /** The sheet in layout px: the section overlay is laid out as fractions of it. */
  const sheetBox = () => page.evaluate(() => {
    const overlay = document.querySelector('.paper-view .lw-ink-sections')
    const r = overlay.getBoundingClientRect()
    return { top: r.top, left: r.left, width: r.width, height: r.height }
  })
  const scroller = '.paper-view .unified-note-view'
  /** Scrolls so sheet px `y` sits at `fraction` of the viewport height. */
  const reveal = async (y, h, fraction = 0.5) => {
    await page.evaluate(({ y, h, fraction, selector }) => {
      const overlay = document.querySelector('.paper-view .lw-ink-sections').getBoundingClientRect()
      const view = document.querySelector(selector) ?? document.querySelector('.unified-note-view')
      const box = view.getBoundingClientRect()
      view.scrollTop += overlay.top + y / h * overlay.height - (box.top + box.height * fraction)
    }, { y, h, fraction, selector: scroller })
    await sleep(350)
  }
  /** The visible height bar whose edge is at sheet px `edge`. */
  const barAt = async (edge, h) => {
    const sheet = await sheetBox()
    const want = sheet.top + edge / h * sheet.height
    const bars = await page.evaluate(() => [...document.querySelectorAll('.paper-view .lw-ink-section-height')].map((node, index) => {
      const r = node.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { index, x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: r.bottom, visible: r.width > 0 && hit === node }
    }))
    const match = bars.filter((bar) => bar.visible).sort((a, b) => Math.abs(a.bottom - want) - Math.abs(b.bottom - want))[0]
    return match && Math.abs(match.bottom - want) <= 12 ? { ...match, scale: sheet.height / h } : null
  }
  /** The "Neue Höhe" guide in sheet px, or null while it is not shown. */
  const guideAt = async (h) => page.evaluate((h) => {
    const guide = document.querySelector('.paper-view .lw-ink-section-guide.is-drop')
    const overlay = document.querySelector('.paper-view .lw-ink-sections').getBoundingClientRect()
    if (!guide || !guide.textContent?.includes('Neue Höhe')) return null
    return (guide.getBoundingClientRect().top - overlay.top) / overlay.height * h
  }, h)
  /** Drags a bar up by `dy` layout px with the mouse or the pen; reports where the guide was before the drop. */
  const dragUp = async (bar, dy, pen = false, h = 0) => {
    const steps = 12
    const move = async (type, y, buttons) => {
      if (pen) await cdp.send('Input.dispatchMouseEvent', { type, x: bar.x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: buttons ? 0.5 : 0 })
      else if (type === 'mousePressed') await page.mouse.down()
      else if (type === 'mouseReleased') await page.mouse.up()
      else await page.mouse.move(bar.x, y)
    }
    if (!pen) await page.mouse.move(bar.x, bar.y)
    else await move('mouseMoved', bar.y, 0)
    await move('mousePressed', bar.y, 1)
    const guides = []
    for (let step = 1; step <= steps; step += 1) {
      await move('mouseMoved', bar.y - dy * step / steps, 1)
      await sleep(30)
      if (h && (step === steps / 2 || step === steps)) guides.push(await guideAt(h))
    }
    await sleep(120)
    await move('mouseReleased', bar.y - dy, 0)
    await sleep(700)
    return guides
  }
  const inputActive = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))

  let s0 = await savedWhen((state) => state.sections.Vier && state.strokes.length === 2)
  check('the synthetic note is open with its five bands', Boolean(s0?.sections?.Sub) && s0.strokes.length === 2, JSON.stringify(s0?.sections))

  // ── 1. Keyboard mode: an empty body shrinks; the guide follows; Alt+ArrowUp stops at the short floor ──────────
  check('the note opens in keyboard mode', !await inputActive())
  {
    const before = s0
    const edge = before.sections.Sub.top
    await reveal(edge, before.h, 0.7)
    const bar = await barAt(edge, before.h)
    check('keyboard mode: the bar of "Zwei" is on screen', Boolean(bar))
    if (bar) {
      const dy = 100
      const guides = await dragUp(bar, dy, false, before.h)
      const wantPx = dy / bar.scale
      check('keyboard mode: the "Neue Höhe" guide follows the pointer up', guides[0] !== null && near(guides[0], edge - wantPx / 2, 6) && near(guides[1], edge - wantPx, 6), JSON.stringify({ guides, edge, wantPx }))
      const after = await savedWhen((state) => state.h < before.h - 4)
      check('keyboard mode: dragging the bar of an empty body up 100 px makes it 100 px shorter', near(body(before, 'Zwei', 'Sub') - body(after, 'Zwei', 'Sub'), wantPx, 4), JSON.stringify({ before: body(before, 'Zwei', 'Sub'), after: body(after, 'Zwei', 'Sub'), wantPx }))
      check('keyboard mode: the subsection below moved up with it', near(before.sections.Sub.top - after.sections.Sub.top, wantPx, 4) && near(before.sections.Drei.top - after.sections.Drei.top, wantPx, 4))
      check('keyboard mode: the sheet shrank by the same amount', near(before.h - after.h, wantPx, 4), JSON.stringify({ was: before.h, now: after.h }))
      check('keyboard mode: the section above did not move', near(after.sections.Zwei.top, before.sections.Zwei.top, 0.6) && near(after.sections.Eins.top, before.sections.Eins.top, 0.6))
      check('keyboard mode: the ink in "Eins" did not move', strokesSame([after.strokes[0]], [before.strokes[0]]))
      // Alt+ArrowUp on the focused bar shrinks 48 px a press, and stops at the short floor.
      await page.locator('.paper-view .lw-ink-section-height').nth(bar.index).focus()
      for (let press = 0; press < 5; press += 1) { await page.keyboard.press('Alt+ArrowUp'); await sleep(250) }
      const floor = await savedWhen((state) => near(body(state, 'Zwei', 'Sub'), GRAB_MIN_BODY, 2))
      check(`keyboard mode: Alt+ArrowUp shrinks an empty body to ${GRAB_MIN_BODY} px and no further`, near(body(floor, 'Zwei', 'Sub'), GRAB_MIN_BODY, 2), String(body(floor, 'Zwei', 'Sub')))
      const grab = await barAt(floor.sections.Sub.top, floor.h)
      check('keyboard mode: the bar of the shortest body can still be grabbed', Boolean(grab))
      s0 = floor
    }
  }

  // ── 2. Pen mode: insert a section from the menu, drag its bar up 100 px ─────────────────────────────────────
  await page.keyboard.press('Control+d')
  await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 }).catch(() => {})
  await sleep(600)
  check('pen mode is on', await inputActive())
  const known = new Set(Object.keys(s0.sections))
  // Tap 100 px above "Zwei": the new body would be 100 px, so it is inserted 144 px tall.
  const tapY = s0.sections.Zwei.top - 100
  await reveal(tapY, s0.h, 0.5)
  await page.locator('.lw-draw-toolbar button[aria-label="Mehr Werkzeuge"]').first().click()
  await page.locator('[role="menuitem"][aria-label="Abschnitt"]').first().click()
  await sleep(300)
  {
    const sheet = await sheetBox()
    await page.mouse.click(sheet.left + sheet.width * 0.5, sheet.top + tapY / s0.h * sheet.height)
  }
  const inserted = await savedWhen((state) => Object.keys(state.sections).length === 6)
  const newId = Object.keys(inserted.sections).find((id) => !known.has(id))
  check('a section was inserted from the menu', Boolean(newId), JSON.stringify(Object.keys(inserted.sections)))
  let afterInsertDrag = inserted
  if (newId) {
    const before = inserted
    check(`the inserted section got the insert height (${INSERT_MIN_BODY} px)`, near(body(before, newId, 'Zwei'), INSERT_MIN_BODY, 2), String(body(before, newId, 'Zwei')))
    await reveal(before.sections.Zwei.top, before.h, 0.6)
    const bar = await barAt(before.sections.Zwei.top, before.h)
    check('the inserted section shows its height bar', Boolean(bar))
    if (bar) {
      if (shots) await page.screenshot({ path: path.join(shots, 'shrink-inserted-before.png') })
      const dy = 100
      const wantPx = Math.min(dy / bar.scale, INSERT_MIN_BODY - GRAB_MIN_BODY)
      await dragUp(bar, dy)
      const after = await savedWhen((state) => state.h < before.h - 4)
      if (shots) await page.screenshot({ path: path.join(shots, 'shrink-inserted-after.png') })
      check('pen mode: the bar of a freshly inserted section moves up 100 px (the body gets shorter)', near(body(before, newId, 'Zwei') - body(after, newId, 'Zwei'), wantPx, 4), JSON.stringify({ before: body(before, newId, 'Zwei'), after: body(after, newId, 'Zwei'), wantPx }))
      check('pen mode: everything below moved up by the same amount', ['Zwei', 'Sub', 'Drei', 'Vier'].every((id) => near(before.sections[id].top - after.sections[id].top, wantPx, 4)) && near(before.strokes[1][0] - after.strokes[1][0], wantPx, 4), JSON.stringify(Object.fromEntries(['Zwei', 'Sub', 'Drei', 'Vier'].map((id) => [id, before.sections[id].top - after.sections[id].top]))))
      check('pen mode: the sheet shrank by the same amount', near(before.h - after.h, wantPx, 4), JSON.stringify({ was: before.h, now: after.h }))
      check('pen mode: the inserted header and the ink above stay put', near(after.sections[newId].top, before.sections[newId].top, 0.6) && strokesSame([after.strokes[0]], [before.strokes[0]]))
      afterInsertDrag = after

      // ── 3. Undo and redo restore exactly ────────────────────────────────────────────────────────────────
      await page.keyboard.press('Control+z')
      const undone = await savedWhen((state) => near(state.h, before.h, 0.6))
      const sameEdges = (a, b) => Object.keys(b.sections).every((id) => a.sections[id] && near(a.sections[id].top, b.sections[id].top, 0.6) && near(a.sections[id].bodyTop, b.sections[id].bodyTop, 0.6))
      check('undo restores the sheet height, every band and every stroke exactly', after.h < before.h - 4 && near(undone.h, before.h, 0.6) && sameEdges(undone, before) && strokesSame(undone.strokes, before.strokes), JSON.stringify({ h: [before.h, undone.h], zwei: [before.sections.Zwei.top, undone.sections.Zwei.top] }))
      await page.keyboard.press('Control+Shift+z')
      const redone = await savedWhen((state) => near(state.h, after.h, 0.6))
      check('redo repeats the shrink exactly', after.h < before.h - 4 && near(redone.h, after.h, 0.6) && sameEdges(redone, after) && strokesSame(redone.strokes, after.strokes), JSON.stringify({ h: [after.h, redone.h] }))
      afterInsertDrag = redone
    }
  }

  // ── 4. A body with ink, dragged up far with the pen: stops at the ink plus the margin ───────────────────────
  if (newId) {
    const before = afterInsertDrag
    const edge = before.sections[newId].top
    await reveal(edge, before.h, 0.85)
    const bar = await barAt(edge, before.h)
    check('the bar of "Eins" (above the inserted section) is on screen', Boolean(bar))
    if (bar) {
      const inkBottom = Math.max(...before.strokes[0])
      const limitEdge = inkBottom + MARGIN
      const dy = Math.min(600, (edge - before.sections.Eins.top) * bar.scale)
      const guides = await dragUp(bar, dy, true, before.h)
      check('pen drag: the "Neue Höhe" guide stops at the ink plus the margin', near(guides[1], limitEdge, 4), JSON.stringify({ guide: guides[1], limitEdge }))
      const after = await savedWhen((state) => state.h < before.h - 4)
      check('pen drag: the body shrinks down to the lowest ink plus the margin and stops there', near(after.sections[newId].top, limitEdge, 3), JSON.stringify({ edge: after.sections[newId].top, limitEdge }))
      check('pen drag: the ink in the body did not move', strokesSame([after.strokes[0]], [before.strokes[0]]))
      check('pen drag: the content below moved up by the same amount', near(before.strokes[1][0] - after.strokes[1][0], edge - after.sections[newId].top, 3) && near(before.h - after.h, edge - after.sections[newId].top, 3))
      afterInsertDrag = after
    }
  }

  // ── 5. A subsection shrinks ──────────────────────────────────────────────────────────────────────────────
  {
    const before = await savedWhen(() => true, 1500)
    const edge = before.sections.Drei.top
    await reveal(edge, before.h, 0.7)
    const bar = await barAt(edge, before.h)
    check('the bar of the subsection is on screen', Boolean(bar))
    if (bar) {
      const dy = 150
      const wantPx = dy / bar.scale
      await dragUp(bar, dy)
      const after = await savedWhen((state) => state.h < before.h - 4)
      check('subsection: dragging its bar up 150 px makes its body 150 px shorter', near(body(before, 'Sub', 'Drei') - body(after, 'Sub', 'Drei'), wantPx, 4), JSON.stringify({ before: body(before, 'Sub', 'Drei'), after: body(after, 'Sub', 'Drei'), wantPx }))
      check('subsection: the section below moved up with it', near(before.sections.Drei.top - after.sections.Drei.top, wantPx, 4) && near(before.sections.Vier.top - after.sections.Vier.top, wantPx, 4))
    }
  }

  // ── 6. A body with a picture: stops at the picture plus the margin; the picture stays ────────────────────────
  {
    const before = await savedWhen(() => true, 1500)
    const edge = before.sections.Vier.top
    await reveal(edge, before.h, 0.85)
    const bar = await barAt(edge, before.h)
    check('the bar of "Drei" (holds the picture) is on screen', Boolean(bar))
    if (bar) {
      const picture = async () => page.evaluate(() => {
        const overlay = document.querySelector('.paper-view .lw-ink-sections').getBoundingClientRect()
        const r = document.querySelector('.worksheet-layer[data-worksheet-id="ws1"] .sheet-image').getBoundingClientRect()
        return { top: r.top - overlay.top, bottom: r.bottom - overlay.top, h: overlay.height }
      })
      const pic = await picture()
      const pictureBottom = pic.bottom / pic.h * before.h
      check('the picture sits inside "Drei"', pic.top / pic.h * before.h > before.sections.Drei.bodyTop && pictureBottom < edge, JSON.stringify({ pictureBottom, drei: before.sections.Drei.bodyTop, edge }))
      const limitEdge = pictureBottom + MARGIN
      const dy = Math.min(500, (edge - before.sections.Drei.top) * bar.scale)
      const guides = await dragUp(bar, dy, false, before.h)
      check('picture: the "Neue Höhe" guide stops at the picture plus the margin', near(guides[1], limitEdge, 6), JSON.stringify({ guide: guides[1], limitEdge }))
      const after = await savedWhen((state) => state.h < before.h - 4)
      const shrunk = edge - after.sections.Vier.top
      check('picture: the body shrinks down to the picture plus the margin and stops there', near(after.sections.Vier.top, limitEdge, 6), JSON.stringify({ edge: after.sections.Vier.top, limitEdge }))
      const picAfter = await picture()
      check('picture: the picture did not move', near(picAfter.top, pic.top, 2) && near(picAfter.bottom, pic.bottom, 2), JSON.stringify({ was: pic, now: picAfter }))
      check('picture: the ink in the last section moved up with it', shrunk > 4 && near(before.strokes[1][0] - after.strokes[1][0], shrunk, 3), JSON.stringify({ shrunk, ink: before.strokes[1][0] - after.strokes[1][0] }))
    }
  }

  // Nothing lost.
  const end = await savedWhen(() => true, 1500)
  check('both strokes are still in the note, each with all its points', end.strokes.length === 2 && end.strokes.every((points) => points.length === 12))
  check('the last section has no bar (its body runs to the end of the page)', await page.evaluate(() => document.querySelectorAll('.paper-view .lw-ink-section-height').length) === 5)
  check('the picture is still part of the note', fs.readFileSync(notePath, 'utf8').includes('fanotes-worksheet:ws1') && fs.existsSync(path.join(sheets, 'ws1.json')))
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.stack : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`section shrink drag: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
