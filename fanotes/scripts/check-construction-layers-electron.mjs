// Real Electron: construction layers. Three layers are created and named, each gets a pen stroke in Konstruktionsmodus
// (the active layer), one layer is hidden (pixel check), one is locked (the eraser leaves it and the hidden one alone,
// and erases the open one), the PDF export follows the visibility, the lasso moves a stroke to another layer, and a
// restart keeps the layers (names, colours, lock in the note; visibility on the device).
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
//   CONSTRUCTION_LAYERS_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { captureDownload, connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, showSheetMiddle, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`construction layers electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('construction layers electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.CONSTRUCTION_LAYERS_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const at = '2026-12-01T00:00:00.000Z'
const point = (x, y, k) => ({ x, y, t: k * 8, pressure: 0.5 })
// One ordinary red stroke keeps the page persistent from the start (low on the page, out of the way).
const seeded = [{ color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => point(0.1 + 0.3 * k / 19, 0.9, k)) }]
const profile = createProfile('construction-layers-electron-', { theme: 'light' })
const notePath = path.join(profile.vault, 'Ebenen.famd')
fs.writeFileSync(notePath, serializeFamd('# Ebenen\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Ebenen', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
  paperStyle: 'plain',
  textFields: [],
}))

const GREY = [0x9a, 0xa3, 0xb0]
const ORANGE = [0xd9, 0x82, 0x2b]
const BLUE = [0x5b, 0x8d, 0xef]
const savedInk = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink ?? {}
const wait = async (predicate, timeout = 15_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = predicate(); if (value) return value; await sleep(300) }
  return predicate()
}
/** Colour operands of every content stream of a PDF, as `r g b` with 3 decimals. */
const pdfColours = (file) => {
  const bytes = fs.readFileSync(file)
  const text = bytes.toString('latin1')
  const out = new Set()
  for (const match of text.matchAll(/stream\r?\n/gu)) {
    const start = match.index + match[0].length
    const end = text.indexOf('endstream', start)
    if (end < 0) continue
    let body
    try { body = zlib.inflateSync(bytes.subarray(start, end)).toString('latin1') } catch { body = text.slice(start, end) }
    for (const hit of body.matchAll(/(\d(?:\.\d+)?) (\d(?:\.\d+)?) (\d(?:\.\d+)?) (?:RG|rg)\b/gu)) out.add(`${Number(hit[1]).toFixed(2)} ${Number(hit[2]).toFixed(2)} ${Number(hit[3]).toFixed(2)}`)
  }
  return out
}
const rgb01 = (rgb) => rgb.map((value) => (value / 255).toFixed(2)).join(' ')

let app = launch(profile)
let browser = null
const open = async () => {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: 'Ebenen' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  await showSheetMiddle(page)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  return page
}
try {
  let page = await open()
  const cdp = await page.context().newCDPSession(page)
  const drag = async (points, pointerType = 'pen') => {
    const base = { button: 'left', pointerType, force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const next of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const steps = (from, to, count = 16) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  const canvasBox = () => page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const pixels = (rgb, tolerance = 40) => page.evaluate(([target, tol]) => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data
    let n = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 200 && Math.abs(data[i] - target[0]) < tol && Math.abs(data[i + 1] - target[1]) < tol && Math.abs(data[i + 2] - target[2]) < tol) n += 1
    }
    return n
  }, [rgb, tolerance])
  const rows = () => page.locator('.lw-layers-panel [data-layer-row]')
  const lineAt = async (fraction, from = 0.3, to = 0.6) => {
    const box = await canvasBox()
    await drag(steps({ x: box.x + box.w * from, y: box.y + box.h * fraction }, { x: box.x + box.w * to, y: box.y + box.h * fraction + 4 }))
  }

  // ---- Open the panel from the construction tool (right click), make three named, coloured layers ----
  const openPanel = async () => {
    await page.locator('.lw-ink-more button').first().click()
    const item = page.getByRole('menuitem', { name: 'Konstruktionsebenen' }).first()
    await item.waitFor({ state: 'visible', timeout: 8000 }).catch(async () => { console.log('menu items:', JSON.stringify(await page.locator('[role=menuitem]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))))) })
    await item.click()
    await page.waitForSelector('.lw-layers-panel', { timeout: 10_000 })
  }
  await openPanel()
  check('the layer panel opens from the construction tool with one default layer', await rows().count() === 1)
  await page.locator('.lw-layers-panel [data-layer-add]').click()
  await page.locator('.lw-layers-panel [data-layer-add]').click()
  check('adding twice gives three layers', await rows().count() === 3)
  const rename = async (index, name) => {
    await rows().nth(index).locator('.lw-layer-name').dblclick()
    const input = rows().nth(index).locator('.lw-layer-name-input')
    await input.fill(name)
    await input.press('Enter')
  }
  await rename(1, 'Hilfslinien')
  await rename(2, 'Lösung')
  await rows().nth(1).locator('.lw-layer-swatch').click()
  await rows().nth(1).locator('.lw-layer-colors .lw-construction-swatch').nth(2).click()
  await rows().nth(1).locator('.lw-layer-swatch').click()
  await rows().nth(2).locator('.lw-layer-swatch').click()
  await rows().nth(2).locator('.lw-layer-colors .lw-construction-swatch').nth(1).click()
  await rows().nth(2).locator('.lw-layer-swatch').click()
  await shot('01-panel')

  // An ordinary black stroke first (the lasso moves it to a layer later), drawn with the pen as the user would.
  await lineAt(0.6)
  await sleep(800)
  // ---- Draw on each layer in Konstruktionsmodus ----
  await page.locator('.lw-layers-panel .lw-layers-foot button[aria-pressed]').click()
  check('Konstruktionsmodus can be switched on from the panel', await page.locator('.lw-layers-panel .lw-layers-foot button[aria-pressed="true"]').count() === 1)
  for (const [index, fraction] of [[0, 0.2], [1, 0.32], [2, 0.44]]) {
    await rows().nth(index).locator('input.lw-layer-radio').check()
    await sleep(200)
    await lineAt(fraction)
  }
  await sleep(600)
  check('each layer shows its colour on the page', await pixels(GREY) > 30 && await pixels(ORANGE) > 30 && await pixels(BLUE) > 30, JSON.stringify([await pixels(GREY), await pixels(ORANGE), await pixels(BLUE)]))
  await shot('02-three-layers')
  let ink = await wait(() => { const doc = savedInk(); return (doc.strokes ?? []).filter((stroke) => stroke.construction === true).length >= 3 ? doc : null }, 20_000) ?? savedInk()
  const layerStrokes = (ink.strokes ?? []).filter((stroke) => stroke.construction === true)
  const ids = (ink.constructionLayers ?? []).map((layer) => layer.id)
  check('the note stores three layer definitions with names and colours', ids.length === 3 && ink.constructionLayers[1].name === 'Hilfslinien' && ink.constructionLayers[2].name === 'Lösung' && ink.constructionLayers[2].color === '#5b8def' && ink.constructionLayers[0].color === undefined, JSON.stringify(ink.constructionLayers))
  check('three strokes sit on three different layers, each with construction: true next to layerId', layerStrokes.length === 3 && new Set(layerStrokes.map((stroke) => stroke.layerId)).size === 3 && layerStrokes.every((stroke) => ids.includes(stroke.layerId)), JSON.stringify(layerStrokes.map((stroke) => [stroke.layerId, stroke.construction])))
  check('the active layer is saved', ink.activeConstructionLayer === ids[2], String(ink.activeConstructionLayer))
  const [id1, id2, id3] = ids

  // ---- Hide the second layer: pixel check ----
  await rows().nth(1).locator('[data-layer-eye]').click()
  await sleep(900)
  check('hiding a layer removes only its pixels', await pixels(ORANGE) === 0 && await pixels(GREY) > 30 && await pixels(BLUE) > 30)
  await shot('03-hidden')

  // ---- Lock the third layer; the eraser takes the open one only ----
  await rows().nth(2).locator('[data-layer-lock]').click()
  await page.locator('.lw-draw-toolbar button[aria-label="Radierer"]').first().click()
  await sleep(300)
  for (const fraction of [0.2, 0.32, 0.44]) {
    const box = await canvasBox()
    await drag(steps({ x: box.x + box.w * 0.27, y: box.y + box.h * fraction + 2 }, { x: box.x + box.w * 0.63, y: box.y + box.h * fraction + 2 }, 24))
  }
  await sleep(1200)
  ink = await wait(() => { const doc = savedInk(); return (doc.strokes ?? []).filter((stroke) => stroke.layerId === id1).length === 0 ? doc : null }, 20_000) ?? savedInk()
  const left = (ink.strokes ?? []).filter((stroke) => stroke.construction === true).map((stroke) => stroke.layerId)
  check('the eraser removes the stroke of the open layer', !left.includes(id1), JSON.stringify(left))
  check('the eraser leaves the hidden layer alone', left.includes(id2))
  check('the eraser leaves the locked layer alone', left.includes(id3))
  check('the lock is saved with the note', ink.constructionLayers?.find((layer) => layer.id === id3)?.locked === true)
  check('the ordinary strokes are untouched', (ink.strokes ?? []).some((stroke) => stroke.color === '#d62828') && (ink.strokes ?? []).some((stroke) => !stroke.construction && (stroke.points?.[0]?.y ?? 0) > 0.55 && (stroke.points?.[0]?.y ?? 0) < 0.7))
  await shot('04-locked')

  // ---- Export follows the visibility ----
  const dialog = page.locator('.note-export-dialog')
  const exportPdf = async () => {
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem][aria-label="Exportieren …"]').click()
    await dialog.waitFor({ state: 'visible', timeout: 15_000 })
    await dialog.locator('[data-format="pdf"]').click()
    const file = await captureDownload(page, profile, () => dialog.locator('.primary-button').click())
    await dialog.waitFor({ state: 'hidden', timeout: 15_000 })
    return file
  }
  const first = await exportPdf()
  const hiddenColours = pdfColours(first)
  check('the PDF has the visible layer and leaves the hidden one out', hiddenColours.has(rgb01(BLUE)) && !hiddenColours.has(rgb01(ORANGE)), JSON.stringify([...hiddenColours]))
  await rows().nth(1).locator('[data-layer-eye]').click()
  await sleep(700)
  const second = await exportPdf()
  const shownColours = pdfColours(second)
  check('showing the layer again brings it back into the PDF', shownColours.has(rgb01(ORANGE)) && shownColours.has(rgb01(BLUE)), JSON.stringify([...shownColours]))

  // ---- Lasso: move the ordinary red stroke to the third layer ----
  await rows().nth(1).locator('[data-layer-eye]').click()
  await sleep(500)
  check('hide-all and show-all are one click', await page.locator('.lw-layers-panel button[aria-label="Alle ausblenden"]').count() === 1 && await page.locator('.lw-layers-panel button[aria-label="Alle anzeigen"]').count() === 1)
  await page.locator('.lw-layers-panel button[aria-label="Alle ausblenden"]').click()
  await sleep(700)
  check('hide all hides every layer', await pixels(ORANGE) === 0 && await pixels(BLUE) === 0)
  await page.locator('.lw-layers-panel button[aria-label="Alle anzeigen"]').click()
  await sleep(700)
  check('show all shows every layer again', await pixels(ORANGE) > 30 && await pixels(BLUE) > 30)
  await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
  await sleep(300)
  {
    const box = await canvasBox()
    const corners = [[0.26, 0.56], [0.65, 0.56], [0.65, 0.65], [0.26, 0.65], [0.26, 0.56]]
    const path = corners.flatMap((corner, k) => (k === 0 ? [] : steps({ x: box.x + box.w * corners[k - 1][0], y: box.y + box.h * corners[k - 1][1] }, { x: box.x + box.w * corner[0], y: box.y + box.h * corner[1] }, 8)))
    await drag(path)
  }
  await page.waitForSelector('.lw-selection-actions [data-layer-move]', { timeout: 8000 }).catch(() => {})
  const movable = await page.locator('.lw-selection-actions [data-layer-move]').count()
  check('the lasso offers "move to layer"', movable === 1)
  if (movable) {
    await page.locator('.lw-selection-actions [data-layer-move]').click()
    await page.locator(`.lw-layer-move-menu [data-layer-move-to="${id2}"]`).click()
    await sleep(500)
    ink = await wait(() => { const doc = savedInk(); return (doc.strokes ?? []).some((stroke) => stroke.layerId === id2 && stroke.construction === true && (stroke.points?.[0]?.y ?? 0) > 0.55 && (stroke.points?.[0]?.y ?? 0) < 0.7) ? doc : null }, 20_000) ?? savedInk()
    const moved = (ink.strokes ?? []).find((stroke) => (stroke.points?.[0]?.y ?? 0) > 0.55 && (stroke.points?.[0]?.y ?? 0) < 0.7)
    check('the lasso moved the stroke to the chosen layer and into its colour', moved?.layerId === id2 && moved?.construction === true && moved?.color === '#d9822b', JSON.stringify([moved?.layerId, moved?.color]))
  }

  // ---- A restart keeps the layers; the device keeps what it shows ----
  await rows().nth(1).locator('[data-layer-eye]').click()
  await sleep(600)
  check('before the restart the second layer is hidden', await pixels(ORANGE) === 0)
  await sleep(2500)
  await quit(app, page)
  await browser.close().catch(() => {})
  await sleep(800)
  app = launch(profile)
  page = await open()
  await openPanel()
  const names = await page.locator('.lw-layers-panel .lw-layer-name > span').allInnerTexts()
  check('after a restart the three layers are back with their names', names.length === 3 && names[1] === 'Hilfslinien' && names[2] === 'Lösung', JSON.stringify(names))
  check('the lock survived the restart', await page.locator('.lw-layers-panel [data-layer-lock]').nth(2).getAttribute('aria-pressed') === 'true')
  check('the hidden layer is still hidden on this device', await page.locator('.lw-layers-panel [data-layer-eye]').nth(1).getAttribute('aria-pressed') === 'false')
  await sleep(800)
  check('and its pixels stay off the page', await pixels(ORANGE) === 0 && await pixels(BLUE) > 30)
  await shot('05-after-restart')
  // Delete a layer with strokes: the strokes move to another layer after the confirmation.
  await page.locator('.lw-layers-panel button[aria-label="Ebene löschen"]').nth(2).click()
  await page.waitForSelector('.lw-layers-confirm', { timeout: 5000 })
  await shot('06-delete-confirm')
  await page.locator('.lw-layers-confirm [data-layer-delete="move"]').click()
  await sleep(1500)
  ink = await wait(() => { const doc = savedInk(); return doc.constructionLayers?.length === 2 ? doc : null }, 20_000) ?? savedInk()
  check('deleting a layer moves its strokes to the other layer and keeps them', ink.constructionLayers?.length === 2 && (ink.strokes ?? []).filter((stroke) => stroke.construction).every((stroke) => ink.constructionLayers.some((layer) => layer.id === stroke.layerId)), JSON.stringify(ink.constructionLayers?.map((layer) => layer.id)))
  console.log(JSON.stringify({ strokes: ink.strokes?.length, layers: ink.constructionLayers?.length }))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`construction layers electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
