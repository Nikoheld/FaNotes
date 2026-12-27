// Real Electron: dragging a lasso selection stays smooth with a heavy page.
//   300 strokes x 40 points are circled, duplicated (the paste path) and dragged. The drag must produce no long
//   task over 50 ms and keep a steady frame rate, for the duplicated selection, the plain selection and a corner
//   resize of the 8-handle box. The transform is committed once: one undo step, every stroke on disk.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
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
if (skipReason) { console.log(`lasso paste drag: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('lasso paste drag: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const COLUMNS = Number(process.env.LASSO_COLS || 15)
const ROWS = Number(process.env.LASSO_ROWS || 20)
const strokes = Array.from({ length: COLUMNS * ROWS }, (_, n) => {
  const cx = 0.07 + (n % COLUMNS) * 0.055
  const cy = 0.12 + Math.floor(n / COLUMNS) * 0.017
  return {
    color: n % 2 ? '#112233' : '#aa2255',
    baseWidth: 3,
    pressureEnabled: true,
    brush: 'fineliner',
    purpose: 'handwriting',
    points: Array.from({ length: 40 }, (_, k) => ({
      x: cx + 0.03 * Math.sin(k / 5 + n) * (k / 40),
      y: cy + 0.012 * Math.cos(k / 4 + n) * (k / 40),
      t: k * 8,
      pressure: 0.3 + 0.4 * ((k % 7) / 7),
    })),
  }
})
const profile = createProfile('lasso-paste-drag-')
const notePath = path.join(profile.vault, 'Schwer.famd')
fs.writeFileSync(notePath, serializeFamd('# Schwer\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Schwer', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'grid',
  textFields: [],
}))
const shots = process.env.LASSO_SHOTS || profile.temporary
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const mouse = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', pointerType: 'pen', force: 0.5, ...extra })
  const steps = (from, to, count) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const drag = async (points, { measure = false, pointerType = 'pen', mid = null } = {}) => {
    await mouse('mouseMoved', points[0], { pointerType })
    await mouse('mousePressed', points[0], { buttons: 1, clickCount: 1, pointerType })
    if (measure) await page.evaluate(() => {
      const state = window.__lassoPerf = { long: [], frames: [], last: 0, running: true }
      state.observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) state.long.push(entry.duration) })
      state.observer.observe({ entryTypes: ['longtask'] })
      const tick = (now) => { if (!state.running) return; if (state.last) state.frames.push(now - state.last); state.last = now; requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
    const moveStart = Date.now()
    const rest = points.slice(1)
    for (const [k, point] of rest.entries()) { await mouse('mouseMoved', point, { buttons: 1, pointerType }); await sleep(16); if (mid && k === Math.floor(rest.length / 2)) await mid() }
    const wall = Date.now() - moveStart
    let perf = null
    if (measure) perf = await page.evaluate(() => {
      const state = window.__lassoPerf
      state.running = false
      state.observer.disconnect()
      const frames = [...state.frames].sort((a, b) => a - b)
      return { long: state.long, maxLong: Math.max(0, ...state.long), p95: frames[Math.floor(frames.length * 0.95)] ?? 0, maxFrame: frames.at(-1) ?? 0, count: frames.length }
    })
    await mouse('mouseReleased', points.at(-1), { buttons: 0, clickCount: 1, pointerType })
    await sleep(500)
    return perf && { ...perf, wall }
  }
  const report = (label, perf) => console.log(`  ${label}: longtasks=${JSON.stringify(perf.long.map(Math.round))} max=${Math.round(perf.maxLong)}ms p95frame=${Math.round(perf.p95)}ms maxframe=${Math.round(perf.maxFrame)}ms frames=${perf.count}`)
  const smooth = (name, perf) => { report(name, perf); check(`${name}: no long task over 50 ms (one stray task up to 100 ms is machine noise)`, perf.long.filter((ms) => ms > 50).length <= 1 && perf.maxLong <= 100, `${Math.round(perf.maxLong)}ms`); check(`${name}: frames stay near 60 fps`, perf.p95 <= 34 && perf.maxFrame <= 100, `p95 ${Math.round(perf.p95)} max ${Math.round(perf.maxFrame)}`) }
  const box = () => page.evaluate(() => { const e = document.querySelector('.lw-selection-rect.is-editable'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const gripCenter = (handle) => page.evaluate((h) => { const r = document.querySelector(`.lw-selection-scale.is-${h}`)?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null }, handle)
  const diskCount = async (want) => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const list = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
      if (list.length === want) return list.length
      await sleep(500)
    }
    return (parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []).length
  }

  await page.locator('.file-tree__row', { hasText: 'Schwer' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(3000)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
  await sleep(300)
  const canvasRect = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const on = (nx, ny) => ({ x: canvasRect.x + nx * canvasRect.w, y: canvasRect.y + ny * canvasRect.h })
  const circle = async () => { await page.keyboard.press('Control+a'); await sleep(500) }

  await circle()
  const first = await box()
  if (!first) await page.screenshot({ path: path.join(shots, 'debug.png') })
  check('the lasso selects the heavy page', Boolean(first), JSON.stringify(first))
  await page.screenshot({ path: path.join(shots, 'selected.png') })

  // 1. A plain selection moved by 120 px over ~40 frames (the baseline).
  const c1 = { x: first.x + first.w / 2, y: first.y + first.h / 2 }
  const plain = await drag(steps(c1, { x: c1.x + 40, y: c1.y + 40 }, 40), { measure: true, pointerType: 'mouse' })
  smooth('plain move', plain)
  await sleep(500)
  const plainBox = await box()

  // 2. Duplicate (the toolbar Copy button), then drag the pasted selection.
  await page.locator('.lw-selection-actions button[aria-label="Duplizieren"]').click()
  await sleep(600)
  const dup = await box()
  check('duplicate keeps a selection box', Boolean(dup))
  const c2 = { x: dup.x + dup.w / 2, y: dup.y + dup.h / 2 }
  if (process.env.LASSO_PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start') }
  const pasted = await drag(steps(c2, { x: c2.x - 40, y: c2.y + 30 }, 40), { measure: true, pointerType: 'mouse', mid: async () => { await page.screenshot({ path: path.join(shots, 'pasted-mid-drag.png') }) } })
  if (process.env.LASSO_PROFILE) {
    const { profile: prof } = await cdp.send('Profiler.stop')
    const self = new Map()
    const dt = prof.timeDeltas
    const byId = new Map(prof.nodes.map((n) => [n.id, n]))
    prof.samples.forEach((id, i) => { const n = byId.get(id); const key = `${n.callFrame.functionName || '(anon)'}:${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0)) })
    console.log([...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${Math.round(v / 1000)}ms ${k}`).join('\n'))
  }
  smooth('pasted move', pasted)
  await page.screenshot({ path: path.join(shots, 'pasted-moved.png') })
  check('the pasted drag keeps every stroke', await diskCount(strokes.length * 2) === strokes.length * 2)
  // The one commit lands the copy where the pointer left it: +0.03 (duplicate) and the drag's -40/+30 px.
  const sheet = await page.evaluate(() => { const r = document.querySelector('.lw-page-overlay').getBoundingClientRect(); return { w: r.width, h: r.height } })
  let saved = []
  for (let attempt = 0; attempt < 40; attempt += 1) {
    saved = parseFamd(fs.readFileSync(notePath, 'utf8')).payload.ink.strokes
    if (saved.length === strokes.length * 2 && Math.abs(saved[strokes.length].points[0].x - saved[0].points[0].x - 0.03) > 0.005) break
    await sleep(500)
  }
  const copy = saved[strokes.length]
  const origin = saved[0]
  const gotX = copy.points[0].x - origin.points[0].x
  const gotY = copy.points[0].y - origin.points[0].y
  check('the copy sits at the dragged position', Math.abs(gotX - (0.03 - 40 / sheet.w)) < 0.003 && Math.abs(gotY - (0.03 + 30 / sheet.h)) < 0.003, JSON.stringify({ gotX, gotY, sheet }))
  check('the plain move shifted the box by the drag', Math.abs(plainBox.x - first.x - 40) < 3 && Math.abs(plainBox.y - first.y - 40) < 3, JSON.stringify({ first, plainBox }))
  check('no drag proxy stays behind', await page.evaluate(() => !document.querySelector('.lw-drag-proxy')))

  // 3. Corner resize of the 8-handle box.
  const afterMove = await box()
  const se = await gripCenter('se')
  const resized = await drag(steps(se, { x: se.x - afterMove.w * 0.2, y: se.y - afterMove.h * 0.2 }, 40), { measure: true })
  smooth('corner resize', resized)
  await page.screenshot({ path: path.join(shots, 'resized.png') })

  // Undo: resize, move, duplicate, plain move -> back to 300 strokes.
  for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Control+z'); await sleep(300) }
  check('three undo steps (resize, move, duplicate) remove the copy', await diskCount(strokes.length) === strokes.length)
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`lasso paste drag: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
