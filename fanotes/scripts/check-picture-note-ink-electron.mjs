// Real Electron: handwriting near the edges of a note with a placed picture (found 2026-12-27).
//   Such a sheet is as high as its text column makes it, about 91 % of its page with the usual column. A stroke that made
//   the sheet grow at the top or bottom was saved as one point, and every later stroke landed up to 130 px beside the pen.
//   - Strokes over the bottom edge (three growths), at the top, on the left and in the middle: every point is saved, and
//     the ink is seen where the pen was. Also after undo and after closing and opening again. In four text column widths.
//   - The same with a picture pasted into the open note, and after it was removed again; a fast stroke; a sheet that
//     changes its size under the pen; a held line; the eraser; ink moved with the lasso; a figure at the bottom edge.
//   - The left edge with a picture that cannot move right by the new paper (at the end of the writing column, as wide as it,
//     one of two, folded away, unreadable): no paper is added there, nothing moves, ink over the edge is kept.
//   - Opening such a note changes nothing in it. The same note without a picture is the control.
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
if (skipReason) { console.log(`picture note ink: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('picture note ink: skipped (no playwright-core)'); process.exit(77) }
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
// PICTURE_NOTE_ONLY="Werkzeuge,Spalte 820" runs only those notes.
const wanted = (process.env.PICTURE_NOTE_ONLY || '').split(',').filter(Boolean)
const only = (names) => names.filter((name) => !wanted.length || wanted.includes(name))
const at = '2026-11-01T00:00:00.000Z'
const profile = createProfile('picture-note-ink-')
const bar = {
  color: '#00ffff', baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.4 + 0.3 * k / 19, y: 0.3, t: k * 8, pressure: 0.5 })),
}
// Placed pictures of a note (x and width in widths of the writing column); the others have one far on the left.
const PLACES = {
  Rechts: [[0.85, 0.15]], 'Ein Schritt': [[0.62, 0.2]], Breit: [[0, 1]], 'Zwei Bilder': [[0.1, 0.15], [0.85, 0.15]],
  Gefaltet: [[0.85, 0.15]], Unlesbar: [[0.1, 0.15]],
}
const file = (name) => path.join(profile.vault, `${name}.famd`)
fs.mkdirSync(path.join(profile.vault, '.fanotes', 'worksheets'), { recursive: true })
const NOTES = ['Spalte 820', 'Spalte 560', 'Spalte 900', 'Spalte 1200', 'Ohne Bild', 'Eingefuegt', 'Werkzeuge', 'Werkzeuge ohne Bild', 'Groesse', 'Ansicht', 'Nur offen', ...Object.keys(PLACES)]
for (const [index, name] of NOTES.entries()) {
  const places = PLACES[name] ?? [[0.1, 0.15]]
  const ids = places.map((_, k) => `ws${index}${k ? `n${k}` : ''}`)
  const withPicture = !/ohne Bild$/iu.test(name) && name !== 'Eingefuegt'
  fs.writeFileSync(file(name), serializeFamd(`Getippter Satz\n\n${withPicture ? ids.map((id) => `<!-- fanotes-worksheet:${id} -->\n\n`).join('') : ''}`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [bar],
      ...(name === 'Gefaltet' ? { sections: [{ id: 's1', top: 0.12, bodyTop: 0.16, collapsed: true, left: 0, width: 1, title: 'Zu', hidden: { widthPx: 900, heightPx: 200, strokes: [], sections: [], pictures: [{ id: ids[0], y: 0.3 }] } }] } : {}) },
    paperStyle: 'plain', worksheets: withPicture ? ids : [],
  }))
  if (!withPicture || name === 'Unlesbar') continue
  for (const [k, id] of ids.entries()) {
    const [x, width] = places[k]
    fs.writeFileSync(path.join(profile.vault, '.fanotes', 'worksheets', `${id}.png`), png(120, 90))
    fs.writeFileSync(path.join(profile.vault, '.fanotes', 'worksheets', `${id}.json`), JSON.stringify({
      schemaVersion: 1, id, title: 'Bild', kind: 'image', mimeType: 'image/png', sourceRelativePath: `.fanotes/worksheets/${id}.png`, dataRelativePath: `.fanotes/worksheets/${id}.json`,
      createdAt: at, updatedAt: at, textBoxes: [], placement: { x, y: 0.2, width }, aspect: 0.75,
    }))
  }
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
  const pen = async (points, { gap = 14, hold = 0, during = null } = {}) => {
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const [index, point] of points.slice(1).entries()) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base })
      if (gap) await sleep(gap)
      if (during && index === 3) await during()
    }
    if (hold) await sleep(hold)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(500)
  }
  const strokesOf = (name) => parseFamd(fs.readFileSync(file(name), 'utf8')).payload.ink.strokes
  const sheet = () => page.evaluate(() => {
    const node = document.querySelector('.unified-paper'); const box = node.getBoundingClientRect()
    const line = [...document.querySelectorAll('.paper-view .cm-line')].find((item) => item.textContent.includes('Getippter Satz'))
    const range = document.createRange(); range.selectNodeContents(line); const text = range.getBoundingClientRect()
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, text: { x: text.left, y: text.top }, share: node.offsetHeight / parseFloat(node.style.getPropertyValue('--ink-page-height')) }
  })
  const bring = async (what, y) => {
    await page.evaluate(([edge, to]) => {
      const box = document.querySelector('.unified-paper').getBoundingClientRect()
      document.querySelector('.unified-note-view').scrollTop += edge === 'bottom' ? box.bottom - to : edge === 'top' ? box.top - to : edge
    }, [what, y])
    await sleep(300)
  }
  /** Distance in px from (x, y) to the nearest dark ink in that column; null when there is none within 200 px. */
  const inkFrom = ({ x, y }) => page.evaluate(([px, py]) => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const box = canvas.getBoundingClientRect(); const scale = canvas.width / box.width
    const column = canvas.getContext('2d', { willReadFrequently: true }).getImageData(Math.round((px - box.left) * scale), 0, 1, canvas.height).data
    let run = []; const middles = []
    for (let row = 0; row <= canvas.height; row += 1) {
      if (row < canvas.height && column[row * 4 + 3] > 160 && column[row * 4 + 1] < 120) run.push(row)
      else if (run.length) { middles.push(box.top + (run[0] + run.at(-1) + 1) / 2 / scale - py); run = [] }
    }
    const nearest = middles.sort((a, b) => Math.abs(a) - Math.abs(b))[0]
    return nearest === undefined || Math.abs(nearest) > 200 ? null : Math.round(nearest * 10) / 10
  }, [x, y])
  const onPen = (value) => value !== null && Math.abs(value) <= 1.6
  const open = async (name, ink = true) => {
    await openFile(page, name)
    await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent.trim() === title && document.querySelector('.paper-view .cm-line'), name)
    await sleep(1300)
    if (!ink) return
    if (!await page.evaluate(() => Boolean(document.querySelector('canvas.lw-tablet-canvas-live.is-input-active')))) await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))
    await sleep(500)
  }
  const reopen = async (name) => { await sleep(900); await openFile(page, 'Ziel'); await page.waitForFunction(() => document.querySelector('.note-tab.active')?.textContent.trim() === 'Ziel'); await sleep(300); await open(name) }
  const column = (width) => page.evaluate((value) => { for (const node of [document.documentElement, ...document.querySelectorAll('[style*="--content-width"]')]) node.style.setProperty('--content-width', `${value}px`) }, width)
  const tool = async (label) => { await page.locator(`.lw-draw-toolbar button[aria-label="${label}"], .lw-draw-toolbar button:has-text("${label}")`).first().click(); await sleep(250) }

  /** Where the points of a stroke lie across the page: stays the same when the page grows. */
  const across = (stroke) => JSON.stringify(stroke.points.map((point) => point.x))
  /**
   * One stroke `label` on note `name`; remembers where it lies to the typed text. `erased`: a stroke was just rubbed out
   * and that may reach the file only after this look at it. Then the number of strokes says nothing, the new stroke does.
   */
  const write = async (marks, name, label, options = {}) => {
    const { edge = 'middle', x = 640 } = options
    if (edge === 'bottom') await bring('bottom', 800); else await bring('top', 130)
    const box = await sheet()
    const start = { x: edge === 'left' ? box.left + 30 : box.left + x, y: edge === 'bottom' ? box.bottom - (options.lift ?? 30) : edge === 'top' ? box.top + 30 : options.y ?? 660 }
    const points = options.points?.(start, box) ?? Array.from({ length: 10 }, (_, k) => ({ x: start.x + k * 7, y: start.y + k * 0.4 }))
    const probe = options.probe?.(start, box) ?? points[5]
    const old = strokesOf(name); const known = old.length; const oldAcross = new Set(old.map(across))
    const arrived = (strokes) => options.erased ? strokes.length > 0 && !oldAcross.has(across(strokes.at(-1))) : strokes.length > known
    await pen(points, options)
    const now = await inkFrom(probe)
    const after = await sheet()
    marks.push({ label, x: probe.x - after.text.x, y: probe.y - after.text.y })
    let saved = null
    await until(() => { saved = strokesOf(name); return arrived(saved) }, `${label} in the file`, 9000).catch(() => {})
    const count = arrived(saved) ? saved.at(-1).points.length : 0
    const enough = options.enough ?? points.length
    return [...(onPen(now) ? [] : [`${label}: ink ${now === null ? 'not there' : `${now} px off`}`]), ...(count >= enough ? [] : [`${label}: ${count} of ${points.length} points saved`])]
  }
  const stillThere = async (marks) => {
    const wrong = []
    for (const mark of marks) {
      const before = await sheet()
      await bring(before.text.y + mark.y - 560)
      const { text } = await sheet()
      const off = await inkFrom({ x: text.x + mark.x, y: text.y + mark.y })
      if (!onPen(off)) wrong.push(`${mark.label} ${off === null ? 'gone' : `${off} px off`}`)
    }
    return wrong
  }
  const round = async (name, title, marks = []) => {
    const problems = []
    for (const [label, options] of [
      ['bottom 1', { edge: 'bottom', x: 300 }], ['middle after bottom', { x: 420 }], ['bottom 2', { edge: 'bottom', x: 420 }], ['bottom 3', { edge: 'bottom', x: 540 }],
      ['top 1', { edge: 'top', x: 540 }], ['top 2', { edge: 'top', x: 660 }], ['left', { edge: 'left', y: 720 }], ['middle at the end', { x: 760, y: 760 }],
    ]) problems.push(...await write(marks, name, label, options))
    ok(`${title}: every stroke is saved whole and seen under the pen`, problems.length === 0, problems.join(' | '))
    const later = await stillThere(marks)
    ok(`${title}: all of them keep their place beside the typed text`, later.length === 0, later.join(' | '))
    return marks
  }

  // ---- Opening changes nothing ------------------------------------------------------------------------
  await column(820)
  const untouched = fs.readFileSync(file('Nur offen'))
  await open('Nur offen')
  await reopen('Nur offen')
  await openFile(page, 'Ziel')
  await sleep(2500)
  // Apart from its statistics (when it was last opened).
  const noted = (bytes) => { const { payload, ...rest } = parseFamd(bytes.toString('utf8')); const { pageStats: _stats, ...kept } = payload; return JSON.stringify([rest, kept]) }
  ok('opening a note with a picture changes neither its ink nor its text', noted(fs.readFileSync(file('Nur offen'))) === noted(untouched))

  // ---- The edges, in four text columns, and without a picture ------------------------------------------
  for (const name of only(['Ohne Bild', 'Spalte 820', 'Spalte 560', 'Spalte 900', 'Spalte 1200'])) {
    await column(Number(name.split(' ')[1]) || 820)
    await open(name)
    const share = (await sheet()).share
    const marks = await round(name, `${name} (sheet ${Math.round(share * 100)} % of its page)`)
    await bring('top', 130)
    await page.keyboard.press('Control+z')
    await sleep(500)
    const last = marks.pop()
    const undone = [...await stillThere(marks), ...(onPen(await (async () => { const { text } = await sheet(); return inkFrom({ x: text.x + last.x, y: text.y + last.y }) })()) ? ['the undone stroke is still there'] : [])]
    ok(`${name}: undo takes the last stroke only`, undone.length === 0, undone.join(' | '))
    await reopen(name)
    const again = await stillThere(marks)
    ok(`${name}: the same after opening again`, again.length === 0, again.join(' | '))
  }
  await column(820)

  // ---- A picture pasted into the open note, then removed -------------------------------------------------
  if (only(['Eingefuegt']).length) {
    await open('Eingefuegt')
    const paste = () => page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'bild.png', { type: 'image/png' }))
      const target = document.querySelector('.cm-content'); target.focus()
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    }, png(200, 150).toString('base64'))
    await page.keyboard.press('Control+d'); await sleep(500)
    await paste()
    await page.locator('.sheet-image.is-floating').waitFor({ timeout: 10_000 })
    await sleep(1200)
    await open('Eingefuegt')
    await round('Eingefuegt', `picture pasted into the open note (sheet ${Math.round((await sheet()).share * 100)} %)`)
    await bring('top', 130)
    await page.keyboard.press('Control+d'); await sleep(500)
    await page.locator('.sheet-image').first().click({ position: { x: 20, y: 20 } }); await sleep(300)
    await page.keyboard.press('Delete')
    await page.locator('.sheet-image').waitFor({ state: 'detached', timeout: 10_000 })
    await sleep(800)
    await open('Eingefuegt')
    const problems = []
    for (const [label, options] of [['bottom', { edge: 'bottom', x: 220 }], ['top', { edge: 'top', x: 220 }], ['middle', { x: 860, y: 700 }]]) problems.push(...await write([], 'Eingefuegt', label, options))
    ok('picture removed again: strokes are whole and under the pen', problems.length === 0, problems.join(' | '))
  }

  // ---- The sheet changes under the pen ---------------------------------------------------------------------
  if (only(['Groesse']).length) {
    await open('Groesse')
    await write([], 'Groesse', 'bottom', { edge: 'bottom', x: 300, during: () => column(700), enough: 1 })
    await sleep(600)
    let problems = await write([], 'Groesse', 'middle', { x: 420 })
    ok('text column changed while the pen grew the sheet: the next stroke is under the pen', problems.length === 0, problems.join(' | '))
    await column(820); await sleep(500)
    await write([], 'Groesse', 'bottom', { edge: 'bottom', x: 420, during: () => page.setViewportSize({ width: 1240, height: 860 }), enough: 1 })
    await sleep(600)
    problems = [...await write([], 'Groesse', 'middle', { x: 520 }), ...await write([], 'Groesse', 'bottom', { edge: 'bottom', x: 560 }), ...await write([], 'Groesse', 'middle', { x: 640, y: 700 })]
    ok('window changed while the pen grew the sheet: the next strokes are under the pen', problems.length === 0, problems.join(' | '))
    await page.setViewportSize({ width: 1440, height: 940 }); await sleep(600)
  }

  if (only(['Ansicht']).length) {
    await open('Ansicht')
    const look = () => page.evaluate(() => { const box = document.querySelector('.unified-paper').getBoundingClientRect(); return `${Math.round(box.left)} ${Math.round(box.width)} ${document.querySelector('.unified-note-view').clientWidth}` })
    const side = () => page.evaluate(() => document.querySelector('button[aria-label^="Seitenleiste"]').click())
    for (const [what, change, back] of [
      ['zoom', () => page.keyboard.press('Control+='), () => page.keyboard.press('Control+-')],
      ['side panel', side, side],
      ['split view', () => page.keyboard.press('Control+\\'), () => page.keyboard.press('Control+\\')],
    ]) {
      const before = await look()
      await write([], 'Ansicht', 'bottom', { edge: 'bottom', x: 200, during: change, enough: 1 })
      await sleep(700)
      const changed = await look()
      const strokes = async (when) => [
        ...await write([], 'Ansicht', `middle ${when}`, { x: 260 }), ...await write([], 'Ansicht', `bottom ${when}`, { edge: 'bottom', x: 320 }),
        ...await write([], 'Ansicht', `top ${when}`, { edge: 'top', x: 320 }), ...await write([], 'Ansicht', `middle again ${when}`, { x: 380, y: 720 })]
      const problems = [...(changed === before ? ['the view did not change'] : []), ...await strokes('changed')]
      await write([], 'Ansicht', 'bottom', { edge: 'bottom', x: 440, during: back, enough: 1 })
      await sleep(700)
      problems.push(...await strokes('changed back'))
      ok(`${what} changed while the pen grew the sheet, and back: the next strokes are whole and under the pen`, problems.length === 0, `${before} -> ${changed}: ${problems.join(' | ')}`)
    }
  }

  // ---- The left edge with a picture that cannot follow -------------------------------------------------------
  for (const name of only(Object.keys(PLACES))) {
    await open(name)
    const ink = () => parseFamd(fs.readFileSync(file(name), 'utf8')).payload.ink
    /** Pictures against the text, and the earlier strokes in px of the first sheet: neither may change. */
    const places = async (count) => {
      const pictures = await page.evaluate(() => {
        const line = [...document.querySelectorAll('.paper-view .cm-line')].find((item) => item.textContent.includes('Getippter Satz'))
        const range = document.createRange(); range.selectNodeContents(line); const text = range.getBoundingClientRect()
        return [...document.querySelectorAll('.unified-paper .sheet-image')].filter((node) => node.offsetWidth > 0).flatMap((node) => { const box = node.getBoundingClientRect(); return [box.left - text.left, box.top - text.top] })
      })
      const { strokes, sourceWidth, sourceOriginX = 0 } = ink()
      return [...pictures, ...strokes.slice(0, count).flatMap(({ points }) => [points[0], points.at(-1)].map(({ x }) => x * sourceWidth - sourceOriginX))]
    }
    const same = (a, b) => a.length === b.length && a.every((value, k) => Math.abs(value - b[k]) < 0.05)
    const shift = (a, b) => JSON.stringify(a.map((value, k) => Math.round((b[k] - value) * 100) / 100))
    const placements = () => fs.readdirSync(path.join(profile.vault, '.fanotes', 'worksheets')).filter((item) => new RegExp(`^ws${NOTES.indexOf(name)}(n\\d+)?\\.json$`, 'u').test(item)).map((item) => JSON.parse(fs.readFileSync(path.join(profile.vault, '.fanotes', 'worksheets', item), 'utf8')).placement)
    const placedAt = JSON.stringify(placements())
    /** The left edge of the sheet into view (it leaves it when the sheet grows there). */
    const showLeft = async () => { await page.evaluate(() => { document.querySelector('.unified-note-view').scrollLeft += document.querySelector('.unified-paper').getBoundingClientRect().left - 420 }); await sleep(300) }
    const marks = []; const problems = []
    let count = 1
    let before = await places(count)
    const step = async (label, options) => {
      await showLeft()
      before = await places(count)
      problems.push(...await write(marks, name, label, options))
      await sleep(900)
      const after = await places(count)
      if (!same(before, after)) problems.push(`${label}: moved by ${shift(before, after)}`)
      count += 1
      before = await places(count)
    }
    await step('left 1', { edge: 'left', y: 480 })
    await step('left 2', { edge: 'left', y: 560 })
    await step('left 3', { edge: 'left', y: 640 })
    const room = name === 'Ein Schritt' ? 108 : 0
    const added = ink().sourceOriginX ?? 0
    ok(`${name}: strokes near the left edge are whole and under the pen, and nothing moves`, problems.length === 0, problems.join(' | '))
    ok(`${name}: the sheet gets ${room} px on the left, as far as every picture can follow`, added === room && (room > 0 || JSON.stringify(placements()) === placedAt), `${added} ${JSON.stringify(placements())}`)
    problems.length = 0
    // Out over the edge and on: 60 px inside to 60 px outside.
    const out = { edge: 'left', y: 720, points: ({ x, y }) => Array.from({ length: 13 }, (_, k) => ({ x: x + 30 - k * 10, y: y + k * 0.4 })), probe: ({ x, y }) => ({ x: x + 10, y: y + 0.8 }) }
    await step('over the edge', out)
    const over = ink().strokes.at(-1).points
    const reach = (over[0].x - over.at(-1).x) * ink().sourceWidth
    if (Math.abs(reach - 120) > 1.6) problems.push(`over the edge: ${Math.round(reach)} of 120 px saved`)
    await step('after it', { x: 500, y: 760 })
    ok(`${name}: a stroke over the left edge is saved whole, the next one is right`, problems.length === 0, problems.join(' | '))
    const kept = await places(count)
    await page.keyboard.press('Control+z'); await sleep(1500)
    marks.pop(); count -= 1
    const undone = await places(count)
    await reopen(name)
    const again = await places(count)
    const wrong = [...(same(kept.slice(0, -2), undone) ? [] : [`undo: ${shift(undone, kept)}`]), ...(same(undone, again) ? [] : [`opened again: ${shift(undone, again)}`]), ...await stillThere(marks)]
    ok(`${name}: the same after undo and after opening again`, wrong.length === 0, wrong.join(' | '))
    if (name !== 'Rechts') continue
    // With the picture gone the sheet grows again, and the ink that lay over the edge comes into view. Measured on the
    // sheet: without a picture it is painted as high as its page, and all ink stands lower against the text than before.
    await bring('top', 130)
    const spot = marks.at(-1)
    const low = await sheet()
    const down = (low.text.y + spot.y + 3.2 - low.top) / (low.bottom - low.top)
    await page.keyboard.press('Control+d'); await sleep(500)
    await page.locator('.sheet-image').first().click({ position: { x: 20, y: 20 } }); await sleep(300)
    await page.keyboard.press('Delete')
    await page.locator('.sheet-image').waitFor({ state: 'detached', timeout: 10_000 })
    await sleep(800)
    await open(name)
    const late = await write([], name, 'left again', { edge: 'left', y: 480 })
    await showLeft(); await sleep(500)
    const full = await sheet()
    const hidden = await inkFrom({ x: full.text.x + spot.x - 80, y: full.top + down * (full.bottom - full.top) })
    ok('picture gone: the sheet grows on the left again and shows the ink that lay over the edge', late.length === 0 && (ink().sourceOriginX ?? 0) > 0 && onPen(hidden), `${late.join(' | ')} ${ink().sourceOriginX} ${hidden}`)
  }

  // ---- The other ways to put or take ink at the bottom edge ----------------------------------------------------
  for (const name of only(['Werkzeuge', 'Werkzeuge ohne Bild'])) {
    const ok = (what, pass, detail) => reporter.ok(`${name}: ${what}`, pass, detail)
    await open(name)
    const next = async (what, x, options = {}) => { const problems = await write([], name, `stroke after ${what}`, { x, y: 700, ...options }); ok(`${what}: the next stroke is under the pen`, problems.length === 0, problems.join(' | ')) }
    let marks = []
    let problems = await write(marks, name, 'fast stroke', { edge: 'bottom', gap: 0, points: ({ x, y }) => Array.from({ length: 4 }, (_, k) => ({ x: x - 200 + k * 60, y: y - 40 + k * 20 })), probe: ({ x, y }) => ({ x: x - 200 + 90, y: y - 40 + 30 }), enough: 3 })
    ok('a fast stroke over the bottom edge is whole', problems.length === 0, problems.join(' | '))
    problems = await write(marks, name, 'fast stroke at the top', { edge: 'top', x: 300, gap: 0, points: ({ x, y }) => Array.from({ length: 4 }, (_, k) => ({ x: x + k * 60, y: y + 90 - k * 28 })), probe: ({ x, y }) => ({ x: x + 90, y: y + 48 }), enough: 3 })
    ok('a fast stroke towards the top edge is whole', problems.length === 0, problems.join(' | '))
    await next('a fast stroke', 360)
    problems = await write(marks, name, 'held line', { edge: 'bottom', x: 600, hold: 1100, enough: 2, points: ({ x, y }) => Array.from({ length: 12 }, (_, k) => ({ x: x + k * 7, y })) })
    ok('a line held at the bottom edge stays under the pen', problems.length === 0, problems.join(' | '))
    await next('a held line', 440)
    // Eraser across a stroke at the bottom edge.
    marks = []
    await write(marks, name, 'victim', { edge: 'bottom', x: 760 })
    await bring('bottom', 800)
    const { text } = await sheet()
    const spot = { x: text.x + marks[0].x, y: text.y + marks[0].y }
    await tool('Radierer')
    await pen(Array.from({ length: 12 }, (_, k) => ({ x: spot.x - 50 + k * 9, y: spot.y })))
    const left = await inkFrom(spot)
    ok('the eraser takes the ink under it at the bottom edge', left === null || Math.abs(left) > 8, String(left))
    await tool('Schreiben')
    await next('erasing', 520, { erased: true })
    // Lasso: a stroke moved to the bottom edge.
    marks = []
    await write(marks, name, 'to be moved', { edge: 'bottom', x: 860, lift: 330 })
    await bring('bottom', 800)
    const here = await sheet()
    const from = { x: here.text.x + marks[0].x, y: here.text.y + marks[0].y }
    if (from.y > 150) {
      await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click(); await sleep(250)
      await pen(Array.from({ length: 25 }, (_, k) => ({ x: from.x + Math.cos(k / 24 * Math.PI * 2) * 70, y: from.y + Math.sin(k / 24 * Math.PI * 2) * 40 })))
      const to = { x: from.x, y: here.bottom - 20 }
      await pen(Array.from({ length: 16 }, (_, k) => ({ x: from.x, y: from.y + (to.y - from.y) * k / 15 })))
      await sleep(500)
      const off = await inkFrom(to)
      // The drag begins a few px after the press, with and without a picture.
      ok('ink moved to the bottom edge with the lasso lies under the pen', off !== null && Math.abs(off) < 4, String(off))
      await page.keyboard.press('Escape'); await tool('Schreiben')
    } else ok('the lasso stroke is in view', false, JSON.stringify(from))
    await next('a lasso move', 600)
    // A figure over the bottom edge.
    await page.locator('.lw-draw-toolbar button[aria-label="Figuren"]').first().click(); await sleep(400)
    await bring('bottom', 800)
    const low = await sheet()
    const figures = strokesOf(name).length
    await pen([{ x: low.left + 950, y: low.bottom - 20 }])
    await page.locator('.lw-draw-toolbar button[aria-label="Figuren"]').first().click(); await sleep(300)
    await until(() => strokesOf(name).length > figures, 'the figure in the file')
    await tool('Schreiben')
    await next('a figure over the edge', 680)
    problems = await write([], name, 'bottom', { edge: 'bottom', x: 200 })
    ok('and at the bottom edge again', problems.length === 0, problems.join(' | '))
  }
} catch (error) {
  ok('flow completed', false, error instanceof Error ? error.message.slice(0, 400) : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`picture note ink: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
