// Real Electron: ink bugs found in the 2026-12-08 hunt.  Synthetic vault and temp profile only.
//   1. Ctrl+A in the select tool must not select (and so not delete or move) construction strokes of locked or hidden layers.
//   2. A scribble with the pen must not delete construction strokes of locked or hidden layers.
//   3. Undo after deleting a construction layer brings the layer back with its name, colour and lock.
//   4. What was erased or drawn before a long stroke is saved while the pen draws it; a very full page (inkPageIsHeavy) is
//      saved once the pen is lifted. Nothing is lost either way.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).  Run: node scripts/check-ink-hunt-electron.mjs
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`ink hunt electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink hunt electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-12-01T00:00:00.000Z'
const point = (x, y, k) => ({ x, y, t: k * 8, pressure: 0.5 })
const line = (y, extra = {}) => ({ color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => point(0.3 + 0.3 * k / 19, y, k)), ...extra })
const layers = [
  { id: 'open', name: 'Offen', visible: true, locked: false, order: 0 },
  { id: 'locked', name: 'Fest', color: '#5b8def', visible: true, locked: true, order: 1 },
  { id: 'shut', name: 'Weg', visible: false, locked: false, order: 2 },
]
const seeded = [
  line(0.9),
  line(0.3, { construction: true, layerId: 'open', color: '#9aa3b0' }),
  line(0.45, { construction: true, layerId: 'locked', color: '#5b8def' }),
  line(0.6, { construction: true, layerId: 'shut', color: '#d9822b' }),
]
const profile = createProfile('ink-hunt-electron-', { theme: 'light' })
const notePath = path.join(profile.vault, 'Jagd.famd')
fs.writeFileSync(notePath, serializeFamd('# Jagd\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Jagd', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded, constructionLayers: layers, activeConstructionLayer: 'open' },
  paperStyle: 'plain',
  textFields: [],
}))
// 300 strokes of 30 points: over the 8,000 points from which a page counts as very full (INK_PACK_POINTS).
const FULL = 300
const fullPath = path.join(profile.vault, 'Voll.famd')
fs.writeFileSync(fullPath, serializeFamd('# Voll\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Voll', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: Array.from({ length: FULL }, (_, i) => ({ ...line(0.5), points: Array.from({ length: 30 }, (_, k) => point(0.05 + 0.03 * (i % 30) + 0.02 * k / 29, 0.5 + 0.02 * Math.floor(i / 30), k)) })) },
  paperStyle: 'plain',
  textFields: [],
}))
const inkIn = (file) => parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink ?? {}
const savedInk = () => inkIn(notePath)
const layerIdsOf = (ink) => (ink.strokes ?? []).filter((stroke) => stroke.construction === true).map((stroke) => stroke.layerId).sort()
const wait = async (predicate, timeout = 12_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = predicate(); if (value) return value; await sleep(300) }
  return predicate()
}
// The hidden layer is a device view state; this device shows layer "shut" as hidden through the file default.

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: 'Jagd' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const cdp = await page.context().newCDPSession(page)
  const drag = async (points, pointerType = 'pen') => {
    const base = { button: 'left', pointerType, force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const next of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const canvasBox = () => page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })

  // ---- 1. Select all ----
  await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
  await sleep(400)
  await page.keyboard.press('Control+a')
  await sleep(500)
  await page.keyboard.press('Delete')
  await sleep(1500)
  let ink = await wait(() => { const doc = savedInk(); return (doc.strokes ?? []).length < 4 ? doc : null }) ?? savedInk()
  check('Ctrl+A then Delete leaves the construction strokes of a locked layer alone', layerIdsOf(ink).includes('locked'), JSON.stringify(layerIdsOf(ink)))
  check('Ctrl+A then Delete leaves the construction strokes of a hidden layer alone', layerIdsOf(ink).includes('shut'), JSON.stringify(layerIdsOf(ink)))
  check('Ctrl+A then Delete removes the open layer and the ordinary stroke', !layerIdsOf(ink).includes('open') && !(ink.strokes ?? []).some((stroke) => !stroke.construction), JSON.stringify(layerIdsOf(ink)))
  await page.keyboard.press('Control+z')
  await sleep(1500)
  ink = await wait(() => { const doc = savedInk(); return (doc.strokes ?? []).length === 4 ? doc : null }) ?? savedInk()
  check('undo brings the four strokes back', (ink.strokes ?? []).length === 4, String((ink.strokes ?? []).length))

  // ---- 2. Scribble over the locked and the hidden layer ----
  await page.keyboard.press('p')
  await sleep(300)
  const box = await canvasBox()
  for (const fraction of [0.3, 0.45, 0.6]) {
    // The shape of the scribble the unit check uses (a zigzag whose strokes cross each other), scaled to the page.
    const scale = box.w / 900
    const zig = [[-6, 0], [98, 20], [1, 17], [101, -3], [-1, 4], [99, 23], [3, 14], [96, -1]]
    const scribble = zig.flatMap(([dx, dy], k) => {
      const to = { x: box.x + box.w * 0.3 + dx * scale * 1.5, y: box.y + box.h * fraction + (dy - 10) * scale }
      const from = k === 0 ? to : { x: box.x + box.w * 0.3 + zig[k - 1][0] * scale * 1.5, y: box.y + box.h * fraction + (zig[k - 1][1] - 10) * scale }
      return Array.from({ length: 6 }, (_, j) => ({ x: from.x + (to.x - from.x) * (j + 1) / 6, y: from.y + (to.y - from.y) * (j + 1) / 6 }))
    })
    await drag(scribble)
    if (fraction > 0.3) continue
    // The pen goes on at once with a long stroke. What it erased before is saved after 5 s of waiting (inkAutosave.ts), not only
    // once the pen is lifted or after the longest wait of 20 s, and not at every stroke either.
    const pen = { button: 'left', pointerType: 'pen', force: 0.5 }
    const spot = (k) => ({ x: box.x + box.w * 0.75 + 60 * Math.sin(k / 9), y: box.y + box.h * 0.2 + 25 * Math.cos(k / 7) })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...spot(0), buttons: 1, clickCount: 1, ...pen })
    const down = Date.now()
    let savedAfter = 0
    let k = 0
    while (!savedAfter && Date.now() - down < 14_000) {
      k += 1
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...spot(k), buttons: 1, ...pen })
      await sleep(30)
      if (k % 8 === 0 && !layerIdsOf(savedInk()).includes('open')) savedAfter = Date.now() - down
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...spot(k), buttons: 0, clickCount: 1, ...pen })
    check('an erased stroke is saved while the pen draws the next one', savedAfter > 3_500, savedAfter ? `${savedAfter} ms after pen-down` : 'not within 14 s')
    await sleep(400)
  }
  // The scribbles over the two protected layers stay as lines: with them and the long stroke the page is saved completely.
  // An autosave comes up to 3.4 s after the last lift (0.9 s rest, 2.5 s for an idle moment), so this waits for it and not for a time.
  const drawn = (doc) => (doc.strokes ?? []).filter((stroke) => !stroke.construction).length
  ink = await wait(() => { const doc = savedInk(); return drawn(doc) === 4 && !layerIdsOf(doc).includes('open') ? doc : null }) ?? savedInk()
  check('the long stroke and the two other scribbles are saved too', drawn(ink) === 4, String(drawn(ink)))
  check('control: a pen scribble deletes the stroke of the open layer', !layerIdsOf(ink).includes('open'), JSON.stringify(layerIdsOf(ink)))
  check('a pen scribble does not delete the locked layer stroke', layerIdsOf(ink).includes('locked'), JSON.stringify(layerIdsOf(ink)))
  check('a pen scribble does not delete the hidden layer stroke', layerIdsOf(ink).includes('shut'), JSON.stringify(layerIdsOf(ink)))

  // ---- 3. Undo after deleting a layer with its strokes ----
  await page.locator('.lw-ink-more button').first().click()
  await page.getByRole('menuitem', { name: 'Konstruktionsebenen' }).first().click()
  await page.waitForSelector('.lw-layers-panel', { timeout: 10_000 })
  const rows = page.locator('.lw-layers-panel [data-layer-row]')
  check('the panel lists the three layers', await rows.count() === 3, String(await rows.count()))
  await page.locator('.lw-layers-panel button[aria-label="Ebene löschen"]').nth(1).click()
  await page.waitForSelector('.lw-layers-confirm', { timeout: 5000 })
  await page.locator('.lw-layers-confirm [data-layer-delete="strokes"]').click()
  ink = await wait(() => { const doc = savedInk(); return doc.constructionLayers?.length === 2 ? doc : null }) ?? savedInk()
  check('deleting the layer removes it and its stroke', ink.constructionLayers?.length === 2 && !layerIdsOf(ink).includes('locked'), JSON.stringify(ink.constructionLayers?.map((layer) => layer.id)))
  await page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus())
  await page.keyboard.press('Control+z')
  ink = await wait(() => { const doc = savedInk(); return layerIdsOf(doc).includes('locked') ? doc : null }) ?? savedInk()
  const back = (ink.constructionLayers ?? []).find((layer) => layer.id === 'locked')
  check('undo brings the stroke back', layerIdsOf(ink).includes('locked'), JSON.stringify(layerIdsOf(ink)))
  check('undo brings the layer back with its name, colour and lock', back?.name === 'Fest' && back?.color === '#5b8def' && back?.locked === true, JSON.stringify(ink.constructionLayers))
  await page.keyboard.press('Control+Shift+z')
  ink = await wait(() => { const doc = savedInk(); return doc.constructionLayers?.length === 2 && !layerIdsOf(doc).includes('locked') ? doc : null }) ?? savedInk()
  check('redo deletes the layer and its stroke again', ink.constructionLayers?.length === 2 && !layerIdsOf(ink).includes('locked'), JSON.stringify(ink.constructionLayers?.map((layer) => layer.id)))

  // ---- 4. A very full page is saved after the long stroke, not during it ----
  await page.locator('.file-tree__row', { hasText: 'Voll' }).first().click()
  await page.locator('.note-tab.active', { hasText: 'Voll' }).waitFor({ timeout: 15_000 })
  await sleep(2500)
  // Pen or keyboard is remembered per note.
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) await page.keyboard.press('Control+d')
  await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
  await sleep(700)
  await page.keyboard.press('p')
  await sleep(300)
  const full = await canvasBox()
  const count = () => (inkIn(fullPath).strokes ?? []).length
  check('the full page has its strokes before', count() === FULL, String(count()))
  await drag(Array.from({ length: 12 }, (_, k) => ({ x: full.x + full.w * 0.2 + k * 10, y: full.y + full.h * 0.2 })))
  const long = { button: 'left', pointerType: 'pen', force: 0.5 }
  const way = (k) => ({ x: full.x + full.w * 0.6 + 60 * Math.sin(k / 9), y: full.y + full.h * 0.22 + 25 * Math.cos(k / 7) })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...way(0), buttons: 1, clickCount: 1, ...long })
  let during = 0
  let moves = 0
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    moves += 1
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...way(moves), buttons: 1, ...long })
    await sleep(30)
    if (moves % 8 === 0 && count() !== FULL) during += 1
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...way(moves), buttons: 0, clickCount: 1, ...long })
  check('a very full page is not saved while the pen draws a long stroke', during === 0, String(during))
  check('both strokes on the full page are saved after the pen is lifted', await wait(() => count() === FULL + 2), String(count()))
  await quit(app, page)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`ink hunt electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
