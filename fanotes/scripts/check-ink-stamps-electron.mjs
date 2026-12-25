// Real Electron: tap stamps on the ink board (figure, function graph, pictogram) and the pointer session they end.
//   - One tap with the figure library open places one figure stroke (figureId, figurePaths, the stamp size as
//     width, textureSeed); a second tap places another, so the first tap left no pointer session behind.
//   - The same for the function graph panel (graphExpression, graphPaths) and for a pictogram in marker mode
//     (symbolId); the page keeps every stamp after a save, and nothing but the stamps is added.
//   - Closing the panels brings the normal pen back: a drag then saves an ordinary handwriting stroke.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`ink stamps electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink stamps electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const seed = {
  color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.3 * k / 19, y: 0.05, t: k * 8, pressure: 0.5 })),
}
const profile = createProfile('ink-stamps-electron-')
const notePath = path.join(profile.vault, 'Stempel.famd')
fs.writeFileSync(notePath, serializeFamd('# Stempel\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Stempel', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [seed] },
  paperStyle: 'plain',
  textFields: [],
}))
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const drag = async (points, pointerType = 'pen') => {
    const base = { button: 'left', pointerType, force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const steps = (from, to, count = 16) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const readStrokes = async (expected, timeout = 12_000) => {
    const end = Date.now() + timeout
    let list = []
    while (Date.now() < end) {
      list = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
      if (list.length >= expected) return list
      await sleep(500)
    }
    return list
  }

  await page.locator('.file-tree__row', { hasText: 'Stempel' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  // A tool lives in the toolbar row or, when the layout moved it, in the "more" menu.
  const openTool = async (label) => {
    const direct = page.locator(`.lw-draw-toolbar button[aria-label="${label}"]`).first()
    if (await direct.count()) { await direct.click(); await sleep(400); return }
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: label, exact: true }).first().click()
    await sleep(400)
  }
  // A page point the live canvas receives (the panels float over the sheet).
  const pagePoint = async (nth) => page.evaluate((index) => {
    const live = document.querySelector('.paper-view .lw-tablet-canvas-live')
    const rect = live.getBoundingClientRect()
    const hits = []
    for (let y = rect.top + 160; y < Math.min(rect.bottom, innerHeight) - 40; y += 70) {
      for (let x = rect.left + 80; x < Math.min(rect.right, innerWidth) - 40; x += 90) {
        const hit = document.elementFromPoint(x, y)
        if (hit && hit.closest('.lw-canvas-surface, .lw-tablet-canvas') && !hit.closest('.lw-figure-library, .lw-graph-panel, .lw-art-studio, .lw-draw-toolbar')) hits.push({ x, y })
      }
    }
    return hits.length ? hits[Math.min(hits.length - 1, index * 7)] : null
  }, nth)
  const tap = async (nth) => {
    const point = await pagePoint(nth)
    if (!point) throw new Error('no page point reachable')
    await drag([point, point], 'pen')
  }
  let expected = 1

  // ---- Figure -------------------------------------------------------------------------------
  await openTool('Figuren')
  await page.waitForSelector('.lw-figure-library', { timeout: 10_000 })
  await tap(0)
  expected += 1
  let strokes = await readStrokes(expected)
  const figure = strokes.at(-1)
  check('a tap with the figure library open places one figure', strokes.length === expected && typeof figure?.figureId === 'string' && Array.isArray(figure.figurePaths) && figure.figurePaths.length > 0, JSON.stringify(strokes.length))
  check('the figure is an art stroke with its own texture seed, width and a single point', figure?.purpose === 'art' && figure.brush === 'fineliner' && Number.isFinite(figure.textureSeed) && figure.points.length === 1 && figure.baseWidth >= 40 && figure.pressureEnabled === false, JSON.stringify([figure?.purpose, figure?.textureSeed, figure?.points?.length, figure?.baseWidth]))
  await tap(1)
  expected += 1
  strokes = await readStrokes(expected)
  check('a second tap places a second figure (the first tap left no pointer session)', strokes.length === expected && strokes.at(-1)?.figureId === figure?.figureId, `${strokes.length}`)
  check('two figures get different texture seeds', strokes.at(-1)?.textureSeed !== figure?.textureSeed)
  await openTool('Figuren')
  await sleep(300)

  // ---- Function graph ------------------------------------------------------------------------
  await openTool('Funktionsgraph einfügen')
  await page.waitForSelector('.lw-graph-panel', { timeout: 10_000 })
  await tap(0)
  expected += 1
  strokes = await readStrokes(expected)
  const graph = strokes.at(-1)
  check('a tap with the graph panel open places one function graph', strokes.length === expected && typeof graph?.graphExpression === 'string' && Array.isArray(graph.graphPaths) && graph.graphPaths.length > 0, JSON.stringify([strokes.length, graph?.graphExpression]))
  check('the graph keeps its domain', Number.isFinite(graph?.graphXMin) && Number.isFinite(graph?.graphXMax) && graph.graphXMax > graph.graphXMin)
  await tap(2)
  expected += 1
  strokes = await readStrokes(expected)
  check('a second tap places a second graph', strokes.length === expected && typeof strokes.at(-1)?.graphExpression === 'string', `${strokes.length}`)
  await openTool('Funktionsgraph einfügen')
  await sleep(300)

  // ---- Pictogram (marker mode) ---------------------------------------------------------------
  await openTool('Marker')
  await page.locator('button[aria-label="Zeichenstudio"]').first().click()
  await page.waitForSelector('.lw-art-studio', { timeout: 10_000 })
  await page.locator('#lw-art-tab-symbols').click()
  await page.locator('button[aria-label="Stern einfügen"]').first().click()
  await sleep(400)
  await tap(0)
  expected += 1
  strokes = await readStrokes(expected)
  const symbol = strokes.at(-1)
  check('a tap with a pictogram chosen places that pictogram', strokes.length === expected && symbol?.symbolId === 'star' && symbol.purpose === 'art' && symbol.points.length === 1, JSON.stringify([strokes.length, symbol?.symbolId]))
  await tap(3)
  expected += 1
  strokes = await readStrokes(expected)
  check('a second tap places a second pictogram', strokes.length === expected && strokes.at(-1)?.symbolId === 'star', `${strokes.length}`)

  // ---- The ordinary pen is back -----------------------------------------------------------------
  await openTool('Schreiben')
  await sleep(400)
  const live = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-live').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  await drag(steps({ x: live.x + live.w * 0.2, y: live.y + 420 }, { x: live.x + live.w * 0.5, y: live.y + 440 }))
  expected += 1
  strokes = await readStrokes(expected)
  const last = strokes.at(-1)
  check('with the stamps off a drag saves an ordinary handwriting stroke', strokes.length === expected && last?.purpose !== 'art' && last.points.length > 3 && last.symbolId === undefined && last.figureId === undefined && last.graphExpression === undefined, JSON.stringify([strokes.length, last?.purpose, last?.points?.length]))
  // The sheet may be wider than the saved page, which rescales x; the rows and the point count stay.
  check('the seeded stroke is untouched', strokes[0].points.length === seed.points.length && strokes[0].points.every((point, k) => Math.abs(point.y - seed.points[k].y) < 1e-6 && (k === 0 || point.x > strokes[0].points[k - 1].x)))
  console.log(JSON.stringify({ strokes: strokes.length }))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`ink stamps electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
