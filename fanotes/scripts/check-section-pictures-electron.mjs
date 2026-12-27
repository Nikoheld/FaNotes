// Real Electron: a picture placed on a handwriting sheet keeps its place among the ink when sections fold, unfold
// and move.
//   Regression (owner: "A picture is stuck at a section and this bugs out everything"): section edits moved the
//   ink and the bands but never the placed pictures. Folding a section left its picture on screen, stuck on top
//   of the next section; the pictures below the fold stayed behind while their ink moved up; moving a section
//   slid it away from its picture.
//   1. folding the section a picture sits in hides the picture with the body, and the picture below the fold
//      moves up with its section header
//   2. unfolding puts both back exactly where they were
//   3. moving a section (keyboard on the move grip) takes its picture along
//   4. a folded picture stays folded after reopening the note; the saved section holds its place; unfolding then
//      brings it back beside its own ink. Nothing is lost: both worksheets and every stroke are still there.
//   5. the picture still moves freely afterwards (drag)
//   6. a section shift moves the picture's own undo steps along (Ctrl+Z after a resize above it)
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
if (skipReason) { console.log(`section pictures: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('section pictures: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buffer) => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const png = (width, height, shade) => {
  const raw = Buffer.alloc((width * 3 + 1) * height, shade)
  for (let y = 0; y < height; y += 1) raw[y * (width * 3 + 1)] = 0
  const chunk = (type, data) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([length, body, sum]) }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const at = '2026-11-01T00:00:00.000Z'
const H = 2400
const pt = (x, y) => ({ x, y, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })
const stroke = (y) => ({ color: '#000000', baseWidth: 4, pressureEnabled: true, points: [pt(0.1, y), pt(0.2, y + 0.01), pt(0.3, y)] })
const profile = createProfile('section-pictures-')
const notePath = path.join(profile.vault, 'Bilder.famd')
const sheets = path.join(profile.vault, '.fanotes', 'worksheets')
// Section "Eins" (0.08–0.35) holds ws1, section "Zwei" (0.35–) holds ws2. Both bodies hold ink too.
fs.writeFileSync(notePath, serializeFamd('Bilder\n\n<!-- fanotes-worksheet:ws1 -->\n\n<!-- fanotes-worksheet:ws2 -->\n', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Bilder', paperStyle: 'grid', sourceWidth: 900, sourceHeight: H, createdAt: at, updatedAt: at,
    strokes: [stroke(0.14), stroke(0.25), stroke(0.45), stroke(0.62)],
    sections: [
      { id: 's1', top: 0.08, bodyTop: 0.08 + 72 / H, collapsed: false, title: 'Eins', hidden: null },
      { id: 's2', top: 0.35, bodyTop: 0.35 + 72 / H, collapsed: false, title: 'Zwei', hidden: null },
    ],
  },
  paperStyle: 'grid',
  worksheets: ['ws1', 'ws2'],
}))
fs.mkdirSync(sheets, { recursive: true })
const worksheet = (id, shade, placement) => {
  fs.writeFileSync(path.join(sheets, `${id}.png`), png(160, 120, shade))
  fs.writeFileSync(path.join(sheets, `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, title: id, kind: 'image', mimeType: 'image/png', sourceRelativePath: `.fanotes/worksheets/${id}.png`, dataRelativePath: `.fanotes/worksheets/${id}.json`,
    createdAt: at, updatedAt: at, textBoxes: [], placement, aspect: 0.75,
  }))
}
// A placement's y is in paper widths (the 900 px sheet width), the ink in fractions of the 2400 px sheet height.
const paperWidths = (sheetFraction) => sheetFraction * H / 900
worksheet('ws1', 0x55, { x: 0.55, y: paperWidths(0.2), width: 0.25 })
worksheet('ws2', 0x99, { x: 0.55, y: paperWidths(0.55), width: 0.25 })
const shots = process.env.SECTION_PICTURE_SHOTS || profile.temporary
const readNote = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload
const readSheet = (id) => JSON.parse(fs.readFileSync(path.join(sheets, `${id}.json`), 'utf8'))

let app = launch(profile)
let browser = null
try {
  let connected = await connect(app)
  browser = connected.browser
  let page = connected.page
  const open = async () => {
    await dismissNotices(page)
    await page.locator('.file-tree__row', { hasText: 'Bilder' }).first().click()
    await page.waitForFunction(() => document.querySelectorAll('.lw-ink-section-header').length >= 2 && document.querySelectorAll('.worksheet-layer').length === 2, null, { timeout: 60_000 })
    await sleep(2500)
  }
  await open()
  /** Paper-relative boxes (layout px), so scrolling does not count as moving. */
  const layout = () => page.evaluate(() => {
    const paper = document.querySelector('.unified-paper').getBoundingClientRect()
    const box = (el) => { if (!el || el.closest('[hidden]')) return null; const r = el.getBoundingClientRect(); return r.width ? { y: Math.round(r.top - paper.top), x: Math.round(r.left - paper.left), h: Math.round(r.height) } : null }
    const picture = (id) => box(document.querySelector(`.worksheet-layer[data-worksheet-id="${id}"] .sheet-image`))
    const titles = [...document.querySelectorAll('.lw-ink-section-title')].map((el) => { const r = el.getBoundingClientRect(); return { value: el.value ?? el.textContent ?? '', mid: r.top + r.height / 2 } })
    const headers = [...document.querySelectorAll('.lw-ink-section-header')].map((el) => {
      const r = el.getBoundingClientRect()
      const title = titles.find((entry) => entry.mid >= r.top && entry.mid <= r.bottom)?.value ?? ''
      return { title, ...box(el) }
    }).sort((a, b) => a.y - b.y)
    return { ws1: picture('ws1'), ws2: picture('ws2'), headers }
  })
  const near = (a, b, slack = 3) => Math.abs(a - b) <= slack
  const toggle = async (index) => {
    await page.locator('.lw-ink-section-toggle').nth(index).click({ force: true })
    await sleep(1500)
  }

  const start = await layout()
  check('both pictures and both bands are on the sheet', Boolean(start.ws1 && start.ws2 && start.headers.length === 2), JSON.stringify(start))
  check('ws1 sits in the first section, ws2 in the second', start.ws1.y > start.headers[0].y && start.ws1.y < start.headers[1].y && start.ws2.y > start.headers[1].y, JSON.stringify(start))
  await page.screenshot({ path: path.join(shots, 'pictures-start.png') })

  // 1. Fold "Eins".
  await toggle(0)
  const folded = await layout()
  await page.screenshot({ path: path.join(shots, 'pictures-folded.png') })
  const lift = start.headers[1].y - folded.headers[1].y
  check('folding "Eins" pulls "Zwei" up', lift > 100, JSON.stringify({ lift }))
  check('the picture in the folded body folds away with it (not left on top of "Zwei")', folded.ws1 === null, JSON.stringify(folded.ws1))
  check('the picture below the fold moves up with its section', Boolean(folded.ws2) && near(start.ws2.y - folded.ws2.y, lift), JSON.stringify({ was: start.ws2, now: folded.ws2, lift }))
  check('the picture below keeps its x and size', Boolean(folded.ws2) && near(folded.ws2.x, start.ws2.x) && near(folded.ws2.h, start.ws2.h))

  // 2. Unfold.
  await toggle(0)
  const unfolded = await layout()
  check('unfolding brings the folded picture back where it was', Boolean(unfolded.ws1) && near(unfolded.ws1.y, start.ws1.y) && near(unfolded.ws1.x, start.ws1.x) && near(unfolded.ws1.h, start.ws1.h), JSON.stringify({ was: start.ws1, now: unfolded.ws1 }))
  check('unfolding puts the picture below back too', Boolean(unfolded.ws2) && near(unfolded.ws2.y, start.ws2.y), JSON.stringify({ was: start.ws2, now: unfolded.ws2 }))

  // 3. Move "Zwei" above "Eins" with the keyboard on its move grip.
  await page.locator('.lw-ink-section-move').nth(1).focus()
  await page.keyboard.press('ArrowUp')
  await sleep(1500)
  const moved = await layout()
  await page.screenshot({ path: path.join(shots, 'pictures-moved.png') })
  const zwei = moved.headers.find((header) => header.title === 'Zwei') ?? moved.headers[0]
  const eins = moved.headers.find((header) => header.title === 'Eins') ?? moved.headers[1]
  check('"Zwei" is now on top', zwei.y < eins.y, JSON.stringify(moved.headers))
  check('the picture of "Zwei" moved with its section', Boolean(moved.ws2) && near(moved.ws2.y - zwei.y, start.ws2.y - start.headers[1].y), JSON.stringify({ was: start.ws2.y - start.headers[1].y, now: moved.ws2 && moved.ws2.y - zwei.y }))
  check('the picture of "Eins" moved with its section', Boolean(moved.ws1) && near(moved.ws1.y - eins.y, start.ws1.y - start.headers[0].y), JSON.stringify({ was: start.ws1.y - start.headers[0].y, now: moved.ws1 && moved.ws1.y - eins.y }))
  const beforeReopen = moved

  // 4. Fold "Eins" (now the second band), let it save, reopen the app.
  await toggle(1)
  const foldedAgain = await layout()
  check('folding the moved "Eins" hides its picture again', foldedAgain.ws1 === null)
  let saved = null
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(500)
    saved = readNote().ink
    if (saved.sections?.some((section) => section.collapsed && section.hidden?.pictures?.length)) break
  }
  const savedEins = saved.sections.find((section) => section.id === 's1')
  check('the saved fold holds the picture place', savedEins?.collapsed === true && savedEins.hidden?.pictures?.[0]?.id === 'ws1', JSON.stringify(savedEins?.hidden?.pictures))
  await stop(app, browser)
  app = launch(profile)
  connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await open()
  const reopened = await layout()
  check('after reopening, the folded picture is still folded away', reopened.ws1 === null, JSON.stringify(reopened.ws1))
  check('after reopening, the other picture shows', Boolean(reopened.ws2))
  await toggle(reopened.headers.findIndex((header) => header.title === 'Eins'))
  const back = await layout()
  await page.screenshot({ path: path.join(shots, 'pictures-reopened-unfolded.png') })
  const einsBack = back.headers.find((header) => header.title === 'Eins')
  const einsBefore = beforeReopen.headers.find((header) => header.title === 'Eins')
  check('unfolding after reopening brings the picture back beside its own section', Boolean(back.ws1 && einsBack) && near(back.ws1.y - einsBack.y, beforeReopen.ws1.y - einsBefore.y), JSON.stringify({ was: beforeReopen.ws1.y - einsBefore.y, now: back.ws1 && back.ws1.y - einsBack.y }))

  /**
   * Scrolls a picture to the middle of the view and returns its box once it stays put. After the reopen and the
   * unfold, ws1's top lay anywhere from 810 to 940 px in the 940 px window (where the view ends after the reopen
   * varies from run to run). From 905 px on, the middle of the picture was below the window, the press missed it and
   * "ws1 was dragged" failed (3 of 6 runs on a loaded host). Scrolling does not change a picture's place on the
   * sheet (the saved placement).
   */
  const pictureInView = async (id) => {
    const picture = page.locator(`.worksheet-layer[data-worksheet-id="${id}"] .sheet-image`)
    await picture.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'nearest' }))
    let last = null
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(100)
      const box = await picture.boundingBox()
      if (box && last && Math.abs(box.x - last.x) < 0.5 && Math.abs(box.y - last.y) < 0.5) return box
      last = box
    }
    return last
  }

  // 5. The picture is still free: drag it 120 px up and left.
  const frame = await pictureInView('ws2')
  const was = readSheet('ws2').placement
  await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height / 2)
  await sleep(300)
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2)
  await page.mouse.down()
  for (let k = 1; k <= 10; k += 1) { await page.mouse.move(frame.x + frame.width / 2 - 12 * k, frame.y + frame.height / 2 - 12 * k); await sleep(20) }
  await page.mouse.up()
  let now = was
  for (let attempt = 0; attempt < 30; attempt += 1) { await sleep(300); now = readSheet('ws2').placement; if (Math.abs(now.y - was.y) > 0.05) break }
  check('the picture still drags freely after the section edits', Math.abs(now.y - was.y) > 0.05 && Math.abs(now.x - was.x) > 0.05, JSON.stringify({ was, now }))

  // 6. A section shift moves the picture's own undo steps along: drag ws1, make "Zwei" (above it) taller, undo.
  const readPlacement = () => readSheet('ws1').placement
  const settle = async (was) => { let now = readPlacement(); for (let attempt = 0; attempt < 30; attempt += 1) { await sleep(300); now = readPlacement(); if (Math.abs(now.y - was.y) > 1e-4 || Math.abs(now.x - was.x) > 1e-4) break } return now }
  const beforeDrag = readPlacement()
  const one = await pictureInView('ws1')
  await page.mouse.click(one.x + one.width / 2, one.y + one.height / 2)
  await sleep(300)
  await page.mouse.move(one.x + one.width / 2, one.y + one.height / 2)
  await page.mouse.down()
  for (let k = 1; k <= 8; k += 1) { await page.mouse.move(one.x + one.width / 2 + 8 * k, one.y + one.height / 2 + 6 * k); await sleep(20) }
  await page.mouse.up()
  const dragged = await settle(beforeDrag)
  check('ws1 was dragged', Math.abs(dragged.y - beforeDrag.y) > 0.02, JSON.stringify({ beforeDrag, dragged, box: one }))
  const handles = await page.locator('.lw-ink-section-height').evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top))
  const upper = handles.indexOf(Math.min(...handles))
  await page.locator('.lw-ink-section-height').nth(upper).focus()
  await page.keyboard.press('Alt+ArrowDown')
  await sleep(800)
  await page.keyboard.press('Alt+ArrowDown')
  await settle(dragged)
  await sleep(2500)
  const shifted = readPlacement()
  const delta = shifted.y - dragged.y
  check('making the section above taller moves ws1 down', delta > 0.02, JSON.stringify({ dragged, shifted }))
  const now1 = await pictureInView('ws1')
  await page.mouse.click(now1.x + now1.width / 2, now1.y + now1.height / 2)
  await sleep(300)
  await page.locator('.worksheet-layer[data-worksheet-id="ws1"] .sheet-image').focus()
  await page.keyboard.press('Control+z')
  await settle(shifted)
  await sleep(2500)
  const undone = readPlacement()
  check('Ctrl+Z on the picture undoes the drag relative to the ink, not to its old absolute y', Math.abs(undone.y - (beforeDrag.y + delta)) < 0.01 && Math.abs(undone.x - beforeDrag.x) < 0.01, JSON.stringify({ beforeDrag, delta, undone }))

  // Nothing lost.
  await sleep(2500)
  const note = readNote()
  const hiddenInk = (note.ink.sections ?? []).reduce((sum, section) => sum + (section.hidden?.strokes?.length ?? 0), 0)
  check('every stroke is still in the note', note.ink.strokes.length + hiddenInk === 4, JSON.stringify({ live: note.ink.strokes.length, hiddenInk }))
  check('no stand-in for a picture was saved as ink', !JSON.stringify(note.ink).includes('sheetPictureId'))
  check('both worksheets are still part of the note', ['ws1', 'ws2'].every((id) => fs.existsSync(path.join(sheets, `${id}.json`)) && fs.readFileSync(notePath, 'utf8').includes(`fanotes-worksheet:${id}`)))
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.stack : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`section pictures: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
