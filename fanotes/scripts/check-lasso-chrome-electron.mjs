// Real Electron: the floating chrome of a lasso selection (action bar, rotate handle, grips) keeps one comfortable
// on-screen size at every page zoom, also while a zoom gesture runs, stays inside the window and never covers the ink box.
// Synthetic vault and temp profile only. Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).
// LASSO_PROBE=1 only prints the measurements (used to compare main with a change); LASSO_SHOTS=<dir> keeps screenshots.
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
if (skipReason) { console.log(`lasso chrome electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('lasso chrome electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const probe = process.env.LASSO_PROBE === '1'
const check = (name, pass, detail = '') => { if (!probe) reporter.ok(name, pass, detail) }

const at = '2026-11-01T00:00:00.000Z'
const line = (color, from, to, pressure = 0.5) => ({
  color, baseWidth: 8, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 24 }, (_, k) => ({ x: from[0] + (to[0] - from[0]) * k / 23, y: from[1] + (to[1] - from[1]) * k / 23, t: k * 8, pressure })),
})
const strokes = [line('#ff00ff', [0.12, 0.34], [0.12, 0.46], 0.3), line('#ff00ff', [0.12, 0.46], [0.34, 0.46], 0.7), line('#00ffff', [0.62, 0.4], [0.8, 0.4])]
const profile = createProfile('lasso-chrome-', { theme: process.env.LASSO_THEME || 'light' })
fs.writeFileSync(path.join(profile.vault, 'Rahmen.famd'), serializeFamd('# Rahmen\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Rahmen', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'grid', textFields: [],
}))
const shots = process.env.LASSO_SHOTS || profile.temporary
const app = launch(profile)
let browser = null
const table = []
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const drag = async (points, pointerType = 'pen') => {
    const base = { button: 'left', pointerType, force: 0.5, modifiers: 0 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(350)
  }
  await page.locator('.file-tree__row', { hasText: 'Rahmen' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
  await sleep(300)
  const canvasRect = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const on = (nx, ny) => ({ x: canvasRect.x + nx * canvasRect.w, y: canvasRect.y + ny * canvasRect.h })
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)

  const zoomNow = () => page.evaluate(() => { const paper = document.querySelector('.paper-view .unified-paper'); return paper.getBoundingClientRect().width / paper.offsetWidth })
  const wheel = async (deltaY, count = 3, gap = 40) => {
    const at = await page.evaluate(() => { const b = document.querySelector('.paper-view').getBoundingClientRect(); return { x: b.left + b.width * 0.5, y: b.top + b.height * 0.5 } })
    await page.mouse.move(at.x, at.y)
    for (let n = 0; n < count; n += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY, modifiers: 2 }); await sleep(gap) }
  }
  const zoomTo = async (target) => {
    let current = await zoomNow()
    for (let attempt = 0; attempt < 40 && Math.abs(Math.log(current / target)) > 0.05; attempt += 1) {
      await wheel(current > target ? 100 : -100)
      await sleep(350)
      const next = await zoomNow()
      if (Math.abs(next - current) < 0.005) break
      current = next
    }
    await sleep(900)
    return current
  }
  const centreBox = () => page.evaluate(() => {
    const box = document.querySelector('.lw-selection-rect.is-editable')
    if (!box) return
    const scroller = document.querySelector('.paper-view')
    const b = box.getBoundingClientRect()
    const s = scroller.getBoundingClientRect()
    scroller.scrollLeft += b.left + b.width / 2 - (s.left + s.width / 2)
    scroller.scrollTop += b.top + b.height / 2 - (s.top + s.height / 2)
  })
  /** Everything the owner sees of the selection chrome, in screen pixels. */
  const measure = () => page.evaluate(() => {
    const rect = (element) => { if (!element) return null; const r = element.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }
    const box = document.querySelector('.lw-selection-rect.is-editable')
    const bar = document.querySelector('.lw-selection-actions')
    const handle = document.querySelector('.lw-selection-rotate')
    const dot = (element) => { const r = element?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null }
    const button = bar?.querySelector('button')
    const icon = bar?.querySelector('button svg')
    const grip = document.querySelector('.lw-selection-scale.is-se')
    const paper = document.querySelector('.paper-view .unified-paper')
    const view = document.querySelector('.paper-view').getBoundingClientRect()
    return {
      zoom: paper.getBoundingClientRect().width / paper.offsetWidth,
      window: { w: innerWidth, h: innerHeight },
      view: { x: view.left, y: view.top, w: view.width, h: view.height },
      box: rect(box), bar: rect(bar), handle: rect(handle), grip: rect(grip), button: dot(button), icon: dot(icon),
      font: bar ? getComputedStyle(button).fontSize : null,
    }
  })
  const inside = (r, w, v = null) => Boolean(r) && r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= w.w + 0.5 && r.y + r.h <= w.h + 0.5
    && (!v || (r.x >= v.x - 0.5 && r.y >= v.y - 0.5 && r.x + r.w <= v.x + v.w + 0.5 && r.y + r.h <= v.y + v.h + 0.5))
  const overlaps = (a, b) => Boolean(a && b) && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

  const rows = []
  for (const target of [0.45, 0.5, 1, 2, 4, 8]) {
    const reached = await zoomTo(target)
    await centreBox()
    await sleep(500)
    const m = await measure()
    rows.push({ target, ...m })
    if (probe) table.push({ target, zoom: +m.zoom.toFixed(2), bar: m.bar && `${m.bar.w.toFixed(0)}x${m.bar.h.toFixed(0)}`, button: m.button && `${m.button.w.toFixed(0)}x${m.button.h.toFixed(0)}`, icon: m.icon && `${m.icon.w.toFixed(0)}`, font: m.font, grip: m.grip && `${m.grip.w.toFixed(0)}`, handle: m.handle && `${m.handle.w.toFixed(0)}`, barInWindow: inside(m.bar, m.window, m.view), handleInView: inside(m.handle, m.window, m.view), barOverBox: overlaps(m.bar, m.box) })
    if (!probe) {
      const tag = `zoom ${Math.round(reached * 100)}%`
      check(`${tag}: the action bar keeps its size`, Boolean(m.bar) && Math.abs(m.bar.h - rows[0].bar.h) <= 2 && Math.abs(m.bar.w - rows[0].bar.w) <= 3, JSON.stringify(m.bar))
      check(`${tag}: the action bar is inside the window`, inside(m.bar, m.window, m.view), JSON.stringify({ bar: m.bar, window: m.window, view: m.view }))
      // A box bigger than the visible sheet area leaves no free side: the bar then sits inside it, still in the window.
      const roomy = m.box.w < m.view.w - 90 && m.box.h < m.view.h - 90
      check(`${tag}: the action bar does not cover the ink box${roomy ? '' : ' (when a side has room)'}`, !roomy || !overlaps(m.bar, m.box), JSON.stringify({ bar: m.bar, box: m.box }))
      check(`${tag}: the rotate handle keeps its size and is visible`, Boolean(m.handle) && Math.abs(m.handle.w - rows[0].handle.w) <= 1.5 && inside(m.handle, m.window, m.view), JSON.stringify(m.handle))
      check(`${tag}: the grips keep their size`, Boolean(m.grip) && Math.abs(m.grip.w - rows[0].grip.w) <= 1.5, JSON.stringify(m.grip))
    }
    if (process.env.LASSO_SHOTS && [0.45, 1, 4, 8].includes(target)) await page.screenshot({ path: path.join(shots, `chrome-zoom-${target}.png`) })
  }
  // During and right after a zoom gesture the chrome keeps its size too (nothing may swell and snap back).
  await zoomTo(1)
  await centreBox()
  const rest = await measure()
  await wheel(-100, 4, 25)
  const during = await measure()
  await sleep(1200)
  const after = await measure()
  if (probe) table.push({ target: 'gesture', zoom: +during.zoom.toFixed(2), bar: during.bar && `${during.bar.w.toFixed(0)}x${during.bar.h.toFixed(0)}`, button: during.button && `${during.button.w.toFixed(0)}`, grip: during.grip && `${during.grip.w.toFixed(0)}`, handle: during.handle && `${during.handle.w.toFixed(0)}` })
  if (probe) table.push({ target: 'settled', zoom: +after.zoom.toFixed(2), bar: after.bar && `${after.bar.w.toFixed(0)}x${after.bar.h.toFixed(0)}`, button: after.button && `${after.button.w.toFixed(0)}`, grip: after.grip && `${after.grip.w.toFixed(0)}`, handle: after.handle && `${after.handle.w.toFixed(0)}` })
  check('during a zoom gesture the action bar keeps its size', Boolean(during.bar && rest.bar) && Math.abs(during.bar.h - rest.bar.h) <= 2 && Math.abs(during.bar.w - rest.bar.w) <= 3, JSON.stringify({ rest: rest.bar, during: during.bar }))
  check('during a zoom gesture the grips keep their size', Boolean(during.grip && rest.grip) && Math.abs(during.grip.w - rest.grip.w) <= 1.5, JSON.stringify({ rest: rest.grip, during: during.grip }))
  check('right after the gesture the bar is the same size', Boolean(after.bar && rest.bar) && Math.abs(after.bar.h - rest.bar.h) <= 2, JSON.stringify({ rest: rest.bar, after: after.bar }))
  // The bar belongs to a box somebody can see: hidden with the view, covered, scrolled away or not displayed.
  const barShown = () => page.evaluate(() => { const bar = document.querySelector('.lw-selection-bar-anchor'); return Boolean(bar) && getComputedStyle(bar).visibility !== 'hidden' })
  check('the bar is shown for a visible selection', await barShown())
  const view = '.paper-view, .unified-note-view'
  await page.evaluate((selector) => { const host = document.querySelector(selector); host.dataset.keepDisplay = host.style.display; host.style.display = 'none' }, view)
  await sleep(700)
  check('the bar is hidden when the view is not displayed (a background tab or pane)', !(await barShown()))
  await page.evaluate((selector) => { const host = document.querySelector(selector); host.style.display = host.dataset.keepDisplay ?? '' }, view)
  await sleep(700)
  check('the bar is back when the view is displayed again', await barShown())
  await page.evaluate(() => { const cover = document.createElement('div'); cover.id = 'lasso-test-cover'; cover.style.cssText = 'position:fixed;inset:0;z-index:300;background:#fff'; document.body.appendChild(cover) })
  await sleep(700)
  check('the bar is hidden under a full-window dialog layer', !(await barShown()))
  await page.evaluate(() => document.getElementById('lasso-test-cover')?.remove())
  await sleep(700)
  check('the bar is back when the layer closes', await barShown())
  if (probe) console.table(table)
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
  if (probe) console.log('probe failed', error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (!probe) console.log(`lasso chrome electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
